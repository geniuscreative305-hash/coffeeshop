"use client";

import React, { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import {
  ShieldCheck,
  ShieldAlert,
  Lock,
  MonitorSmartphone,
  Ban,
  Download,
  RefreshCw,
  LogOut,
  ChevronLeft,
  ChevronRight,
  Unlock,
  DatabaseBackup,
} from "lucide-react";
import { formatWibDateTime } from "@/lib/format";
import { useToast } from "@/components/ui/ToastProvider";
import { ConfirmModal } from "@/components/ui/ConfirmModal";

interface SecurityStats {
  threatsBlocked: number;
  activeBlockedIps: number;
  activeSessions: number;
  encryptionAlgorithm: string;
  dedicatedKeyConfigured: boolean;
}

interface AdminSessionRow {
  id: string;
  adminIdentifier: string;
  deviceInfo: string;
  ipAddress: string;
  isRevoked: boolean;
  lastActiveAt: string;
  expiresAt: string;
  createdAt: string;
  isCurrent: boolean;
}

interface BlockedIpRow {
  id: number;
  ipAddress: string;
  reason: string;
  blockedUntil: string;
  isActive: boolean;
  createdAt: string;
}

interface SecurityLogRow {
  id: number;
  eventType: string;
  ipAddress: string;
  userAgent: string;
  requestPath: string;
  payloadSnippet: string | null;
  createdAt: string;
}

export function SecurityPanel() {
  const router = useRouter();
  const { showToast } = useToast();

  const [loading, setLoading] = useState(true);
  const [stats, setStats] = useState<SecurityStats | null>(null);
  const [sessions, setSessions] = useState<AdminSessionRow[]>([]);
  const [blockedIps, setBlockedIps] = useState<BlockedIpRow[]>([]);
  const [logs, setLogs] = useState<SecurityLogRow[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [eventFilter, setEventFilter] = useState("ALL");

  // Confirmation modals (zero native browser confirm/alert)
  const [confirmRevokeOthers, setConfirmRevokeOthers] = useState(false);
  const [sessionToRevoke, setSessionToRevoke] = useState<AdminSessionRow | null>(null);
  const [ipToUnblock, setIpToUnblock] = useState<BlockedIpRow | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  const loadSecurityData = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(page),
        limit: "12",
        eventType: eventFilter,
      });
      const res = await fetch(`/api/admin/security/overview?${params.toString()}`, {
        cache: "no-store",
      });
      if (res.status === 401) {
        router.push("/admin/login");
        return;
      }
      if (!res.ok) {
        showToast("Gagal memuat data panel keamanan.", "error");
        return;
      }
      const data = await res.json();
      setStats(data.stats || null);
      setSessions(data.sessions || []);
      setBlockedIps(data.blockedIps || []);
      setLogs(data.logs || []);
      setTotalPages(data.pagination?.totalPages || 1);
    } catch {
      showToast("Gangguan jaringan saat memuat data keamanan.", "error");
    } finally {
      setLoading(false);
    }
  }, [page, eventFilter, router, showToast]);

  useEffect(() => {
    loadSecurityData();
  }, [loadSecurityData]);

  const handleRevokeOthers = async () => {
    setActionBusy(true);
    try {
      const res = await fetch("/api/admin/security/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "revoke_others" }),
      });
      const data = await res.json();
      setConfirmRevokeOthers(false);
      if (!res.ok) {
        showToast(data.error || "Gagal mencabut sesi lain.", "error");
        return;
      }
      showToast(
        `${data.revokedCount ?? 0} sesi perangkat lain berhasil diputus.`,
        "success"
      );
      loadSecurityData();
    } finally {
      setActionBusy(false);
    }
  };

  const handleRevokeSingleSession = async () => {
    if (!sessionToRevoke) return;
    setActionBusy(true);
    try {
      const res = await fetch("/api/admin/security/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "revoke_one",
          sessionId: sessionToRevoke.id,
        }),
      });
      const data = await res.json();
      const revokedSelf = data.revokedSelf;
      setSessionToRevoke(null);
      if (!res.ok) {
        showToast(data.error || "Gagal mencabut sesi.", "error");
        return;
      }
      showToast("Sesi perangkat berhasil dicabut.", "success");
      if (revokedSelf) {
        router.push("/admin/login");
      } else {
        loadSecurityData();
      }
    } finally {
      setActionBusy(false);
    }
  };

  const handleUnblockIp = async () => {
    if (!ipToUnblock) return;
    setActionBusy(true);
    try {
      const res = await fetch("/api/admin/security/blocked-ips", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: ipToUnblock.id }),
      });
      setIpToUnblock(null);
      if (!res.ok) {
        showToast("Gagal membuka blokir IP.", "error");
        return;
      }
      showToast(`IP ${ipToUnblock.ipAddress} berhasil dibuka blokirnya.`, "success");
      loadSecurityData();
    } finally {
      setActionBusy(false);
    }
  };

  const handleDownloadBackup = (format: "json" | "csv") => {
    showToast(`Menyiapkan arsip cadangan ${format.toUpperCase()}...`, "info");
    window.location.href = `/api/admin/security/backup?format=${format}`;
    setTimeout(() => loadSecurityData(), 1500);
  };

  const badgeForEvent = (eventType: string) => {
    if (eventType.includes("HONEYPOT") || eventType === "SQLI_XSS_BLOCKED") {
      return "bg-rose-100 text-rose-900 border-rose-300";
    }
    if (eventType === "RATE_LIMIT_EXCEEDED" || eventType === "FAILED_ADMIN_LOGIN") {
      return "bg-amber-100 text-amber-900 border-amber-300";
    }
    return "bg-sky-100 text-sky-900 border-sky-300";
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white rounded-2xl border border-sand p-4 shadow-card flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-serif text-xl font-bold text-ink">
            Keamanan, Firewall &amp; Backup Snapshot
          </h2>
          <p className="text-xs text-ink-muted">
            Active Deception Honeypot, Enkripsi AES-256-GCM, Monitor Sesi Perangkat, &amp; Cadangan Database.
          </p>
        </div>
        <button
          type="button"
          onClick={loadSecurityData}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-cream border border-sand hover:border-espresso text-xs font-semibold text-espresso transition-colors"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
          Muat Ulang
        </button>
      </div>

      {/* Summary Cards */}
      {stats && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white rounded-2xl border border-sand p-4 shadow-card">
            <div className="flex items-center gap-2 text-rose-700 text-xs font-bold uppercase">
              <ShieldAlert className="w-4 h-4" />
              <span>Ancaman Digagalkan</span>
            </div>
            <p className="text-2xl font-bold text-ink mt-1.5">{stats.threatsBlocked}</p>
            <p className="text-[11px] text-ink-muted">Honeypot, SQLi/XSS, &amp; Brute-force</p>
          </div>

          <div className="bg-white rounded-2xl border border-sand p-4 shadow-card">
            <div className="flex items-center gap-2 text-amber-800 text-xs font-bold uppercase">
              <Ban className="w-4 h-4" />
              <span>IP Terblokir Aktif</span>
            </div>
            <p className="text-2xl font-bold text-ink mt-1.5">{stats.activeBlockedIps}</p>
            <p className="text-[11px] text-ink-muted">Blokir otomatis 24 jam</p>
          </div>

          <div className="bg-white rounded-2xl border border-sand p-4 shadow-card">
            <div className="flex items-center gap-2 text-espresso text-xs font-bold uppercase">
              <MonitorSmartphone className="w-4 h-4" />
              <span>Sesi Admin Aktif</span>
            </div>
            <p className="text-2xl font-bold text-ink mt-1.5">{stats.activeSessions}</p>
            <p className="text-[11px] text-ink-muted">Perangkat terautentikasi</p>
          </div>

          <div className="bg-white rounded-2xl border border-emerald-200 bg-emerald-50/40 p-4 shadow-card">
            <div className="flex items-center gap-2 text-emerald-800 text-xs font-bold uppercase">
              <Lock className="w-4 h-4" />
              <span>Enkripsi Database</span>
            </div>
            <p className="text-lg font-bold text-emerald-900 mt-1.5">
              {stats.encryptionAlgorithm} AKTIF
            </p>
            <p className="text-[11px] text-emerald-800/80">
              {stats.dedicatedKeyConfigured
                ? "DATA_ENCRYPTION_KEY khusus aktif"
                : "Disarankan isi DATA_ENCRYPTION_KEY di .env"}
            </p>
          </div>
        </div>
      )}

      {/* One-Click Backup Snapshot */}
      <section className="bg-white rounded-2xl border border-sand p-5 shadow-card flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1 max-w-2xl">
          <div className="flex items-center gap-2 text-espresso">
            <DatabaseBackup className="w-5 h-5" />
            <h3 className="font-serif text-base font-bold text-ink">
              One-Click Backup Snapshot (Arsip Cadangan Penuh)
            </h3>
          </div>
          <p className="text-xs text-ink-muted leading-relaxed">
            Unduh salinan lengkap katalog menu, varian, promo, voucher, transaksi pesanan (terdekripsi aman untuk pemilik kafe), pembayaran Midtrans, dan log audit ke perangkat Anda. Setiap ekspor dicatat otomatis ke Log Keamanan.
          </p>
        </div>

        <div className="flex flex-wrap gap-2.5">
          <button
            type="button"
            onClick={() => handleDownloadBackup("json")}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-espresso hover:bg-espresso-hover text-white text-xs font-semibold transition-colors shadow-xs"
          >
            <Download className="w-4 h-4" />
            Unduh Snapshot (.JSON)
          </button>
          <button
            type="button"
            onClick={() => handleDownloadBackup("csv")}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-cream border border-sand hover:border-espresso text-ink text-xs font-semibold transition-colors"
          >
            <Download className="w-4 h-4" />
            Unduh Bundle (.CSV)
          </button>
        </div>
      </section>

      {/* Session & Device Monitor */}
      <section className="bg-white rounded-2xl border border-sand p-5 shadow-card space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-serif text-base font-bold text-ink flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-espresso" />
              Session &amp; Device Monitor
            </h3>
            <p className="text-xs text-ink-muted">
              Pantau perangkat yang sedang login ke /admin dan putus akses dari jarak jauh bila perlu.
            </p>
          </div>
          <button
            type="button"
            disabled={sessions.filter((s) => !s.isCurrent).length === 0}
            onClick={() => setConfirmRevokeOthers(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-800 text-xs font-semibold transition-colors disabled:opacity-40"
          >
            <LogOut className="w-3.5 h-3.5" />
            Logout Semua Perangkat Lain
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-cream border-y border-sand text-ink-muted uppercase">
              <tr>
                <th className="p-3">Admin</th>
                <th className="p-3">Perangkat / Browser</th>
                <th className="p-3">Alamat IP</th>
                <th className="p-3">Aktif Terakhir</th>
                <th className="p-3 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-sand">
              {sessions.length === 0 ? (
                <tr>
                  <td colSpan={5} className="p-4 text-center text-ink-muted">
                    Tidak ada sesi aktif tercatat.
                  </td>
                </tr>
              ) : (
                sessions.map((s) => (
                  <tr key={s.id} className="hover:bg-cream/40">
                    <td className="p-3 font-semibold whitespace-nowrap">
                      {s.adminIdentifier}
                      {s.isCurrent && (
                        <span className="ml-2 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                          Sesi Ini
                        </span>
                      )}
                    </td>
                    <td className="p-3 text-ink-muted max-w-md break-words">{s.deviceInfo}</td>
                    <td className="p-3 font-mono whitespace-nowrap">{s.ipAddress}</td>
                    <td className="p-3 whitespace-nowrap">{formatWibDateTime(s.lastActiveAt)}</td>
                    <td className="p-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => setSessionToRevoke(s)}
                        className="px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 font-semibold transition-colors"
                      >
                        Cabut Sesi
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Blocked IPs Table */}
      <section className="bg-white rounded-2xl border border-sand p-5 shadow-card space-y-4">
        <div>
          <h3 className="font-serif text-base font-bold text-ink">
            Daftar IP Terblokir ({blockedIps.length})
          </h3>
          <p className="text-xs text-ink-muted">
            IP yang memicu jebakan honeypot atau serangan injeksi otomatis diblokir selama 24 jam.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-cream border-y border-sand text-ink-muted uppercase">
              <tr>
                <th className="p-3">Alamat IP</th>
                <th className="p-3">Alasan Blokir</th>
                <th className="p-3">Berakhir Pada</th>
                <th className="p-3 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-sand">
              {blockedIps.length === 0 ? (
                <tr>
                  <td colSpan={4} className="p-4 text-center text-ink-muted">
                    Tidak ada IP yang sedang diblokir saat ini.
                  </td>
                </tr>
              ) : (
                blockedIps.map((b) => (
                  <tr key={b.id} className="hover:bg-cream/40">
                    <td className="p-3 font-mono font-bold text-rose-800">{b.ipAddress}</td>
                    <td className="p-3">{b.reason}</td>
                    <td className="p-3 whitespace-nowrap">{formatWibDateTime(b.blockedUntil)}</td>
                    <td className="p-3 text-right">
                      <button
                        type="button"
                        onClick={() => setIpToUnblock(b)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 font-semibold transition-colors"
                      >
                        <Unlock className="w-3.5 h-3.5" />
                        Buka Blokir IP
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Security Audit Logs (Server-Side Pagination) */}
      <section className="bg-white rounded-2xl border border-sand p-5 shadow-card space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-serif text-base font-bold text-ink">
              Riwayat Ancaman &amp; Aktivitas Keamanan
            </h3>
            <p className="text-xs text-ink-muted">
              Rekaman otomatis honeypot, percobaan SQLi/XSS, rate limit, gagal login, &amp; ekspor backup.
            </p>
          </div>

          <select
            value={eventFilter}
            onChange={(e) => {
              setPage(1);
              setEventFilter(e.target.value);
            }}
            className="px-3 py-2 rounded-xl border border-sand text-xs font-semibold bg-white"
          >
            <option value="ALL">Semua Jenis Event</option>
            <option value="CRITICAL_HONEYPOT">CRITICAL_HONEYPOT</option>
            <option value="HONEYPOT_TRIGGERED">HONEYPOT_TRIGGERED</option>
            <option value="SQLI_XSS_BLOCKED">SQLI_XSS_BLOCKED</option>
            <option value="RATE_LIMIT_EXCEEDED">RATE_LIMIT_EXCEEDED</option>
            <option value="FAILED_ADMIN_LOGIN">FAILED_ADMIN_LOGIN</option>
            <option value="SESSION_REVOKED">SESSION_REVOKED</option>
            <option value="BACKUP_EXPORTED">BACKUP_EXPORTED</option>
          </select>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-cream border-y border-sand text-ink-muted uppercase">
              <tr>
                <th className="p-3">Waktu (WIB)</th>
                <th className="p-3">Jenis Event</th>
                <th className="p-3">IP</th>
                <th className="p-3">Path</th>
                <th className="p-3">Cuplikan Payload / Detail</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-sand">
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="p-4 text-center text-ink-muted">
                    Belum ada catatan keamanan untuk filter ini.
                  </td>
                </tr>
              ) : (
                logs.map((log) => (
                  <tr key={log.id} className="hover:bg-cream/40">
                    <td className="p-3 whitespace-nowrap">{formatWibDateTime(log.createdAt)}</td>
                    <td className="p-3 whitespace-nowrap">
                      <span
                        className={`px-2 py-0.5 rounded-md border font-mono text-[10px] font-bold ${badgeForEvent(
                          log.eventType
                        )}`}
                      >
                        {log.eventType}
                      </span>
                    </td>
                    <td className="p-3 font-mono whitespace-nowrap">{log.ipAddress}</td>
                    <td className="p-3 font-mono text-[11px]">{log.requestPath}</td>
                    <td className="p-3 font-mono text-[11px] text-ink-muted max-w-md break-all">
                      {log.payloadSnippet || "-"}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between pt-2">
          <span className="text-xs text-ink-muted">
            Halaman {page} dari {totalPages}
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
              className="p-2 rounded-xl bg-cream border border-sand disabled:opacity-40"
              aria-label="Halaman sebelumnya"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => p + 1)}
              className="p-2 rounded-xl bg-cream border border-sand disabled:opacity-40"
              aria-label="Halaman berikutnya"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </section>

      {/* Custom Confirmation Modals */}
      <ConfirmModal
        open={confirmRevokeOthers}
        title="Logout Semua Perangkat Lain?"
        description="Seluruh sesi login admin di perangkat/browser lain akan langsung dicabut. Sesi yang sedang Anda gunakan tetap aktif."
        confirmLabel="Ya, Putus Semua Sesi Lain"
        danger
        loading={actionBusy}
        onConfirm={handleRevokeOthers}
        onCancel={() => setConfirmRevokeOthers(false)}
      />

      <ConfirmModal
        open={Boolean(sessionToRevoke)}
        title="Cabut Sesi Perangkat Ini?"
        description={
          sessionToRevoke?.isCurrent
            ? "Ini adalah sesi yang sedang Anda gunakan. Anda akan langsung keluar ke halaman login."
            : `Sesi perangkat pada IP ${sessionToRevoke?.ipAddress} akan langsung diputus aksesnya.`
        }
        confirmLabel="Cabut Sesi"
        danger
        loading={actionBusy}
        onConfirm={handleRevokeSingleSession}
        onCancel={() => setSessionToRevoke(null)}
      />

      <ConfirmModal
        open={Boolean(ipToUnblock)}
        title="Buka Blokir IP?"
        description={`Alamat IP ${ipToUnblock?.ipAddress} akan dihapus dari daftar blokir aktif dan diizinkan mengakses situs kembali.`}
        confirmLabel="Buka Blokir"
        loading={actionBusy}
        onConfirm={handleUnblockIp}
        onCancel={() => setIpToUnblock(null)}
      />
    </div>
  );
}

