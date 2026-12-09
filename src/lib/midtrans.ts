import crypto from "crypto";

export function isMidtransProduction(): boolean {
  return process.env.MIDTRANS_IS_PRODUCTION === "true";
}

export function getPaymentExpiryMinutes(): number {
  const mins = Number(process.env.PAYMENT_EXPIRY_MINUTES || 15);
  return Number.isFinite(mins) && mins > 0 ? Math.floor(mins) : 15;
}

function getServerKey(): string {
  const key = process.env.MIDTRANS_SERVER_KEY;
  if (!key) {
    throw new Error("MIDTRANS_SERVER_KEY belum dikonfigurasi di environment variables.");
  }
  return key;
}

function getAuthHeader(): string {
  const token = Buffer.from(`${getServerKey()}:`).toString("base64");
  return `Basic ${token}`;
}

function getSnapBaseUrl(): string {
  return isMidtransProduction()
    ? "https://app.midtrans.com/snap/v1"
    : "https://app.sandbox.midtrans.com/snap/v1";
}

function getApiBaseUrl(): string {
  return isMidtransProduction()
    ? "https://api.midtrans.com/v2"
    : "https://api.sandbox.midtrans.com/v2";
}

export interface SnapCreateParams {
  midtransOrderId: string;
  grossAmount: number;
  customerName: string;
  customerPhone: string;
  items: {
    id: string;
    name: string;
    price: number;
    quantity: number;
  }[];
  enabledPayments?: string[];
  expiryMinutes?: number;
}

export interface SnapCreateResponse {
  token: string;
  redirect_url: string;
}

export async function createSnapTransaction(
  params: SnapCreateParams
): Promise<SnapCreateResponse> {
  const expiryMinutes = params.expiryMinutes ?? getPaymentExpiryMinutes();

  const payload: Record<string, unknown> = {
    transaction_details: {
      order_id: params.midtransOrderId,
      gross_amount: Math.round(params.grossAmount),
    },
    customer_details: {
      first_name: params.customerName,
      phone: params.customerPhone,
    },
    item_details: params.items.map((item) => ({
      id: item.id,
      name: item.name.slice(0, 50),
      price: Math.round(item.price),
      quantity: item.quantity,
    })),
    expiry: {
      unit: "minutes",
      duration: expiryMinutes,
    },
  };

  if (params.enabledPayments && params.enabledPayments.length > 0) {
    payload.enabled_payments = params.enabledPayments;
  }

  const res = await fetch(`${getSnapBaseUrl()}/transactions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      Authorization: getAuthHeader(),
    },
    body: JSON.stringify(payload),
  });

  const data = await res.json();
  if (!res.ok || !data.token) {
    const errMsg =
      (Array.isArray(data.error_messages) ? data.error_messages.join(", ") : null) ||
      data.status_message ||
      "Gagal membuat transaksi Midtrans Snap.";
    throw new Error(errMsg);
  }

  return {
    token: String(data.token),
    redirect_url: String(data.redirect_url || ""),
  };
}

export async function cancelMidtransTransaction(midtransOrderId: string): Promise<void> {
  if (!process.env.MIDTRANS_SERVER_KEY) return;
  try {
    await fetch(`${getApiBaseUrl()}/${encodeURIComponent(midtransOrderId)}/cancel`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        Authorization: getAuthHeader(),
      },
    });
  } catch (err) {
    console.warn(`Midtrans cancel warning (${midtransOrderId}):`, err);
  }
}

export interface MidtransStatusResponse {
  status_code: string;
  status_message?: string;
  transaction_id?: string;
  order_id: string;
  gross_amount?: string;
  payment_type?: string;
  transaction_status?: string;
  fraud_status?: string;
  [key: string]: unknown;
}

export async function getMidtransTransactionStatus(
  midtransOrderId: string
): Promise<MidtransStatusResponse | null> {
  if (!process.env.MIDTRANS_SERVER_KEY) return null;
  try {
    const res = await fetch(
      `${getApiBaseUrl()}/${encodeURIComponent(midtransOrderId)}/status`,
      {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: getAuthHeader(),
        },
        cache: "no-store",
      }
    );
    if (!res.ok) return null;
    return (await res.json()) as MidtransStatusResponse;
  } catch {
    return null;
  }
}

export function verifyMidtransSignature(params: {
  order_id: string;
  status_code: string;
  gross_amount: string;
  signature_key: string;
}): boolean {
  const serverKey = process.env.MIDTRANS_SERVER_KEY;
  if (!serverKey || !params.signature_key) return false;

  const raw = `${params.order_id}${params.status_code}${params.gross_amount}${serverKey}`;
  const expected = crypto.createHash("sha512").update(raw).digest("hex");

  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(params.signature_key, "utf8");
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

export function mapMidtransChannelToPaymentMethod(
  paymentType?: string | null
): "QRIS" | "Transfer" {
  const normalized = (paymentType || "").toLowerCase();
  if (
    normalized === "qris" ||
    normalized === "gopay" ||
    normalized === "shopeepay" ||
    normalized === "dana"
  ) {
    return "QRIS";
  }
  return "Transfer";
}

