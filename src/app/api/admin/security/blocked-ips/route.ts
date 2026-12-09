import { NextResponse } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, blockedIps, auditLogs } from "@/db";
import { getAdminSession } from "@/lib/auth";

const unblockSchema = z.object({
  id: z.coerce.number().int().positive(),
});

export async function POST(request: Request) {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const raw = await request.json();
    const parsed = unblockSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json({ error: "ID IP tidak valid." }, { status: 400 });
    }

    const [existing] = await db
      .select()
      .from(blockedIps)
      .where(eq(blockedIps.id, parsed.data.id))
      .limit(1);

    if (!existing) {
      return NextResponse.json({ error: "Data IP tidak ditemukan." }, { status: 404 });
    }

    await db
      .update(blockedIps)
      .set({ isActive: false })
      .where(eq(blockedIps.id, existing.id));

    await db.insert(auditLogs).values({
      actorName: session.name,
      actionType: "SETTINGS_UPDATED",
      targetEntity: `Unblock IP ${existing.ipAddress}`,
      detailsJson: {
        before: { isActive: true, reason: existing.reason },
        after: { isActive: false },
        note: "Admin membuka blokir IP dari panel keamanan.",
      },
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("Unblock IP error:", err);
    return NextResponse.json({ error: "Gagal membuka blokir IP." }, { status: 500 });
  }
}

