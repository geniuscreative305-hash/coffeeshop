import { revalidateTag } from "next/cache";
import { and, eq, lt, sql } from "drizzle-orm";
import { db, orders, paymentTransactions } from "@/db";
import {
  cancelMidtransTransaction,
  mapMidtransChannelToPaymentMethod,
} from "@/lib/midtrans";

/**
 * Idempotently marks a Midtrans transaction & parent order as PAID / SETTLEMENT.
 * Safe to call repeatedly from both webhook and active status polling.
 */
export async function applyPaymentSettlement(
  midtransOrderId: string,
  gatewayPayload: Record<string, unknown>
) {
  const result = await db.transaction(async (tx) => {
    const lockedTx = await tx.execute(
      sql`SELECT id, order_id, status FROM payment_transactions WHERE midtrans_order_id = ${midtransOrderId} FOR UPDATE`
    );
    const txRow = lockedTx.rows[0] as
      | { id: number; order_id: number; status: string }
      | undefined;

    if (!txRow) return { found: false, alreadyPaid: false };

    const lockedOrder = await tx.execute(
      sql`SELECT id, payment_status, order_status FROM orders WHERE id = ${txRow.order_id} FOR UPDATE`
    );
    const ordRow = lockedOrder.rows[0] as
      | { id: number; payment_status: string; order_status: string }
      | undefined;

    if (!ordRow) return { found: false, alreadyPaid: false };

    if (ordRow.payment_status === "PAID" && txRow.status === "SETTLEMENT") {
      return { found: true, alreadyPaid: true };
    }

    const paymentType = String(gatewayPayload.payment_type || "");
    const gatewayTxId = gatewayPayload.transaction_id
      ? String(gatewayPayload.transaction_id)
      : null;

    await tx
      .update(paymentTransactions)
      .set({
        status: "SETTLEMENT",
        gatewayTransactionId: gatewayTxId,
        paymentChannel: paymentType || null,
        rawWebhookJson: gatewayPayload,
        updatedAt: new Date(),
      })
      .where(eq(paymentTransactions.id, txRow.id));

    const nextPaymentMethod = mapMidtransChannelToPaymentMethod(paymentType);
    const nextOrderStatus =
      ordRow.order_status === "AWAITING_PAYMENT" ? "Pending" : ordRow.order_status;

    await tx
      .update(orders)
      .set({
        paymentStatus: "PAID",
        paidAt: new Date(),
        paymentMethod: nextPaymentMethod,
        orderStatus: nextOrderStatus as
          | "AWAITING_PAYMENT"
          | "Pending"
          | "Brewing"
          | "Ready"
          | "Completed"
          | "Cancelled",
      })
      .where(eq(orders.id, ordRow.id));

    return { found: true, alreadyPaid: false };
  });

  if (result.found && !result.alreadyPaid) {
    revalidateTag("catalog");
  }
  return result;
}

/**
 * Idempotently marks a payment attempt as EXPIRED / CANCELLED / DENY / FAILURE.
 * Restores limited stock ONCE if the parent order transitions out of PENDING_PAYMENT.
 */
export async function applyPaymentFailureOrExpiry(
  midtransOrderId: string,
  nextTxStatus: "EXPIRED" | "CANCELLED" | "DENY" | "FAILURE",
  nextOrderPaymentStatus: "EXPIRED" | "FAILED",
  gatewayPayload?: Record<string, unknown>
) {
  const result = await db.transaction(async (tx) => {
    const lockedTx = await tx.execute(
      sql`SELECT id, order_id, status FROM payment_transactions WHERE midtrans_order_id = ${midtransOrderId} FOR UPDATE`
    );
    const txRow = lockedTx.rows[0] as
      | { id: number; order_id: number; status: string }
      | undefined;

    if (!txRow) return { updated: false };

    await tx
      .update(paymentTransactions)
      .set({
        status: nextTxStatus,
        rawWebhookJson: gatewayPayload ?? null,
        updatedAt: new Date(),
      })
      .where(eq(paymentTransactions.id, txRow.id));

    const lockedOrder = await tx.execute(
      sql`SELECT id, payment_status, order_status, items_json FROM orders WHERE id = ${txRow.order_id} FOR UPDATE`
    );
    const ordRow = lockedOrder.rows[0] as
      | {
          id: number;
          payment_status: string;
          order_status: string;
          items_json: { product_id: number; qty: number }[];
        }
      | undefined;

    if (!ordRow) return { updated: false };

    // Never overwrite PAID or already-released orders
    if (ordRow.payment_status !== "PENDING_PAYMENT") {
      return { updated: false };
    }

    // Check if there is still another active PENDING attempt (e.g. ATT2 created during retry)
    const otherPending = await tx
      .select({ id: paymentTransactions.id })
      .from(paymentTransactions)
      .where(
        and(
          eq(paymentTransactions.orderId, ordRow.id),
          eq(paymentTransactions.status, "PENDING")
        )
      )
      .limit(1);

    if (otherPending.length > 0) {
      return { updated: false };
    }

    await tx
      .update(orders)
      .set({
        paymentStatus: nextOrderPaymentStatus,
        orderStatus: "Cancelled",
      })
      .where(eq(orders.id, ordRow.id));

    // Restore limited stock once
    const qtyMap = new Map<number, number>();
    for (const item of ordRow.items_json || []) {
      qtyMap.set(item.product_id, (qtyMap.get(item.product_id) ?? 0) + item.qty);
    }
    for (const [productId, restoreQty] of qtyMap.entries()) {
      await tx.execute(
        sql`UPDATE products SET remaining_stock = LEAST(daily_quota, remaining_stock + ${restoreQty}) WHERE id = ${productId} AND is_limited_stock = true`
      );
    }

    return { updated: true };
  });

  if (result.updated) {
    revalidateTag("catalog");
  }
  return result;
}

/**
 * Lightweight lazy expiry sweeper: finds orders stuck in PENDING_PAYMENT past payment_expires_at,
 * cancels their Midtrans attempt, marks EXPIRED, and restores limited stock.
 */
export async function releaseExpiredOrders(): Promise<number> {
  if (!process.env.DATABASE_URL) return 0;

  try {
    const now = new Date();
    const expiredOrders = await db
      .select({ id: orders.id })
      .from(orders)
      .where(
        and(
          eq(orders.paymentStatus, "PENDING_PAYMENT"),
          lt(orders.paymentExpiresAt, now)
        )
      )
      .limit(20);

    if (expiredOrders.length === 0) return 0;

    let released = 0;
    for (const ord of expiredOrders) {
      const pendingTxs = await db
        .select({ midtransOrderId: paymentTransactions.midtransOrderId })
        .from(paymentTransactions)
        .where(
          and(
            eq(paymentTransactions.orderId, ord.id),
            eq(paymentTransactions.status, "PENDING")
          )
        );

      for (const ptx of pendingTxs) {
        await cancelMidtransTransaction(ptx.midtransOrderId);
        const res = await applyPaymentFailureOrExpiry(
          ptx.midtransOrderId,
          "EXPIRED",
          "EXPIRED",
          { source: "lazy_expiry_sweeper", expired_at: now.toISOString() }
        );
        if (res.updated) released += 1;
      }
    }

    return released;
  } catch (err) {
    console.warn("releaseExpiredOrders warning:", err);
    return 0;
  }
}

