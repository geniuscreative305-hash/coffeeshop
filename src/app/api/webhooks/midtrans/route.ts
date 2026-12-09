import { NextResponse } from "next/server";
import { verifyMidtransSignature } from "@/lib/midtrans";
import {
  applyPaymentFailureOrExpiry,
  applyPaymentSettlement,
} from "@/lib/payment-sync";

export async function POST(request: Request) {
  try {
    const payload = (await request.json()) as Record<string, unknown>;

    const orderId = String(payload.order_id || "");
    const statusCode = String(payload.status_code || "");
    const grossAmount = String(payload.gross_amount || "");
    const signatureKey = String(payload.signature_key || "");
    const transactionStatus = String(payload.transaction_status || "").toLowerCase();
    const fraudStatus = String(payload.fraud_status || "").toLowerCase();

    const isValidSig = verifyMidtransSignature({
      order_id: orderId,
      status_code: statusCode,
      gross_amount: grossAmount,
      signature_key: signatureKey,
    });

    if (!isValidSig) {
      return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
    }

    if (
      transactionStatus === "settlement" ||
      (transactionStatus === "capture" && fraudStatus === "accept")
    ) {
      await applyPaymentSettlement(orderId, payload);
    } else if (transactionStatus === "expire") {
      await applyPaymentFailureOrExpiry(orderId, "EXPIRED", "EXPIRED", payload);
    } else if (transactionStatus === "cancel") {
      await applyPaymentFailureOrExpiry(orderId, "CANCELLED", "FAILED", payload);
    } else if (transactionStatus === "deny" || transactionStatus === "failure") {
      await applyPaymentFailureOrExpiry(
        orderId,
        transactionStatus === "deny" ? "DENY" : "FAILURE",
        "FAILED",
        payload
      );
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("Midtrans webhook error:", err);
    return NextResponse.json({ error: "Webhook processing error" }, { status: 500 });
  }
}

