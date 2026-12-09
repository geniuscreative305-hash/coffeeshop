import crypto from "crypto";
import { cookies } from "next/headers";
import { and, eq, gt } from "drizzle-orm";
import { db, adminSessions } from "@/db";
import {
  ADMIN_COOKIE_NAME,
  signAdminToken,
  verifyAdminToken,
  type AdminSessionPayload,
} from "@/lib/jwt";

export {
  ADMIN_COOKIE_NAME,
  signAdminToken,
  verifyAdminToken,
  type AdminSessionPayload,
};

const SESSION_DURATION_MS = 24 * 60 * 60 * 1000;

export async function createAdminSessionRecord(params: {
  adminIdentifier: string;
  deviceInfo: string;
  ipAddress: string;
}): Promise<string> {
  const sessionId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + SESSION_DURATION_MS);

  await db.insert(adminSessions).values({
    id: sessionId,
    adminIdentifier: params.adminIdentifier,
    deviceInfo: params.deviceInfo.slice(0, 300),
    ipAddress: params.ipAddress.slice(0, 64),
    isRevoked: false,
    lastActiveAt: new Date(),
    expiresAt,
  });

  return sessionId;
}

export async function revokeAdminSession(sessionId: string): Promise<void> {
  if (!sessionId) return;
  try {
    await db
      .update(adminSessions)
      .set({ isRevoked: true })
      .where(eq(adminSessions.id, sessionId));
  } catch {
    // Ignore if session already removed
  }
}

/**
 * Full server-side admin session verification:
 * Verifies JWT signature AND checks `admin_sessions` (is_revoked = false && expires_at > NOW).
 */
export async function getAdminSession(): Promise<AdminSessionPayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(ADMIN_COOKIE_NAME)?.value;
  if (!token) return null;

  const decoded = await verifyAdminToken(token);
  if (!decoded) return null;

  if (!decoded.sessionId) {
    return null;
  }

  try {
    const [sessionRow] = await db
      .select({
        id: adminSessions.id,
        isRevoked: adminSessions.isRevoked,
        expiresAt: adminSessions.expiresAt,
      })
      .from(adminSessions)
      .where(
        and(
          eq(adminSessions.id, decoded.sessionId),
          eq(adminSessions.isRevoked, false),
          gt(adminSessions.expiresAt, new Date())
        )
      )
      .limit(1);

    if (!sessionRow) return null;

    db.update(adminSessions)
      .set({ lastActiveAt: new Date() })
      .where(eq(adminSessions.id, sessionRow.id))
      .catch(() => {});

    return decoded;
  } catch {
    return null;
  }
}
