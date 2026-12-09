import { NextResponse } from "next/server";
import { desc } from "drizzle-orm";
import {
  db,
  storeSettings,
  categories,
  products,
  productVariants,
  cafeTables,
  promos,
  vouchers,
  orders,
  paymentTransactions,
  auditLogs,
  securityAuditLogs,
} from "@/db";
import { getAdminSession } from "@/lib/auth";
import { decryptSensitiveField } from "@/lib/crypto";
import { getJakartaDateKey } from "@/lib/format";
import {
  getClientIpFromHeaders,
  getUserAgentFromHeaders,
  logSecurityEvent,
} from "@/lib/security";

function escapeCsvCell(val: unknown): string {
  const s =
    val === null || val === undefined
      ? ""
      : typeof val === "object"
      ? JSON.stringify(val)
      : String(val);
  return `"${s.replace(/"/g, '""')}"`;
}

function buildCsvSection(title: string, rows: Record<string, unknown>[]): string {
  if (rows.length === 0) {
    return `=== ${title} (0 rows) ===\n`;
  }
  const headers = Object.keys(rows[0]);
  const lines = [
    `=== ${title} (${rows.length} rows) ===`,
    headers.map(escapeCsvCell).join(","),
    ...rows.map((r) => headers.map((h) => escapeCsvCell(r[h])).join(",")),
    "",
  ];
  return lines.join("\n");
}

export async function GET(request: Request) {
  const session = await getAdminSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const format = searchParams.get("format") === "csv" ? "csv" : "json";

    const [
      settingsRows,
      catRows,
      prodRows,
      varRows,
      tableRows,
      promoRows,
      voucherRows,
      orderRows,
      paymentTxRows,
      auditRows,
      secAuditRows,
    ] = await Promise.all([
      db.select().from(storeSettings),
      db.select().from(categories),
      db.select().from(products),
      db.select().from(productVariants),
      db.select().from(cafeTables),
      db.select().from(promos),
      db.select().from(vouchers),
      db.select().from(orders).orderBy(desc(orders.createdAt)),
      db.select().from(paymentTransactions).orderBy(desc(paymentTransactions.createdAt)),
      db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(500),
      db.select().from(securityAuditLogs).orderBy(desc(securityAuditLogs.createdAt)).limit(500),
    ]);

    const decryptedOrders = orderRows.map((o) => ({
      ...o,
      customerName: decryptSensitiveField(o.customerName),
      customerPhone: decryptSensitiveField(o.customerPhone),
    }));

    await logSecurityEvent({
      eventType: "BACKUP_EXPORTED",
      ipAddress: getClientIpFromHeaders(request.headers),
      userAgent: getUserAgentFromHeaders(request.headers),
      requestPath: `/api/admin/security/backup?format=${format}`,
      payloadSnippet: `Exported ${format.toUpperCase()} snapshot by ${session.email} (${orderRows.length} orders)`,
    });

    const dateTag = getJakartaDateKey(new Date());

    if (format === "csv") {
      const csvBundle =
        "\uFEFF" +
        [
          buildCsvSection("STORE_SETTINGS", settingsRows as unknown as Record<string, unknown>[]),
          buildCsvSection("CATEGORIES", catRows as unknown as Record<string, unknown>[]),
          buildCsvSection("PRODUCTS", prodRows as unknown as Record<string, unknown>[]),
          buildCsvSection("PRODUCT_VARIANTS", varRows as unknown as Record<string, unknown>[]),
          buildCsvSection("CAFE_TABLES", tableRows as unknown as Record<string, unknown>[]),
          buildCsvSection("PROMOS", promoRows as unknown as Record<string, unknown>[]),
          buildCsvSection("VOUCHERS", voucherRows as unknown as Record<string, unknown>[]),
          buildCsvSection("ORDERS", decryptedOrders as unknown as Record<string, unknown>[]),
          buildCsvSection("PAYMENT_TRANSACTIONS", paymentTxRows as unknown as Record<string, unknown>[]),
          buildCsvSection("AUDIT_LOGS", auditRows as unknown as Record<string, unknown>[]),
          buildCsvSection("SECURITY_AUDIT_LOGS", secAuditRows as unknown as Record<string, unknown>[]),
        ].join("\n");

      return new NextResponse(csvBundle, {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="cafe-sejahtera-backup-${dateTag}.csv"`,
          "Cache-Control": "no-store",
        },
      });
    }

    const snapshot = {
      exported_at: new Date().toISOString(),
      exported_by: session.email,
      schema_version: "2.0-security-hardened",
      data: {
        store_settings: settingsRows,
        categories: catRows,
        products: prodRows,
        product_variants: varRows,
        cafe_tables: tableRows,
        promos: promoRows,
        vouchers: voucherRows,
        orders: decryptedOrders,
        payment_transactions: paymentTxRows,
        audit_logs: auditRows,
        security_audit_logs: secAuditRows,
      },
    };

    return new NextResponse(JSON.stringify(snapshot, null, 2), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="cafe-sejahtera-backup-${dateTag}.json"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    console.error("Backup snapshot error:", err);
    return NextResponse.json(
      { error: "Gagal membuat arsip cadangan database." },
      { status: 500 }
    );
  }
}

