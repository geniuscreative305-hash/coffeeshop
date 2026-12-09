import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { and, eq, gt } from "drizzle-orm";
import { db, adminSessions } from "@/db";

export const ADMIN_COOKIE_NAME = "bb_admin_session";
const SESSION_DURATION_MS = 24 * 60 * 60 * 1000;

export interface AdminSessionPayload {
  sub: string;
  email: string;
  name: string;
  sessionId?: string;
}

function getJwtSecret(): Uint8Array {
  const secret = process.env.JWT_SECRET || "dev-fallback-secret-change-in-production-32chars";
  return new TextEncoder().encode(secret);
}

export async function signAdminToken(payload: AdminSessionPayload): Promise<string> {
  const builder = new SignJWT({
    email: payload.email,
    name: payload.name,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(payload.sub)
    .setIssuedAt()
    .setExpirationTime("24h");

  if (payload.sessionId) {
    builder.setJti(payload.sessionId);
  }

  return builder.sign(getJwtSecret());
}

/**
 * Edge-safe JWT cryptographic verification (used by middleware & server helpers).
 */
export async function verifyAdminToken(token: string): Promise<AdminSessionPayload | null> {
  try {
    const { payload } = await jwtVerify(token, getJwtSecret());
    if (!payload.sub || !payload.email) return null;
    return {
      sub: String(payload.sub),
      email: String(payload.email),
      name: String(payload.name || "Admin"),
      sessionId: payload.jti ? String(payload.jti) : undefined,
    };
  } catch {
    return null;
  }
}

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
    // Require session-tracked tokens after security upgrade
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

    // Best-effort heartbeat update
    db.update(adminSessions)
      .set({ lastActiveAt: new Date() })
      .where(eq(adminSessions.id, sessionRow.id))
      .catch(() => {});

    return decoded;
  } catch {
    return null;
  }
}
