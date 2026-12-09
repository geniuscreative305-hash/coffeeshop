import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, adminUsers } from "@/db";
import {
  ADMIN_COOKIE_NAME,
  createAdminSessionRecord,
  signAdminToken,
} from "@/lib/auth";
import {
  blockIpAddress,
  checkRateLimit,
  getClientIpFromHeaders,
  getUserAgentFromHeaders,
  hasInjectionSignature,
  isIpBlocked,
  logSecurityEvent,
  resetRateLimit,
} from "@/lib/security";

const loginSchema = z.object({
  email: z.string().trim().email("Format email tidak valid.").max(160),
  password: z.string().min(4, "Password wajib diisi.").max(160),
  company_website: z.string().max(200).optional(),
});

export async function POST(request: Request) {
  const ip = getClientIpFromHeaders(request.headers);
  const ua = getUserAgentFromHeaders(request.headers);

  try {
    if (await isIpBlocked(ip)) {
      return NextResponse.json(
        { error: "Akses sementara diblokir oleh firewall keamanan." },
        { status: 403 }
      );
    }

    const raw = await request.json();

    // Silent honeypot trap check (bots filling CSS-hidden input)
    if (typeof raw?.company_website === "string" && raw.company_website.trim() !== "") {
      await logSecurityEvent({
        eventType: "HONEYPOT_TRIGGERED",
        ipAddress: ip,
        userAgent: ua,
        requestPath: "/api/admin/auth/login",
        payloadSnippet: `bot_field=${raw.company_website.slice(0, 100)}`,
      });
      await blockIpAddress(ip, "Admin login honeypot triggered", 24);
      // Silent reject
      return NextResponse.json({ error: "Email atau password salah." }, { status: 401 });
    }

    // Rate limiter: max 5 failed attempts per 15 minutes per IP
    const rateKey = `admin-login:${ip}`;
    const rate = checkRateLimit(rateKey, 5, 15 * 60 * 1000);
    if (!rate.allowed) {
      await logSecurityEvent({
        eventType: "RATE_LIMIT_EXCEEDED",
        ipAddress: ip,
        userAgent: ua,
        requestPath: "/api/admin/auth/login",
        payloadSnippet: "Exceeded 5 login attempts / 15m",
      });
      return NextResponse.json(
        { error: "Terlalu banyak percobaan login gagal. Coba lagi dalam 15 menit." },
        { status: 429 }
      );
    }

    const parsed = loginSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Input login tidak valid." },
        { status: 400 }
      );
    }

    const email = parsed.data.email.toLowerCase();
    const password = parsed.data.password;

    if (hasInjectionSignature(email)) {
      await logSecurityEvent({
        eventType: "SQLI_XSS_BLOCKED",
        ipAddress: ip,
        userAgent: ua,
        requestPath: "/api/admin/auth/login",
        payloadSnippet: email.slice(0, 200),
      });
      return NextResponse.json({ error: "Input tidak valid." }, { status: 400 });
    }

    const [admin] = await db
      .select()
      .from(adminUsers)
      .where(eq(adminUsers.email, email))
      .limit(1);

    let isValid = false;
    let adminName = "Admin";
    let adminId = "1";

    if (admin) {
      isValid = await bcrypt.compare(password, admin.passwordHash);
      adminName = admin.name;
      adminId = String(admin.id);
    } else {
      const envEmail = (process.env.ADMIN_DEFAULT_EMAIL || "").trim().toLowerCase();
      const envPass = process.env.ADMIN_DEFAULT_PASSWORD || "";
      if (envEmail && envPass && email === envEmail && password === envPass) {
        isValid = true;
        adminName = "Head Barista & Admin";
      }
    }

    if (!isValid) {
      await logSecurityEvent({
        eventType: "FAILED_ADMIN_LOGIN",
        ipAddress: ip,
        userAgent: ua,
        requestPath: "/api/admin/auth/login",
        payloadSnippet: `email=${email}`,
      });
      return NextResponse.json({ error: "Email atau password salah." }, { status: 401 });
    }

    // Login succeeded -> reset rate limit & create tracked DB session
    resetRateLimit(rateKey);

    const sessionId = await createAdminSessionRecord({
      adminIdentifier: email,
      deviceInfo: ua,
      ipAddress: ip,
    });

    const token = await signAdminToken({
      sub: adminId,
      email,
      name: adminName,
      sessionId,
    });

    const response = NextResponse.json({
      user: { id: adminId, email, name: adminName, sessionId },
    });

    response.cookies.set(ADMIN_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: "strict",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 24,
    });

    return response;
  } catch (err) {
    console.error("Admin login error:", err);
    return NextResponse.json({ error: "Terjadi kesalahan saat login." }, { status: 500 });
  }
}
