import { NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { db, orders } from "@/db";
import { getAdminSession } from "@/lib/auth";
import { releaseExpiredOrders } from "@/lib/payment-sync";
import { decryptSensitiveField } from "@/lib/crypto";

export async function GET(request: Request) {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    await releaseExpiredOrders();
    const { searchParams } = new URL(request.url);
    const status = searchParams.get("status");

    const validStatuses = ["AWAITING_PAYMENT", "Pending", "Brewing", "Ready", "Completed", "Cancelled"] as const;
    type ValidStatus = (typeof validStatuses)[number];

    const rows =
      status && validStatuses.includes(status as ValidStatus)
        ? await db
            .select()
            .from(orders)
            .where(eq(orders.orderStatus, status as ValidStatus))
            .orderBy(desc(orders.createdAt))
            .limit(150)
        : await db.select().from(orders).orderBy(desc(orders.createdAt)).limit(150);

    const decryptedRows = rows.map((r) => ({
      ...r,
      customerName: decryptSensitiveField(r.customerName),
      customerPhone: decryptSensitiveField(r.customerPhone),
    }));

    return NextResponse.json({ orders: decryptedRows });
  } catch (err) {
    console.error("Fetch orders error:", err);
    return NextResponse.json({ error: "Gagal memuat daftar pesanan." }, { status: 500 });
  }
}
