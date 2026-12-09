import { NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import { and, desc, eq } from "drizzle-orm";
import { db, orders, paymentTransactions } from "@/db";
import {
  cancelMidtransTransaction,
  createSnapTransaction,
  getPaymentExpiryMinutes,
} from "@/lib/midtrans";
import {
  decryptSensitiveField,
  maskCustomerName,
  maskCustomerPhone,
} from "@/lib/crypto";

export async function POST(
  request: Request,
  context: { params: Promise<{ orderCode: string }> }
) {
  try {
    const { orderCode } = await context.params;
    const body = await request.json();
    const mode = body.mode === "CASH" ? "CASH" : "MIDTRANS";
    const preferredMethod =
      body.payment_method === "Transfer" ? "Transfer" : "QRIS";

    const [order] = await db
      .select()
      .from(orders)
      .where(eq(orders.orderCode, orderCode))
      .limit(1);

    if (!order) {
      return NextResponse.json({ error: "Pesanan tidak ditemukan." }, { status: 404 });
    }

    if (order.paymentStatus === "PAID") {
      return NextResponse.json(
        { error: "Pesanan ini sudah lunas." },
        { status: 400 }
      );
    }

    if (order.paymentStatus === "EXPIRED" || order.orderStatus === "Cancelled") {
      return NextResponse.json(
        { error: "Pesanan sudah kedaluwarsa atau dibatalkan. Silakan buat pesanan baru." },
        { status: 400 }
      );
    }

    // 1. Cancel any active PENDING attempt on Midtrans & mark CANCELLED in DB (anti-double charge)
    const pendingTxs = await db
      .select()
      .from(paymentTransactions)
      .where(
        and(
          eq(paymentTransactions.orderId, order.id),
          eq(paymentTransactions.status, "PENDING")
        )
      );

    for (const ptx of pendingTxs) {
      await cancelMidtransTransaction(ptx.midtransOrderId);
      await db
        .update(paymentTransactions)
        .set({ status: "CANCELLED", updatedAt: new Date() })
        .where(eq(paymentTransactions.id, ptx.id));
    }

    // 2. If switching to Cash at Cashier
    if (mode === "CASH") {
      const [updatedOrder] = await db
        .update(orders)
        .set({
          paymentMethod: "Cash",
          paymentStatus: "UNPAID",
          orderStatus: "Pending",
          paymentExpiresAt: null,
        })
        .where(eq(orders.id, order.id))
        .returning();

      revalidateTag("catalog");
      return NextResponse.json({
        order: {
          ...updatedOrder,
          customerName:
            updatedOrder.customerNameMasked ||
            maskCustomerName(decryptSensitiveField(updatedOrder.customerName)),
          customerPhone:
            updatedOrder.customerPhoneMasked ||
            maskCustomerPhone(decryptSensitiveField(updatedOrder.customerPhone)),
        },
        snapToken: null,
        midtransOrderId: null,
      });
    }

    // 3. Otherwise create next Midtrans attempt ({order_code}-ATT{n})
    const [latestTx] = await db
      .select()
      .from(paymentTransactions)
      .where(eq(paymentTransactions.orderId, order.id))
      .orderBy(desc(paymentTransactions.attemptNumber))
      .limit(1);

    const nextAttempt = (latestTx?.attemptNumber ?? 0) + 1;
    const midtransOrderId = `${order.orderCode}-ATT${nextAttempt}`;
    const expiryMinutes = getPaymentExpiryMinutes();
    const nextExpiresAt = new Date(Date.now() + expiryMinutes * 60 * 1000);

    const snapItems = order.itemsJson.map((item) => ({
      id: String(item.product_id),
      name: item.name,
      price: Math.round(item.item_total / item.qty),
      quantity: item.qty,
    }));

    if (order.discountAmount > 0) {
      snapItems.push({
        id: "VOUCHER-DISCOUNT",
        name: `Diskon ${order.voucherCode || "Promo"}`,
        price: -Math.round(order.discountAmount),
        quantity: 1,
      });
    }

    const plainName = decryptSensitiveField(order.customerName);
    const plainPhone = decryptSensitiveField(order.customerPhone);

    const snapRes = await createSnapTransaction({
      midtransOrderId,
      grossAmount: order.totalAmount,
      customerName: plainName,
      customerPhone: plainPhone,
      items: snapItems,
      expiryMinutes,
    });

    await db.insert(paymentTransactions).values({
      orderId: order.id,
      midtransOrderId,
      attemptNumber: nextAttempt,
      snapToken: snapRes.token,
      snapRedirectUrl: snapRes.redirect_url,
      grossAmount: order.totalAmount,
      status: "PENDING",
    });

    const [updatedOrder] = await db
      .update(orders)
      .set({
        paymentMethod: preferredMethod,
        paymentStatus: "PENDING_PAYMENT",
        orderStatus: "AWAITING_PAYMENT",
        paymentExpiresAt: nextExpiresAt,
      })
      .where(eq(orders.id, order.id))
      .returning();

    revalidateTag("catalog");
    return NextResponse.json({
      order: {
        ...updatedOrder,
        customerName:
          updatedOrder.customerNameMasked || maskCustomerName(plainName),
        customerPhone:
          updatedOrder.customerPhoneMasked || maskCustomerPhone(plainPhone),
      },
      snapToken: snapRes.token,
      midtransOrderId,
    });
  } catch (err) {
    console.error("Retry payment error:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Gagal mengganti metode pembayaran.",
      },
      { status: 400 }
    );
  }
}

