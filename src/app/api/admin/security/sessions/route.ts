import { NextResponse } from "next/server";
import { z } from "zod";
import { and, eq, ne } from "drizzle-orm";
import { db, adminSessions } from "@/db";
import { getAdminSession } from "@/lib/auth";
import {
  getClientIpFromHeaders,
  getUserAgentFromHeaders,
  logSecurityEvent,
} from "@/lib/security";

const sessionActionSchema = z.object({
  action: z.enum(["revoke_one", "revoke_others"]),
  sessionId: z.string().trim().max(64).optional(),
});

export async function POST(request: Request) {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const raw = await request.json();
    const parsed = sessionActionSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json({ error: "Permintaan tidak valid." }, { status: 400 });
    }

    const ip = getClientIpFromHeaders(request.headers);
    const ua = getUserAgentFromHeaders(request.headers);

    if (parsed.data.action === "revoke_others") {
      if (!session.sessionId) {
        return NextResponse.json({ error: "Sesi saat ini tidak dikenali." }, { status: 400 });
      }

      const revoked = await db
        .update(adminSessions)
        .set({ isRevoked: true })
        .where(
          and(
            eq(adminSessions.isRevoked, false),
            ne(adminSessions.id, session.sessionId)
          )
        )
        .returning({ id: adminSessions.id });

      await logSecurityEvent({
        eventType: "SESSION_REVOKED",
        ipAddress: ip,
        userAgent: ua,
        requestPath: "/api/admin/security/sessions",
        payloadSnippet: `Revoked ${revoked.length} other sessions by ${session.email}`,
      });

      return NextResponse.json({ ok: true, revokedCount: revoked.length });
    }

    // revoke_one
    const targetId = parsed.data.sessionId;
    if (!targetId) {
      return NextResponse.json({ error: "sessionId wajib diisi." }, { status: 400 });
    }

    await db
      .update(adminSessions)
      .set({ isRevoked: true })
      .where(eq(adminSessions.id, targetId));

    await logSecurityEvent({
      eventType: "SESSION_REVOKED",
      ipAddress: ip,
      userAgent: ua,
      requestPath: "/api/admin/security/sessions",
      payloadSnippet: `Revoked session ${targetId} by ${session.email}`,
    });

    return NextResponse.json({
      ok: true,
      revokedSelf: targetId === session.sessionId,
    });
  } catch (err) {
    console.error("Session revoke error:", err);
    return NextResponse.json({ error: "Gagal mencabut sesi." }, { status: 500 });
  }
}

