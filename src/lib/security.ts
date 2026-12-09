import { and, eq, gt } from "drizzle-orm";
import { db, securityAuditLogs, blockedIps } from "@/db";

export type SecurityEventType =
  | "CRITICAL_HONEYPOT"
  | "HONEYPOT_TRIGGERED"
  | "SQLI_XSS_BLOCKED"
  | "RATE_LIMIT_EXCEEDED"
  | "FAILED_ADMIN_LOGIN"
  | "SESSION_REVOKED"
  | "BACKUP_EXPORTED";

export function getClientIpFromHeaders(headers: Headers): string {
  const xff = headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first.slice(0, 64);
  }
  const realIp = headers.get("x-real-ip") || headers.get("cf-connecting-ip");
  if (realIp) return realIp.trim().slice(0, 64);
  return "127.0.0.1";
}

export function getUserAgentFromHeaders(headers: Headers): string {
  return (headers.get("user-agent") || "Unknown").slice(0, 300);
}

/**
 * Strips HTML tags and angle brackets to neutralize XSS payloads.
 */
export function sanitizePlainText(input: string): string {
  return input
    .replace(/<[^>]*>?/gm, "")
    .replace(/javascript:/gi, "")
    .replace(/on\w+\s*=/gi, "")
    .trim();
}

const INJECTION_PATTERNS: RegExp[] = [
  /(\bunion\b\s+\bselect\b)/i,
  /(\bdrop\b\s+\btable\b)/i,
  /(\bdelete\b\s+\bfrom\b)/i,
  /(\binsert\b\s+\binto\b)/i,
  /('\s*or\s*'?\d+'?\s*=\s*'?\d+)/i,
  /(;\s*--\s*$)/i,
  /(<\s*script\b)/i,
  /(javascript:\s*)/i,
  /(\beval\s*\()/i,
];

export function hasInjectionSignature(value: string): boolean {
  if (!value) return false;
  return INJECTION_PATTERNS.some((re) => re.test(value));
}

export async function logSecurityEvent(params: {
  eventType: SecurityEventType;
  ipAddress: string;
  userAgent: string;
  requestPath: string;
  payloadSnippet?: string | null;
}): Promise<void> {
  if (!process.env.DATABASE_URL) return;
  try {
    await db.insert(securityAuditLogs).values({
      eventType: params.eventType,
      ipAddress: params.ipAddress.slice(0, 64),
      userAgent: params.userAgent.slice(0, 300),
      requestPath: params.requestPath.slice(0, 255),
      payloadSnippet: params.payloadSnippet
        ? params.payloadSnippet.slice(0, 255)
        : null,
    });
  } catch (err) {
    console.warn("logSecurityEvent warning:", err);
  }
}

export async function blockIpAddress(
  ipAddress: string,
  reason: string,
  durationHours = 24
): Promise<void> {
  if (!process.env.DATABASE_URL || !ipAddress || ipAddress === "127.0.0.1" || ipAddress === "::1") {
    return;
  }
  try {
    const blockedUntil = new Date(Date.now() + durationHours * 60 * 60 * 1000);
    await db
      .insert(blockedIps)
      .values({
        ipAddress: ipAddress.slice(0, 64),
        reason: reason.slice(0, 255),
        blockedUntil,
        isActive: true,
      })
      .onConflictDoUpdate({
        target: blockedIps.ipAddress,
        set: {
          reason: reason.slice(0, 255),
          blockedUntil,
          isActive: true,
        },
      });
  } catch (err) {
    console.warn("blockIpAddress warning:", err);
  }
}

export async function isIpBlocked(ipAddress: string): Promise<boolean> {
  if (!process.env.DATABASE_URL || !ipAddress) return false;
  try {
    const rows = await db
      .select({ id: blockedIps.id })
      .from(blockedIps)
      .where(
        and(
          eq(blockedIps.ipAddress, ipAddress),
          eq(blockedIps.isActive, true),
          gt(blockedIps.blockedUntil, new Date())
        )
      )
      .limit(1);
    return rows.length > 0;
  } catch {
    return false;
  }
}

// In-memory sliding window rate limiter
interface RateEntry {
  count: number;
  resetAt: number;
}

const globalForRate = globalThis as unknown as {
  rateMap: Map<string, RateEntry> | undefined;
};

function getRateMap(): Map<string, RateEntry> {
  if (!globalForRate.rateMap) {
    globalForRate.rateMap = new Map();
  }
  return globalForRate.rateMap;
}

export function checkRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number
): { allowed: boolean; remaining: number; resetAt: number } {
  const map = getRateMap();
  const now = Date.now();

  if (map.size > 5000) {
    for (const [k, v] of map.entries()) {
      if (v.resetAt <= now) map.delete(k);
    }
  }

  const existing = map.get(key);
  if (!existing || existing.resetAt <= now) {
    const resetAt = now + windowMs;
    map.set(key, { count: 1, resetAt });
    return { allowed: true, remaining: maxRequests - 1, resetAt };
  }

  existing.count += 1;
  map.set(key, existing);
  return {
    allowed: existing.count <= maxRequests,
    remaining: Math.max(0, maxRequests - existing.count),
    resetAt: existing.resetAt,
  };
}

export function resetRateLimit(key: string): void {
  getRateMap().delete(key);
}

