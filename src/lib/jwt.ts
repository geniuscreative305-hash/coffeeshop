import { SignJWT, jwtVerify } from "jose";

export const ADMIN_COOKIE_NAME = "bb_admin_session";

export interface AdminSessionPayload {
  sub: string;
  email: string;
  name: string;
  sessionId?: string;
}

function getJwtSecret(): Uint8Array {
  const secret =
    process.env.JWT_SECRET || "dev-fallback-secret-change-in-production-32chars";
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
 * Pure Edge-safe JWT verification (depends ONLY on `jose`, zero DB or next/headers imports).
 */
export async function verifyAdminToken(
  token: string
): Promise<AdminSessionPayload | null> {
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

