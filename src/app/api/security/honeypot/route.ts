import { NextResponse } from "next/server";
import {
  blockIpAddress,
  getClientIpFromHeaders,
  getUserAgentFromHeaders,
  logSecurityEvent,
  type SecurityEventType,
} from "@/lib/security";

/**
 * Active Deception & Honeypot Trap Endpoint.
 * Rewritten internally by middleware when scanners probe /wp-admin, /.env, /.git/config,
 * /phpmyadmin, /backup.sql, /api/v1/debug, etc., or send SQLi/XSS query probes.
 */
async function handleTrap(request: Request) {
  const ip = getClientIpFromHeaders(request.headers);
  const ua = getUserAgentFromHeaders(request.headers);
  const url = new URL(request.url);

  const originalPath = url.searchParams.get("path") || url.pathname;
  const eventTypeRaw = url.searchParams.get("type") || "CRITICAL_HONEYPOT";
  const eventType: SecurityEventType =
    eventTypeRaw === "SQLI_XSS_BLOCKED" ? "SQLI_XSS_BLOCKED" : "CRITICAL_HONEYPOT";
  const snippet = url.searchParams.get("q") || `${request.method} ${originalPath}`;

  await logSecurityEvent({
    eventType,
    ipAddress: ip,
    userAgent: ua,
    requestPath: originalPath,
    payloadSnippet: snippet.slice(0, 255),
  });

  await blockIpAddress(
    ip,
    eventType === "SQLI_XSS_BLOCKED"
      ? `Blocked SQLi/XSS probe on ${originalPath}`
      : `Honeypot trap triggered: ${originalPath}`,
    24
  );

  // Tarpit delay (750ms) to slow down automated vulnerability scanners
  await new Promise((resolve) => setTimeout(resolve, 750));

  // Deception response: leaks zero real server info and stalls scanner heuristics
  if (originalPath.endsWith(".env") || originalPath.includes(".git")) {
    return new NextResponse("# access restricted\nSTATUS=LOCKED\n", {
      status: 403,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }

  return NextResponse.json(
    {
      status: "restricted",
      code: "ERR_ACCESS_DENIED",
      message: "Resource unavailable.",
    },
    {
      status: 403,
      headers: { "Cache-Control": "no-store" },
    }
  );
}

export async function GET(request: Request) {
  return handleTrap(request);
}

export async function POST(request: Request) {
  return handleTrap(request);
}

export async function HEAD(request: Request) {
  return handleTrap(request);
}

