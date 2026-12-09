import { NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import { z } from "zod";
import { and, desc, eq, like, sql } from "drizzle-orm";
import {
  db,
  orders,
  products,
  categories,
  vouchers,
  paymentTransactions,
  type OrderItemJson,
} from "@/db";
import { getJakartaDateKey } from "@/lib/format";
import {
  createSnapTransaction,
  getPaymentExpiryMinutes,
} from "@/lib/midtrans";
import {
  decryptSensitiveField,
  encryptSensitiveField,
  maskCustomerName,
  maskCustomerPhone,
} from "@/lib/crypto";
import {
  blockIpAddress,
  checkRateLimit,
  getClientIpFromHeaders,
  getUserAgentFromHeaders,
  hasInjectionSignature,
  isIpBlocked,
  logSecurityEvent,
  sanitizePlainText,
} from "@/lib/security";

const orderItemSchema = z.object({
  product_id: z.number().int().positive(),
  qty: z.number().int().min(1).max(99),
  selected_variants: z
    .array(
      z.object({
        group_name: z.string(),
        option_name: z.string(),
        additional_price: z.number().int().min(0),
      })
    )
    .default([]),
});

const checkoutSchema = z.object({
  idempotency_key: z.string().trim().min(8).max(120),
  customer_name: z.string().trim().min(2, "Nama pelanggan minimal 2 karakter").max(120),
  customer_phone: z.string().trim().min(8, "Nomor WhatsApp tidak valid").max(30),
  order_type: z.enum(["Dine-In", "Pickup", "Delivery"]),
  table_number: z.string().trim().max(32).nullable().optional(),
  payment_method: z.enum(["Cash", "QRIS", "Transfer"]),
  voucher_code: z.string().trim().max(64).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  company_website: z.string().max(200).optional(),
  items: z.array(orderItemSchema).min(1, "Keranjang tidak boleh kosong"),
});

export async function POST(request: Request) {
  const ip = getClientIpFromHeaders(request.headers);
  const ua = getUserAgentFromHeaders(request.headers);

  try {
    if (await isIpBlocked(ip)) {
      return NextResponse.json(
        { error: "Akses sementara diblokir oleh firewall keamanan." },
        { status: 403 }
      );
    }

    const rate = checkRateLimit(`checkout:${ip}`, 15, 10 * 60 * 1000);
    if (!rate.allowed) {
      await logSecurityEvent({
        eventType: "RATE_LIMIT_EXCEEDED",
        ipAddress: ip,
        userAgent: ua,
        requestPath: "/api/orders/checkout",
        payloadSnippet: "Exceeded 15 checkout attempts / 10m",
      });
      return NextResponse.json(
        { error: "Terlalu banyak permintaan checkout. Coba beberapa menit lagi." },
        { status: 429 }
      );
    }

    const raw = await request.json();

    // Silent honeypot trap check
    if (typeof raw?.company_website === "string" && raw.company_website.trim() !== "") {
      await logSecurityEvent({
        eventType: "HONEYPOT_TRIGGERED",
        ipAddress: ip,
        userAgent: ua,
        requestPath: "/api/orders/checkout",
        payloadSnippet: `bot_field=${raw.company_website.slice(0, 100)}`,
      });
      await blockIpAddress(ip, "Checkout honeypot triggered", 24);
      return NextResponse.json({ error: "Data pesanan tidak dapat diproses." }, { status: 400 });
    }

    const parsed = checkoutSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Data pesanan tidak valid." },
        { status: 400 }
      );
    }

    const input = parsed.data;
    const rawCheckFields = [
      input.customer_name,
      input.customer_phone,
      input.notes || "",
      input.voucher_code || "",
      input.table_number || "",
    ].join(" ");

    if (hasInjectionSignature(rawCheckFields)) {
      await logSecurityEvent({
        eventType: "SQLI_XSS_BLOCKED",
        ipAddress: ip,
        userAgent: ua,
        requestPath: "/api/orders/checkout",
        payloadSnippet: rawCheckFields.slice(0, 220),
      });
      return NextResponse.json(
        { error: "Input mengandung karakter yang tidak diizinkan." },
        { status: 400 }
      );
    }

    const cleanCustomerName = sanitizePlainText(input.customer_name);
    const cleanCustomerPhone = sanitizePlainText(input.customer_phone);
    const cleanNotes = input.notes ? sanitizePlainText(input.notes) : null;
    const cleanTable = input.table_number ? sanitizePlainText(input.table_number) : null;

    if (input.order_type === "Dine-In" && !cleanTable) {
      return NextResponse.json(
        { error: "Nomor meja wajib diisi untuk pesanan Dine-In." },
        { status: 400 }
      );
    }

    // 1. Idempotency check: prevent duplicate order & double stock deduction
    const [existingOrder] = await db
      .select()
      .from(orders)
      .where(eq(orders.idempotencyKey, input.idempotency_key))
      .limit(1);

    if (existingOrder) {
      const [activeTx] = await db
        .select()
        .from(paymentTransactions)
        .where(
          and(
            eq(paymentTransactions.orderId, existingOrder.id),
            eq(paymentTransactions.status, "PENDING")
          )
        )
        .orderBy(desc(paymentTransactions.attemptNumber))
        .limit(1);

      return NextResponse.json({
        order: {
          ...existingOrder,
          customerName: decryptSensitiveField(existingOrder.customerName),
          customerPhone: decryptSensitiveField(existingOrder.customerPhone),
        },
        snapToken: activeTx?.snapToken ?? null,
        midtransOrderId: activeTx?.midtransOrderId ?? null,
        idempotentReplay: true,
      });
    }

    const isCash = input.payment_method === "Cash";
    const expiryMinutes = getPaymentExpiryMinutes();
    const paymentExpiresAt = isCash
      ? null
      : new Date(Date.now() + expiryMinutes * 60 * 1000);

    const dateKey = getJakartaDateKey(new Date());
    const prefix = `ORD-${dateKey}-`;

    // 2. Atomic DB Transaction: reserve stock, increment voucher, create order & attempt 1
    const txResult = await db.transaction(async (tx) => {
      const allCats = await tx.select().from(categories);
      const catNameMap = new Map(allCats.map((c) => [c.id, c.name]));

      const qtyByProduct = new Map<number, number>();
      for (const item of input.items) {
        qtyByProduct.set(
          item.product_id,
          (qtyByProduct.get(item.product_id) ?? 0) + item.qty
        );
      }

      const productMap = new Map<
        number,
        {
          id: number;
          name: string;
          categoryId: number;
          price: number;
          discountPrice: number | null;
        }
      >();

      for (const [productId, requestedQty] of qtyByProduct.entries()) {
        const lockedResult = await tx.execute(
          sql`SELECT id, name, category_id, price, discount_price, is_limited_stock, remaining_stock, is_available FROM products WHERE id = ${productId} FOR UPDATE`
        );
        const row = lockedResult.rows[0] as
          | {
              id: number;
              name: string;
              category_id: number;
              price: number;
              discount_price: number | null;
              is_limited_stock: boolean;
              remaining_stock: number;
              is_available: boolean;
            }
          | undefined;

        if (!row) throw new Error(`Produk dengan ID ${productId} tidak ditemukan.`);
        if (!row.is_available) throw new Error(`Menu "${row.name}" sedang tidak tersedia.`);
        if (row.is_limited_stock && row.remaining_stock < requestedQty) {
          throw new Error(
            row.remaining_stock <= 0
              ? `Maaf, stok "${row.name}" baru saja habis.`
              : `Stok "${row.name}" hanya tersisa ${row.remaining_stock} porsi.`
          );
        }

        if (row.is_limited_stock) {
          await tx
            .update(products)
            .set({ remainingStock: row.remaining_stock - requestedQty })
            .where(eq(products.id, productId));
        }

        productMap.set(productId, {
          id: row.id,
          name: row.name,
          categoryId: row.category_id,
          price: row.price,
          discountPrice: row.discount_price,
        });
      }

      let subtotal = 0;
      const itemsJson: OrderItemJson[] = input.items.map((item) => {
        const prod = productMap.get(item.product_id)!;
        const basePrice = prod.discountPrice ?? prod.price;
        const variantsExtra = item.selected_variants.reduce(
          (sum, v) => sum + v.additional_price,
          0
        );
        const unitTotal = basePrice + variantsExtra;
        const itemTotal = unitTotal * item.qty;
        subtotal += itemTotal;

        return {
          product_id: prod.id,
          name: prod.name,
          category_name: catNameMap.get(prod.categoryId) ?? "Menu",
          qty: item.qty,
          base_price: basePrice,
          selected_variants: item.selected_variants,
          item_total: itemTotal,
        };
      });

      let appliedVoucherCode: string | null = null;
      let discountAmount = 0;

      if (input.voucher_code && input.voucher_code.trim() !== "") {
        const upperCode = input.voucher_code.trim().toUpperCase();
        const lockedVoucher = await tx.execute(
          sql`SELECT * FROM vouchers WHERE code = ${upperCode} FOR UPDATE`
        );
        const vRow = lockedVoucher.rows[0] as
          | {
              id: number;
              code: string;
              discount_type: "percentage" | "fixed";
              discount_value: number;
              min_order_amount: number;
              max_discount_amount: number | null;
              usage_limit: number | null;
              used_count: number;
              valid_from: Date;
              valid_until: Date;
              is_active: boolean;
            }
          | undefined;

        if (!vRow || !vRow.is_active) {
          throw new Error("Voucher tidak valid atau sudah tidak aktif.");
        }
        const now = new Date();
        if (now < new Date(vRow.valid_from) || now > new Date(vRow.valid_until)) {
          throw new Error("Voucher sudah kedaluwarsa.");
        }
        if (vRow.usage_limit !== null && vRow.used_count >= vRow.usage_limit) {
          throw new Error("Kuota penggunaan voucher telah habis.");
        }
        if (subtotal < vRow.min_order_amount) {
          throw new Error(
            `Minimal belanja untuk voucher ${vRow.code} adalah Rp ${vRow.min_order_amount.toLocaleString("id-ID")}.`
          );
        }

        if (vRow.discount_type === "percentage") {
          discountAmount = Math.floor((subtotal * vRow.discount_value) / 100);
          if (vRow.max_discount_amount !== null && discountAmount > vRow.max_discount_amount) {
            discountAmount = vRow.max_discount_amount;
          }
        } else {
          discountAmount = vRow.discount_value;
        }
        discountAmount = Math.min(discountAmount, subtotal);
        appliedVoucherCode = vRow.code;

        await tx
          .update(vouchers)
          .set({ usedCount: vRow.used_count + 1 })
          .where(eq(vouchers.id, vRow.id));
      }

      const totalAmount = Math.max(0, subtotal - discountAmount);

      const latestOrder = await tx
        .select({ orderCode: orders.orderCode })
        .from(orders)
        .where(like(orders.orderCode, `${prefix}%`))
        .orderBy(desc(orders.orderCode))
        .limit(1);

      let nextSeq = 1;
      if (latestOrder.length > 0) {
        const lastPart = latestOrder[0].orderCode.slice(prefix.length);
        const parsedSeq = parseInt(lastPart, 10);
        if (!Number.isNaN(parsedSeq)) nextSeq = parsedSeq + 1;
      }
      const orderCode = `${prefix}${String(nextSeq).padStart(4, "0")}`;

      const [insertedOrder] = await tx
        .insert(orders)
        .values({
          orderCode,
          customerName: encryptSensitiveField(cleanCustomerName),
          customerPhone: encryptSensitiveField(cleanCustomerPhone),
          customerNameMasked: maskCustomerName(cleanCustomerName),
          customerPhoneMasked: maskCustomerPhone(cleanCustomerPhone),
          orderType: input.order_type,
          tableNumber: input.order_type === "Dine-In" ? cleanTable : null,
          itemsJson,
          subtotal,
          voucherCode: appliedVoucherCode,
          discountAmount,
          totalAmount,
          paymentMethod: input.payment_method,
          paymentStatus: isCash ? "UNPAID" : "PENDING_PAYMENT",
          paidAt: null,
          paymentExpiresAt,
          idempotencyKey: input.idempotency_key,
          orderStatus: isCash ? "Pending" : "AWAITING_PAYMENT",
          notes: cleanNotes,
        })
        .returning();

      let paymentTx = null;
      if (!isCash) {
        const midtransOrderId = `${orderCode}-ATT1`;
        const [insertedTx] = await tx
          .insert(paymentTransactions)
          .values({
            orderId: insertedOrder.id,
            midtransOrderId,
            attemptNumber: 1,
            grossAmount: totalAmount,
            status: "PENDING",
          })
          .returning();
        paymentTx = insertedTx;
      }

      return { order: insertedOrder, paymentTx };
    });

    // 3. If Midtrans online payment, request Snap token outside DB lock
    let snapToken: string | null = null;
    let midtransOrderId: string | null = txResult.paymentTx?.midtransOrderId ?? null;

    if (!isCash && txResult.paymentTx && midtransOrderId) {
      try {
        const snapItems = txResult.order.itemsJson.map((item) => ({
          id: String(item.product_id),
          name: item.name,
          price: Math.round(item.item_total / item.qty),
          quantity: item.qty,
        }));

        if (txResult.order.discountAmount > 0) {
          snapItems.push({
            id: "VOUCHER-DISCOUNT",
            name: `Diskon ${txResult.order.voucherCode || "Promo"}`,
            price: -Math.round(txResult.order.discountAmount),
            quantity: 1,
          });
        }

        const snapRes = await createSnapTransaction({
          midtransOrderId,
          grossAmount: txResult.order.totalAmount,
          customerName: cleanCustomerName,
          customerPhone: cleanCustomerPhone,
          items: snapItems,
          expiryMinutes,
        });

        snapToken = snapRes.token;
        await db
          .update(paymentTransactions)
          .set({
            snapToken: snapRes.token,
            snapRedirectUrl: snapRes.redirect_url,
            updatedAt: new Date(),
          })
          .where(eq(paymentTransactions.id, txResult.paymentTx.id));
      } catch (snapErr) {
        // Compensate: restore limited stock & mark failed so order isn't stuck
        await db.transaction(async (tx) => {
          await tx
            .update(paymentTransactions)
            .set({ status: "FAILURE", updatedAt: new Date() })
            .where(eq(paymentTransactions.id, txResult.paymentTx!.id));

          await tx
            .update(orders)
            .set({ paymentStatus: "FAILED", orderStatus: "Cancelled" })
            .where(eq(orders.id, txResult.order.id));

          const qtyMap = new Map<number, number>();
          for (const item of txResult.order.itemsJson) {
            qtyMap.set(item.product_id, (qtyMap.get(item.product_id) ?? 0) + item.qty);
          }
          for (const [pid, qty] of qtyMap.entries()) {
            await tx.execute(
              sql`UPDATE products SET remaining_stock = LEAST(daily_quota, remaining_stock + ${qty}) WHERE id = ${pid} AND is_limited_stock = true`
            );
          }
        });

        throw new Error(
          snapErr instanceof Error
            ? snapErr.message
            : "Gagal menghubungi Midtrans Snap API."
        );
      }
    }

    revalidateTag("catalog");
    return NextResponse.json(
      {
        order: {
          ...txResult.order,
          customerName: cleanCustomerName,
          customerPhone: cleanCustomerPhone,
        },
        snapToken,
        midtransOrderId,
        idempotentReplay: false,
      },
      { status: 201 }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Gagal memproses checkout.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

