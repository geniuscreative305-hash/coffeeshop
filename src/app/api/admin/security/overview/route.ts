import { NextResponse } from "next/server";
import { and, desc, eq, gt, sql } from "drizzle-orm";
import { db, securityAuditLogs, blockedIps, adminSessions } from "@/db";
import { getAdminSession } from "@/lib/auth";
import { isDedicatedEncryptionKeyConfigured } from "@/lib/crypto";

export async function GET(request: Request) {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const page = Math.max(1, Number(searchParams.get("page") || 1));
    const limit = Math.min(50, Math.max(5, Number(searchParams.get("limit") || 12)));
    const offset = (page - 1) * limit;
    const eventType = searchParams.get("eventType");

    const whereClause =
      eventType && eventType !== "ALL"
        ? eq(securityAuditLogs.eventType, eventType)
        : undefined;

    const now = new Date();

    const [
      logs,
      totalCountRes,
      threatCountRes,
      blockedList,
      activeSessionsList,
    ] = await Promise.all([
      db
        .select()
        .from(securityAuditLogs)
        .where(whereClause)
        .orderBy(desc(securityAuditLogs.createdAt))
        .limit(limit)
        .offset(offset),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(securityAuditLogs)
        .where(whereClause),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(securityAuditLogs)
        .where(
          sql`${securityAuditLogs.eventType} IN ('CRITICAL_HONEYPOT', 'HONEYPOT_TRIGGERED', 'SQLI_XSS_BLOCKED', 'RATE_LIMIT_EXCEEDED', 'FAILED_ADMIN_LOGIN')`
        ),
      db
        .select()
        .from(blockedIps)
        .where(and(eq(blockedIps.isActive, true), gt(blockedIps.blockedUntil, now)))
        .orderBy(desc(blockedIps.createdAt))
        .limit(100),
      db
        .select()
        .from(adminSessions)
        .where(and(eq(adminSessions.isRevoked, false), gt(adminSessions.expiresAt, now)))
        .orderBy(desc(adminSessions.lastActiveAt))
        .limit(50),
    ]);

    const totalLogs = totalCountRes[0]?.count ?? 0;

    return NextResponse.json({
      stats: {
        threatsBlocked: threatCountRes[0]?.count ?? 0,
        activeBlockedIps: blockedList.length,
        activeSessions: activeSessionsList.length,
        encryptionAlgorithm: "AES-256-GCM",
        dedicatedKeyConfigured: isDedicatedEncryptionKeyConfigured(),
      },
      sessions: activeSessionsList.map((s) => ({
        ...s,
        isCurrent: s.id === session.sessionId,
      })),
      blockedIps: blockedList,
      logs,
      pagination: {
        page,
        limit,
        total: totalLogs,
        totalPages: Math.max(1, Math.ceil(totalLogs / limit)),
      },
    });
  } catch (err) {
    console.error("Security overview error:", err);
    return NextResponse.json(
      { error: "Gagal memuat data keamanan." },
      { status: 500 }
    );
  }
}

