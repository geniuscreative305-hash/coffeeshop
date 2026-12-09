import { NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { db, orders, paymentTransactions } from "@/db";
import { getMidtransTransactionStatus } from "@/lib/midtrans";
import {
  applyPaymentFailureOrExpiry,
  applyPaymentSettlement,
} from "@/lib/payment-sync";
import {
  decryptSensitiveField,
  maskCustomerName,
  maskCustomerPhone,
} from "@/lib/crypto";

export async function GET(
  _request: Request,
  context: { params: Promise<{ orderCode: string }> }
) {
  try {
    const { orderCode } = await context.params;

    const [order] = await db
      .select()
      .from(orders)
      .where(eq(orders.orderCode, orderCode))
      .limit(1);

    if (!order) {
      return NextResponse.json({ error: "Pesanan tidak ditemukan." }, { status: 404 });
    }

    const [latestTx] = await db
      .select()
      .from(paymentTransactions)
      .where(eq(paymentTransactions.orderId, order.id))
      .orderBy(desc(paymentTransactions.attemptNumber))
      .limit(1);

    // Active sync with Midtrans API when still PENDING_PAYMENT (works even on localhost without Ngrok)
    if (order.paymentStatus === "PENDING_PAYMENT") {
      const [pendingTx] = await db
        .select()
        .from(paymentTransactions)
        .where(
          and(
            eq(paymentTransactions.orderId, order.id),
            eq(paymentTransactions.status, "PENDING")
          )
        )
        .orderBy(desc(paymentTransactions.attemptNumber))
        .limit(1);

      if (pendingTx) {
        const statusRes = await getMidtransTransactionStatus(pendingTx.midtransOrderId);
        if (statusRes) {
          const txStatus = String(statusRes.transaction_status || "").toLowerCase();
          const fraudStatus = String(statusRes.fraud_status || "").toLowerCase();

          if (
            txStatus === "settlement" ||
            (txStatus === "capture" && fraudStatus === "accept")
          ) {
            await applyPaymentSettlement(pendingTx.midtransOrderId, statusRes);
          } else if (txStatus === "expire") {
            await applyPaymentFailureOrExpiry(
              pendingTx.midtransOrderId,
              "EXPIRED",
              "EXPIRED",
              statusRes
            );
          } else if (txStatus === "cancel") {
            await applyPaymentFailureOrExpiry(
              pendingTx.midtransOrderId,
              "CANCELLED",
              "FAILED",
              statusRes
            );
          } else if (txStatus === "deny" || txStatus === "failure") {
            await applyPaymentFailureOrExpiry(
              pendingTx.midtransOrderId,
              txStatus === "deny" ? "DENY" : "FAILURE",
              "FAILED",
              statusRes
            );
          }
        }
      }
    }

    const [freshOrder] = await db
      .select()
      .from(orders)
      .where(eq(orders.id, order.id))
      .limit(1);

    const [freshTx] = await db
      .select()
      .from(paymentTransactions)
      .where(eq(paymentTransactions.orderId, order.id))
      .orderBy(desc(paymentTransactions.attemptNumber))
      .limit(1);

    const finalOrder = freshOrder ?? order;
    return NextResponse.json({
      order: {
        ...finalOrder,
        customerName:
          finalOrder.customerNameMasked ||
          maskCustomerName(decryptSensitiveField(finalOrder.customerName)),
        customerPhone:
          finalOrder.customerPhoneMasked ||
          maskCustomerPhone(decryptSensitiveField(finalOrder.customerPhone)),
      },
      activeTransaction: freshTx ?? latestTx ?? null,
    });
  } catch (err) {
    console.error("Order status sync error:", err);
    return NextResponse.json(
      { error: "Gagal memeriksa status pembayaran." },
      { status: 500 }
    );
  }
}

