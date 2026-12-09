import { NextResponse } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, vouchers } from "@/db";
import {
  getClientIpFromHeaders,
  getUserAgentFromHeaders,
  hasInjectionSignature,
  logSecurityEvent,
} from "@/lib/security";

const validateVoucherSchema = z.object({
  code: z.string().trim().min(1, "Kode voucher wajib diisi.").max(64),
  subtotal: z.coerce.number().min(0).max(100_000_000),
});

export async function POST(request: Request) {
  try {
    const raw = await request.json();
    const parsed = validateVoucherSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Kode voucher tidak valid." },
        { status: 400 }
      );
    }

    const code = parsed.data.code.toUpperCase();
    const subtotal = parsed.data.subtotal;

    if (hasInjectionSignature(code)) {
      await logSecurityEvent({
        eventType: "SQLI_XSS_BLOCKED",
        ipAddress: getClientIpFromHeaders(request.headers),
        userAgent: getUserAgentFromHeaders(request.headers),
        requestPath: "/api/vouchers/validate",
        payloadSnippet: code.slice(0, 120),
      });
      return NextResponse.json({ error: "Format kode voucher tidak diizinkan." }, { status: 400 });
    }

    const [voucher] = await db
      .select()
      .from(vouchers)
      .where(eq(vouchers.code, code))
      .limit(1);

    if (!voucher || !voucher.isActive) {
      return NextResponse.json(
        { error: "Kode voucher tidak ditemukan atau tidak aktif." },
        { status: 404 }
      );
    }

    const now = new Date();
    if (now < voucher.validFrom || now > voucher.validUntil) {
      return NextResponse.json(
        { error: "Kode voucher sudah kedaluwarsa atau belum berlaku." },
        { status: 400 }
      );
    }

    if (voucher.usageLimit !== null && voucher.usedCount >= voucher.usageLimit) {
      return NextResponse.json(
        { error: "Kuota penggunaan voucher telah habis." },
        { status: 400 }
      );
    }

    if (subtotal < voucher.minOrderAmount) {
      return NextResponse.json(
        {
          error: `Minimal belanja untuk voucher ini adalah Rp ${voucher.minOrderAmount.toLocaleString("id-ID")}.`,
        },
        { status: 400 }
      );
    }

    let discountAmount = 0;
    if (voucher.discountType === "percentage") {
      discountAmount = Math.floor((subtotal * voucher.discountValue) / 100);
      if (voucher.maxDiscountAmount !== null && discountAmount > voucher.maxDiscountAmount) {
        discountAmount = voucher.maxDiscountAmount;
      }
    } else {
      discountAmount = voucher.discountValue;
    }

    discountAmount = Math.min(discountAmount, subtotal);

    return NextResponse.json({
      valid: true,
      code: voucher.code,
      discountType: voucher.discountType,
      discountValue: voucher.discountValue,
      discountAmount,
    });
  } catch (err) {
    console.error("Voucher validation error:", err);
    return NextResponse.json({ error: "Gagal memvalidasi voucher." }, { status: 500 });
  }
}
