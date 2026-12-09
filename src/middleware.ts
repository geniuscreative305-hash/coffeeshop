import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { neon } from "@neondatabase/serverless";
import { ADMIN_COOKIE_NAME, verifyAdminToken } from "@/lib/auth";

const HONEYPOT_PATTERNS = [
  "/wp-admin",
  "/wp-login.php",
  "/wp-content",
  "/wp-includes",
  "/.env",
  "/.git",
  "/phpmyadmin",
  "/pma",
  "/administrator",
  "/backup.sql",
  "/dump.sql",
  "/database.sql",
  "/api/v1/debug",
  "/server-status",
  "/xmlrpc.php",
];

const QUERY_INJECTION_REGEX =
  /(\bunion\b[\s+%]+select\b|\bdrop\b[\s+%]+table\b|<\s*script\b|javascript:|'\s*or\s*'?\d+'?\s*=\s*'?\d+)/i;

function getEdgeClientIp(request: NextRequest): string {
  const xff = request.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first.slice(0, 64);
  }
  const realIp = request.headers.get("x-real-ip") || request.headers.get("cf-connecting-ip");
  if (realIp) return realIp.trim().slice(0, 64);
  return "127.0.0.1";
}

function isHoneypotPath(pathname: string): boolean {
  const lower = pathname.toLowerCase();
  return HONEYPOT_PATTERNS.some((p) => lower === p || lower.startsWith(`${p}/`));
}

async function isEdgeIpBlocked(ip: string): Promise<boolean> {
  if (!ip || ip === "127.0.0.1" || ip === "::1") return false;
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) return false;

  try {
    const sql = neon(dbUrl);
    const queryPromise = sql`
      SELECT id FROM blocked_ips
      WHERE ip_address = ${ip}
        AND is_active = true
        AND blocked_until > NOW()
      LIMIT 1
    `;
    const timeoutPromise = new Promise<null>((resolve) =>
      setTimeout(() => resolve(null), 1200)
    );
    const result = await Promise.race([queryPromise, timeoutPromise]);
    return Array.isArray(result) && result.length > 0;
  } catch {
    return false;
  }
}

function attachSecurityHeaders(res: NextResponse): NextResponse {
  res.headers.set("X-Frame-Options", "DENY");
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), browsing-topics=()");
  res.headers.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload");
  return res;
}

export async function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  // Never intercept Next internals, static assets, or Midtrans webhook
  if (
    pathname.startsWith("/_next") ||
    pathname.startsWith("/images") ||
    pathname.startsWith("/uploads") ||
    pathname === "/favicon.ico" ||
    pathname === "/api/webhooks/midtrans" ||
    pathname === "/api/security/honeypot"
  ) {
    return attachSecurityHeaders(NextResponse.next());
  }

  // 1. Active Deception: Honeypot endpoints trap
  if (isHoneypotPath(pathname)) {
    const trapUrl = new URL("/api/security/honeypot", request.url);
    trapUrl.searchParams.set("path", pathname);
    trapUrl.searchParams.set("type", "CRITICAL_HONEYPOT");
    return attachSecurityHeaders(NextResponse.rewrite(trapUrl));
  }

  // 2. Query-string SQLi / XSS probe detection
  if (search) {
    let decodedSearch = search;
    try {
      decodedSearch = decodeURIComponent(search);
    } catch {
      decodedSearch = search;
    }
    if (QUERY_INJECTION_REGEX.test(decodedSearch)) {
      const trapUrl = new URL("/api/security/honeypot", request.url);
      trapUrl.searchParams.set("path", pathname);
      trapUrl.searchParams.set("type", "SQLI_XSS_BLOCKED");
      trapUrl.searchParams.set("q", decodedSearch.slice(0, 200));
      return attachSecurityHeaders(NextResponse.rewrite(trapUrl));
    }
  }

  // 3. Check Blocked IPs list (skip for localhost & allow admin security panel for authenticated admins)
  const ip = getEdgeClientIp(request);
  const isAdminPage = pathname.startsWith("/admin");
  const isAdminApi = pathname.startsWith("/api/admin");

  if (!isAdminPage && !isAdminApi) {
    const blocked = await isEdgeIpBlocked(ip);
    if (blocked) {
      return attachSecurityHeaders(
        NextResponse.json(
          { error: "Access temporarily restricted by security firewall." },
          { status: 403 }
        )
      );
    }
  }

  // 4. Isolated /admin and /api/admin authentication guard
  if (!isAdminPage && !isAdminApi) {
    return attachSecurityHeaders(NextResponse.next());
  }

  if (
    pathname === "/admin/login" ||
    pathname === "/api/admin/auth/login" ||
    pathname === "/api/admin/auth/logout"
  ) {
    return attachSecurityHeaders(NextResponse.next());
  }

  const token = request.cookies.get(ADMIN_COOKIE_NAME)?.value;
  const session = token ? await verifyAdminToken(token) : null;

  if (!session || !session.sessionId) {
    if (isAdminApi) {
      return attachSecurityHeaders(
        NextResponse.json({ error: "Unauthorized" }, { status: 401 })
      );
    }
    const loginUrl = new URL("/admin/login", request.url);
    return attachSecurityHeaders(NextResponse.redirect(loginUrl));
  }

  return attachSecurityHeaders(NextResponse.next());
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico).*)",
  ],
};
