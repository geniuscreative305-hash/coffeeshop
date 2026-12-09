"use client";

import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  X,
  Trash2,
  Plus,
  Minus,
  Tag,
  CheckCircle2,
  MessageCircle,
  MapPin,
  Loader2,
  ShoppingBag,
  Clock,
  RefreshCw,
  ExternalLink,
  CreditCard,
  AlertTriangle,
} from "lucide-react";
import type { CartItem } from "@/lib/types";
import type { CatalogStoreSettings } from "@/lib/catalog";
import { formatRupiah, formatWibDateTime } from "@/lib/format";
import { useToast } from "@/components/ui/ToastProvider";

declare global {
  interface Window {
    snap?: {
      pay: (
        token: string,
        callbacks?: {
          onSuccess?: (result: unknown) => void;
          onPending?: (result: unknown) => void;
          onError?: (result: unknown) => void;
          onClose?: () => void;
        }
      ) => void;
    };
  }
}

interface CreatedOrderReceipt {
  orderCode: string;
  customerName: string;
  customerPhone: string;
  orderType: string;
  tableNumber: string | null;
  paymentMethod: string;
  paymentStatus: "UNPAID" | "PENDING_PAYMENT" | "PAID" | "FAILED" | "EXPIRED" | "REFUNDED";
  orderStatus: string;
  paidAt: string | null;
  paymentExpiresAt: string | null;
  subtotal: number;
  voucherCode: string | null;
  discountAmount: number;
  totalAmount: number;
  notes: string | null;
  createdAt: string;
  itemsJson: {
    name: string;
    qty: number;
    selected_variants: { group_name: string; option_name: string }[];
    item_total: number;
  }[];
}

interface CartDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  items: CartItem[];
  boundTable: string | null;
  onReleaseTableLock: () => void;
  onUpdateQty: (cartKey: string, delta: number) => void;
  onRemoveItem: (cartKey: string) => void;
  onClearCart: () => void;
  settings: CatalogStoreSettings;
  onOrderSuccess: () => void;
}

function generateIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `idem-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function CartDrawer({
  isOpen,
  onClose,
  items,
  boundTable,
  onReleaseTableLock,
  onUpdateQty,
  onRemoveItem,
  onClearCart,
  settings,
  onOrderSuccess,
}: CartDrawerProps) {
  const { showToast } = useToast();
  const isSandboxMode = process.env.NEXT_PUBLIC_MIDTRANS_IS_PRODUCTION !== "true";

  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [orderType, setOrderType] = useState<"Dine-In" | "Pickup" | "Delivery">(
    boundTable ? "Dine-In" : "Pickup"
  );
  const [manualTable, setManualTable] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<"Cash" | "QRIS" | "Transfer">("QRIS");
  const [notes, setNotes] = useState("");
  const [honeypot, setHoneypot] = useState("");

  const [voucherInput, setVoucherInput] = useState("");
  const [appliedVoucher, setAppliedVoucher] = useState<{
    code: string;
    discountAmount: number;
  } | null>(null);
  const [isValidatingVoucher, setIsValidatingVoucher] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Idempotency key for current checkout session
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => generateIdempotencyKey());

  // Order & Midtrans Snap state
  const [activeOrder, setActiveOrder] = useState<CreatedOrderReceipt | null>(null);
  const [activeSnapToken, setActiveSnapToken] = useState<string | null>(null);
  const [isSyncingStatus, setIsSyncingStatus] = useState(false);
  const [isRetryingPayment, setIsRetryingPayment] = useState(false);
  const [remainingSeconds, setRemainingSeconds] = useState<number>(0);

  const snapScriptLoaded = useRef(false);

  // Dynamically load Midtrans snap.js
  useEffect(() => {
    const clientKey = process.env.NEXT_PUBLIC_MIDTRANS_CLIENT_KEY;
    if (!clientKey || snapScriptLoaded.current) return;
    if (document.getElementById("midtrans-snap-script")) {
      snapScriptLoaded.current = true;
      return;
    }

    const script = document.createElement("script");
    script.id = "midtrans-snap-script";
    script.src = isSandboxMode
      ? "https://app.sandbox.midtrans.com/snap/snap.js"
      : "https://app.midtrans.com/snap/snap.js";
    script.setAttribute("data-client-key", clientKey);
    script.async = true;
    document.body.appendChild(script);
    snapScriptLoaded.current = true;
  }, [isSandboxMode]);

  useEffect(() => {
    if (boundTable) setOrderType("Dine-In");
  }, [boundTable]);

  // Countdown timer for PENDING_PAYMENT
  useEffect(() => {
    if (!activeOrder || activeOrder.paymentStatus !== "PENDING_PAYMENT" || !activeOrder.paymentExpiresAt) {
      setRemainingSeconds(0);
      return;
    }

    const updateTimer = () => {
      const diff = Math.max(
        0,
        Math.floor((new Date(activeOrder.paymentExpiresAt!).getTime() - Date.now()) / 1000)
      );
      setRemainingSeconds(diff);
    };

    updateTimer();
    const timer = setInterval(updateTimer, 1000);
    return () => clearInterval(timer);
  }, [activeOrder]);

  // Sync status helper
  const syncOrderStatus = useCallback(
    async (orderCode: string, silent = false) => {
      if (!silent) setIsSyncingStatus(true);
      try {
        const res = await fetch(`/api/orders/${encodeURIComponent(orderCode)}/status`, {
          cache: "no-store",
        });
        if (!res.ok) return;
        const data = await res.json();
        if (data.order) {
          setActiveOrder((prev) => {
            if (prev?.paymentStatus !== "PAID" && data.order.paymentStatus === "PAID") {
              showToast(`Pembayaran ${orderCode} LUNAS! Pesanan masuk ke dapur.`, "success");
              onOrderSuccess();
            }
            return {
              ...data.order,
              customerName: prev?.customerName || data.order.customerName,
              customerPhone: prev?.customerPhone || data.order.customerPhone,
            };
          });
          if (data.activeTransaction?.snapToken) {
            setActiveSnapToken(data.activeTransaction.snapToken);
          }
        }
      } catch {
        // Ignore transient polling errors
      } finally {
        if (!silent) setIsSyncingStatus(false);
      }
    },
    [onOrderSuccess, showToast]
  );

  // Real-time auto-polling every 3s while awaiting payment
  useEffect(() => {
    if (!isOpen || !activeOrder || activeOrder.paymentStatus !== "PENDING_PAYMENT") return;
    const poller = setInterval(() => {
      syncOrderStatus(activeOrder.orderCode, true);
    }, 3000);
    return () => clearInterval(poller);
  }, [isOpen, activeOrder, syncOrderStatus]);

  const openSnapPopup = useCallback(
    (snapToken: string, orderCode: string) => {
      if (!window.snap) {
        showToast("Skrip Midtrans Snap sedang dimuat, coba klik Lanjutkan Pembayaran.", "info");
        return;
      }
      window.snap.pay(snapToken, {
        onSuccess: () => {
          syncOrderStatus(orderCode, false);
        },
        onPending: () => {
          showToast("Menunggu pembayaran Anda diselesaikan.", "info");
          syncOrderStatus(orderCode, true);
        },
        onError: () => {
          showToast("Pembayaran gagal atau dibatalkan. Anda dapat mencoba lagi atau ganti metode.", "error");
          syncOrderStatus(orderCode, true);
        },
        onClose: () => {
          showToast("Jendela pembayaran ditutup. Anda dapat melanjutkan atau mengganti metode.", "info");
        },
      });
    },
    [showToast, syncOrderStatus]
  );

  const subtotal = items.reduce((sum, item) => sum + item.unitTotal * item.qty, 0);
  const discountAmount = appliedVoucher ? Math.min(appliedVoucher.discountAmount, subtotal) : 0;
  const totalAmount = Math.max(0, subtotal - discountAmount);

  const handleApplyVoucher = async () => {
    const code = voucherInput.trim().toUpperCase();
    if (!code) return;

    setIsValidatingVoucher(true);
    try {
      const res = await fetch("/api/vouchers/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, subtotal }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAppliedVoucher(null);
        showToast(data.error || "Voucher tidak valid.", "error");
        return;
      }
      setAppliedVoucher({ code: data.code, discountAmount: data.discountAmount });
      showToast(`Voucher ${data.code} berhasil diterapkan!`, "success");
    } catch {
      showToast("Gagal memvalidasi voucher.", "error");
    } finally {
      setIsValidatingVoucher(false);
    }
  };

  const handleCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (items.length === 0) return;

    const effectiveTable =
      orderType === "Dine-In" ? boundTable || manualTable.trim() : null;

    if (orderType === "Dine-In" && !effectiveTable) {
      showToast("Silakan masukkan nomor meja untuk Dine-In.", "error");
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch("/api/orders/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idempotency_key: idempotencyKey,
          customer_name: customerName.trim(),
          customer_phone: customerPhone.trim(),
          order_type: orderType,
          table_number: effectiveTable,
          payment_method: paymentMethod,
          voucher_code: appliedVoucher?.code || null,
          notes: notes.trim() || null,
          company_website: honeypot,
          items: items.map((i) => ({
            product_id: i.productId,
            qty: i.qty,
            selected_variants: i.selectedVariants,
          })),
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || "Gagal membuat pesanan.", "error");
        return;
      }

      setActiveOrder(data.order);
      setActiveSnapToken(data.snapToken || null);
      onClearCart();
      setAppliedVoucher(null);
      setVoucherInput("");
      setIdempotencyKey(generateIdempotencyKey());
      onOrderSuccess();

      if (data.snapToken) {
        openSnapPopup(data.snapToken, data.order.orderCode);
      } else {
        showToast(`Pesanan ${data.order.orderCode} berhasil dibuat!`, "success");
      }
    } catch {
      showToast("Terjadi gangguan jaringan saat mengirim pesanan.", "error");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRetryPayment = async (mode: "MIDTRANS" | "CASH") => {
    if (!activeOrder) return;
    setIsRetryingPayment(true);
    try {
      const res = await fetch(
        `/api/orders/${encodeURIComponent(activeOrder.orderCode)}/retry-payment`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode,
            payment_method: mode === "CASH" ? "Cash" : "QRIS",
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || "Gagal mengganti metode pembayaran.", "error");
        return;
      }

      setActiveOrder(data.order);
      setActiveSnapToken(data.snapToken || null);

      if (mode === "CASH") {
        showToast("Berhasil beralih ke Bayar Cash di Kasir.", "success");
      } else if (data.snapToken) {
        showToast("Metode pembayaran baru siap. Membuka Midtrans Snap...", "info");
        openSnapPopup(data.snapToken, data.order.orderCode);
      }
    } catch {
      showToast("Gagal menghubungi server.", "error");
    } finally {
      setIsRetryingPayment(false);
    }
  };

  const buildWhatsappUrl = (ord: CreatedOrderReceipt) => {
    const cleanPhone = settings.whatsappNumber.replace(/[^0-9]/g, "");
    const itemLines = ord.itemsJson
      .map((i) => {
        const vars =
          i.selected_variants?.length > 0
            ? ` (${i.selected_variants.map((v) => v.option_name).join(", ")})`
            : "";
        return `• ${i.qty}x ${i.name}${vars} = ${formatRupiah(i.item_total)}`;
      })
      .join("\n");

    const payLabel =
      ord.paymentStatus === "PAID"
        ? `LUNAS (${ord.paymentMethod})`
        : ord.paymentMethod === "Cash"
        ? "Cash di Kasir (Belum Bayar)"
        : "Menunggu Pembayaran";

    const text = [
      `*PESANAN BARU — ${settings.cafeName}*`,
      `Kode Order: *${ord.orderCode}*`,
      `Nama: ${ord.customerName}`,
      `Tipe: ${ord.orderType}${ord.tableNumber ? ` (Meja ${ord.tableNumber})` : ""}`,
      `Status Bayar: *${payLabel}*`,
      ``,
      `*Detail Pesanan:*`,
      itemLines,
      ``,
      `Subtotal: ${formatRupiah(ord.subtotal)}`,
      ord.discountAmount > 0
        ? `Diskon (${ord.voucherCode}): -${formatRupiah(ord.discountAmount)}`
        : null,
      `*Total Bayar: ${formatRupiah(ord.totalAmount)}*`,
      ord.notes ? `Catatan: ${ord.notes}` : null,
    ]
      .filter(Boolean)
      .join("\n");

    return `https://wa.me/${cleanPhone}?text=${encodeURIComponent(text)}`;
  };

  const formatCountdown = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[75] flex justify-end bg-ink/50 backdrop-blur-xs">
      <div className="w-full max-w-md bg-white h-full flex flex-col shadow-2xl border-l border-sand">
        {/* Header */}
        <div className="px-5 py-4 border-b border-sand flex items-center justify-between bg-cream/70">
          <div>
            <h2 className="font-serif text-lg font-bold text-ink">
              {activeOrder
                ? activeOrder.paymentStatus === "PENDING_PAYMENT"
                  ? "Menunggu Pembayaran"
                  : "Konfirmasi Pesanan"
                : "Keranjang Saya"}
            </h2>
            {!activeOrder && (
              <p className="text-xs text-ink-muted">
                {items.reduce((s, i) => s + i.qty, 0)} item dipilih
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              setActiveOrder(null);
              setActiveSnapToken(null);
              onClose();
            }}
            className="p-2 rounded-full bg-white border border-sand text-ink-muted hover:text-ink transition-colors"
            aria-label="Tutup keranjang"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Order Status / Receipt View */}
        {activeOrder ? (
          <div className="flex-1 overflow-y-auto p-5 space-y-5">
            {activeOrder.paymentStatus === "PENDING_PAYMENT" ? (
              <>
                <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-center space-y-2">
                  <Clock className="w-9 h-9 text-amber-700 mx-auto" />
                  <p className="text-xs font-bold uppercase tracking-wider text-amber-800">
                    Menunggu Pembayaran Online
                  </p>
                  <p className="font-mono text-lg font-bold text-ink">{activeOrder.orderCode}</p>
                  <p className="text-sm font-bold text-espresso">
                    {formatRupiah(activeOrder.totalAmount)}
                  </p>
                  {remainingSeconds > 0 && (
                    <p className="text-xs font-semibold text-amber-800">
                      Batas waktu bayar: <span className="font-mono">{formatCountdown(remainingSeconds)}</span>
                    </p>
                  )}
                  <p className="text-[11px] text-ink-muted">
                    Status otomatis diperbarui setiap 3 detik setelah Anda membayar.
                  </p>
                </div>

                {/* Sandbox Simulator Helper */}
                {isSandboxMode && (
                  <div className="p-4 rounded-2xl bg-sky-50 border border-sky-200 space-y-2.5">
                    <div className="flex items-center gap-2 text-sky-900 font-bold text-xs uppercase tracking-wider">
                      <AlertTriangle className="w-4 h-4 text-sky-700" />
                      <span>Mode Sandbox Testing</span>
                    </div>
                    <p className="text-xs text-sky-900/80 leading-relaxed">
                      Gunakan Midtrans Payment Simulator untuk menyimulasikan pembayaran QRIS / Virtual Account secara instan tanpa uang sungguhan.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <a
                        href="https://simulator.sandbox.midtrans.com"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-sky-700 hover:bg-sky-800 text-white text-xs font-semibold transition-colors"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        Buka Midtrans Payment Simulator
                      </a>
                      <button
                        type="button"
                        onClick={() => syncOrderStatus(activeOrder.orderCode, false)}
                        disabled={isSyncingStatus}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white border border-sky-300 text-sky-900 text-xs font-semibold hover:bg-sky-100 disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${isSyncingStatus ? "animate-spin" : ""}`} />
                        Cek Status Sekarang
                      </button>
                    </div>
                  </div>
                )}

                <div className="space-y-2.5">
                  {activeSnapToken && (
                    <button
                      type="button"
                      onClick={() => openSnapPopup(activeSnapToken, activeOrder.orderCode)}
                      className="w-full inline-flex items-center justify-center gap-2 px-5 py-3.5 rounded-xl bg-espresso hover:bg-espresso-hover text-white text-sm font-semibold transition-colors shadow-sm"
                    >
                      <CreditCard className="w-4 h-4" />
                      Lanjutkan Pembayaran
                    </button>
                  )}

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={isRetryingPayment}
                      onClick={() => handleRetryPayment("MIDTRANS")}
                      className="px-3 py-2.5 rounded-xl border border-sand bg-cream/60 hover:border-espresso text-xs font-semibold text-ink transition-colors disabled:opacity-50"
                    >
                      Ganti Channel Midtrans
                    </button>
                    <button
                      type="button"
                      disabled={isRetryingPayment}
                      onClick={() => handleRetryPayment("CASH")}
                      className="px-3 py-2.5 rounded-xl border border-sand bg-white hover:border-espresso text-xs font-semibold text-ink transition-colors disabled:opacity-50"
                    >
                      Bayar Cash di Kasir
                    </button>
                  </div>
                </div>
              </>
            ) : activeOrder.paymentStatus === "EXPIRED" || activeOrder.paymentStatus === "FAILED" ? (
              <div className="p-5 rounded-2xl bg-rose-50 border border-rose-200 text-center space-y-2">
                <AlertTriangle className="w-10 h-10 text-rose-600 mx-auto" />
                <p className="text-xs font-bold uppercase text-rose-800">
                  Pembayaran {activeOrder.paymentStatus === "EXPIRED" ? "Kedaluwarsa" : "Gagal"}
                </p>
                <p className="font-mono text-base font-bold text-ink">{activeOrder.orderCode}</p>
                <p className="text-xs text-ink-muted">
                  Stok pesanan telah dikembalikan ke katalog. Silakan buat pesanan baru.
                </p>
              </div>
            ) : (
              <div
                className={`p-4 rounded-2xl border text-center space-y-1.5 ${
                  activeOrder.paymentStatus === "PAID"
                    ? "bg-emerald-50 border-emerald-200"
                    : "bg-amber-50 border-amber-200"
                }`}
              >
                <CheckCircle2
                  className={`w-10 h-10 mx-auto ${
                    activeOrder.paymentStatus === "PAID" ? "text-emerald-700" : "text-amber-700"
                  }`}
                />
                <p
                  className={`text-xs font-bold uppercase tracking-wider ${
                    activeOrder.paymentStatus === "PAID" ? "text-emerald-800" : "text-amber-800"
                  }`}
                >
                  {activeOrder.paymentStatus === "PAID"
                    ? `LUNAS • ${activeOrder.paymentMethod}`
                    : "Pesanan Diterima • Bayar Cash di Kasir"}
                </p>
                <p className="font-mono text-lg font-bold text-ink">{activeOrder.orderCode}</p>
                <p className="text-xs text-ink-muted">{formatWibDateTime(activeOrder.createdAt)}</p>
              </div>
            )}

            {/* Order Summary Card */}
            <div className="rounded-2xl border border-sand p-4 space-y-3 bg-cream/40 text-sm">
              <div className="flex justify-between">
                <span className="text-ink-muted">Pelanggan</span>
                <span className="font-semibold text-ink">{activeOrder.customerName}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-ink-muted">Tipe Pesanan</span>
                <span className="font-semibold text-ink">
                  {activeOrder.orderType}
                  {activeOrder.tableNumber ? ` • Meja ${activeOrder.tableNumber}` : ""}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-ink-muted">Pembayaran</span>
                <span className="font-semibold text-ink">{activeOrder.paymentMethod}</span>
              </div>

              <div className="border-t border-sand pt-3 space-y-2">
                {activeOrder.itemsJson.map((item, idx) => (
                  <div key={idx} className="flex justify-between gap-2 text-xs">
                    <div>
                      <p className="font-semibold text-ink">
                        {item.qty}x {item.name}
                      </p>
                      {item.selected_variants?.length > 0 && (
                        <p className="text-ink-muted">
                          {item.selected_variants.map((v) => v.option_name).join(", ")}
                        </p>
                      )}
                    </div>
                    <span className="font-semibold text-ink shrink-0">
                      {formatRupiah(item.item_total)}
                    </span>
                  </div>
                ))}
              </div>

              <div className="border-t border-sand pt-3 space-y-1 text-xs">
                <div className="flex justify-between text-ink-muted">
                  <span>Subtotal</span>
                  <span>{formatRupiah(activeOrder.subtotal)}</span>
                </div>
                {activeOrder.discountAmount > 0 && (
                  <div className="flex justify-between text-emerald-700 font-medium">
                    <span>Diskon ({activeOrder.voucherCode})</span>
                    <span>-{formatRupiah(activeOrder.discountAmount)}</span>
                  </div>
                )}
                <div className="flex justify-between text-base font-bold text-espresso pt-1">
                  <span>Total Bayar</span>
                  <span>{formatRupiah(activeOrder.totalAmount)}</span>
                </div>
              </div>
            </div>

            {(activeOrder.paymentStatus === "PAID" || activeOrder.paymentMethod === "Cash") && (
              <a
                href={buildWhatsappUrl(activeOrder)}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full inline-flex items-center justify-center gap-2 px-5 py-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold transition-colors shadow-sm"
              >
                <MessageCircle className="w-4 h-4" />
                Kirim Ringkasan ke WhatsApp Kasir
              </a>
            )}

            <button
              type="button"
              onClick={() => {
                setActiveOrder(null);
                setActiveSnapToken(null);
                onClose();
              }}
              className="w-full px-5 py-3 rounded-xl border border-sand text-sm font-semibold text-ink hover:bg-cream transition-colors"
            >
              Pesan Menu Lainnya
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
            <div className="w-16 h-16 rounded-full bg-cream border border-sand flex items-center justify-center text-caramel mb-4">
              <ShoppingBag className="w-7 h-7" />
            </div>
            <h3 className="font-serif text-lg font-bold text-ink">Keranjang Masih Kosong</h3>
            <p className="text-sm text-ink-muted mt-1 max-w-xs">
              Pilih kopi spesialti atau pastry favorit Anda untuk mulai memesan.
            </p>
          </div>
        ) : (
          <form onSubmit={handleCheckout} className="flex-1 flex flex-col overflow-hidden">
            {/* CSS-hidden honeypot input (NOT type="hidden") */}
            <div aria-hidden="true" className="sr-only">
              <label htmlFor="checkout-company-website">Company Website</label>
              <input
                id="checkout-company-website"
                name="company_website"
                type="text"
                tabIndex={-1}
                autoComplete="off"
                value={honeypot}
                onChange={(e) => setHoneypot(e.target.value)}
              />
            </div>
            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {/* Cart Items */}
              <div className="space-y-3">
                {items.map((item) => (
                  <div
                    key={item.cartKey}
                    className="flex gap-3 p-3 rounded-2xl border border-sand bg-cream/30"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={item.imageUrl}
                      alt={item.name}
                      className="w-16 h-16 rounded-xl object-cover border border-sand shrink-0"
                    />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-start justify-between gap-2">
                        <h4 className="text-sm font-bold text-ink leading-tight">{item.name}</h4>
                        <button
                          type="button"
                          onClick={() => onRemoveItem(item.cartKey)}
                          className="text-ink-muted hover:text-rose-600 transition-colors p-0.5"
                          aria-label="Hapus item"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                      {item.selectedVariants.length > 0 && (
                        <p className="text-[11px] text-ink-muted mt-0.5">
                          {item.selectedVariants.map((v) => v.option_name).join(" • ")}
                        </p>
                      )}
                      <div className="flex items-center justify-between mt-2">
                        <span className="text-sm font-bold text-espresso">
                          {formatRupiah(item.unitTotal * item.qty)}
                        </span>
                        <div className="flex items-center gap-1.5 border border-sand rounded-lg bg-white px-1 py-0.5">
                          <button
                            type="button"
                            onClick={() => onUpdateQty(item.cartKey, -1)}
                            className="w-6 h-6 flex items-center justify-center text-ink hover:bg-cream rounded"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <span className="w-5 text-center text-xs font-bold">{item.qty}</span>
                          <button
                            type="button"
                            onClick={() => onUpdateQty(item.cartKey, 1)}
                            className="w-6 h-6 flex items-center justify-center text-ink hover:bg-cream rounded"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {/* Voucher Input */}
              <div className="space-y-2">
                <label className="text-xs font-bold uppercase tracking-wider text-ink-muted">
                  Kode Voucher
                </label>
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <Tag className="w-4 h-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={voucherInput}
                      onChange={(e) => setVoucherInput(e.target.value.toUpperCase())}
                      placeholder="Contoh: NGOPIPAGI"
                      className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-sand bg-white text-sm uppercase focus:outline-none focus:border-espresso"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleApplyVoucher}
                    disabled={isValidatingVoucher || !voucherInput.trim()}
                    className="px-4 py-2.5 rounded-xl bg-caramel hover:bg-espresso text-white text-xs font-semibold transition-colors disabled:opacity-50"
                  >
                    {isValidatingVoucher ? "..." : "Terapkan"}
                  </button>
                </div>
                {appliedVoucher && (
                  <div className="flex items-center justify-between text-xs bg-emerald-50 text-emerald-800 px-3 py-2 rounded-xl border border-emerald-200">
                    <span>
                      Voucher <strong>{appliedVoucher.code}</strong> aktif (-
                      {formatRupiah(discountAmount)})
                    </span>
                    <button
                      type="button"
                      onClick={() => setAppliedVoucher(null)}
                      className="underline font-semibold"
                    >
                      Hapus
                    </button>
                  </div>
                )}
              </div>

              {/* Order Type & Table Binding */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold uppercase tracking-wider text-ink-muted">
                    Tipe Pesanan
                  </label>
                  {boundTable && (
                    <button
                      type="button"
                      onClick={() => {
                        onReleaseTableLock();
                        setOrderType("Pickup");
                      }}
                      className="text-[11px] font-semibold text-caramel underline hover:text-espresso"
                    >
                      Ganti ke Takeaway/Pickup
                    </button>
                  )}
                </div>

                {boundTable ? (
                  <div className="flex items-center gap-2.5 p-3 rounded-xl bg-espresso/5 border border-espresso/20 text-sm">
                    <MapPin className="w-4 h-4 text-espresso shrink-0" />
                    <div>
                      <p className="font-bold text-espresso">Dine-In • Meja {boundTable}</p>
                      <p className="text-[11px] text-ink-muted">
                        Terdeteksi otomatis dari QR Meja Anda.
                      </p>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-3 gap-2">
                      {(["Dine-In", "Pickup", "Delivery"] as const).map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => setOrderType(t)}
                          className={`py-2 px-3 rounded-xl border text-xs font-semibold transition-all ${
                            orderType === t
                              ? "bg-espresso text-white border-espresso"
                              : "bg-white text-ink border-sand hover:border-caramel"
                          }`}
                        >
                          {t}
                        </button>
                      ))}
                    </div>
                    {orderType === "Dine-In" && (
                      <input
                        type="text"
                        required
                        value={manualTable}
                        onChange={(e) => setManualTable(e.target.value)}
                        placeholder="Nomor Meja (contoh: 01)"
                        className="w-full px-3.5 py-2.5 rounded-xl border border-sand bg-white text-sm focus:outline-none focus:border-espresso"
                      />
                    )}
                  </>
                )}
              </div>

              {/* Customer Info & Payment Method */}
              <div className="space-y-3">
                <label className="block text-xs font-bold uppercase tracking-wider text-ink-muted">
                  Data Pemesan &amp; Metode Pembayaran
                </label>
                <input
                  type="text"
                  required
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Nama Lengkap"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-sand bg-white text-sm focus:outline-none focus:border-espresso"
                />
                <input
                  type="tel"
                  required
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  placeholder="Nomor WhatsApp (contoh: 08123456789)"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-sand bg-white text-sm focus:outline-none focus:border-espresso"
                />
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { value: "QRIS" as const, label: "QRIS / E-Wallet" },
                    { value: "Transfer" as const, label: "Virtual Account" },
                    { value: "Cash" as const, label: "Cash (Kasir)" },
                  ].map((pm) => (
                    <button
                      key={pm.value}
                      type="button"
                      onClick={() => setPaymentMethod(pm.value)}
                      className={`py-2 px-2 rounded-xl border text-xs font-semibold transition-all ${
                        paymentMethod === pm.value
                          ? "bg-espresso text-white border-espresso"
                          : "bg-white text-ink border-sand hover:border-caramel"
                      }`}
                    >
                      {pm.label}
                    </button>
                  ))}
                </div>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Catatan tambahan (opsional, misal: es dipisah)"
                  className="w-full px-3.5 py-2 rounded-xl border border-sand bg-white text-sm focus:outline-none focus:border-espresso resize-none"
                />
              </div>
            </div>

            {/* Footer Totals & Submit */}
            <div className="p-5 border-t border-sand bg-cream/60 space-y-3 pb-safe">
              <div className="space-y-1 text-xs">
                <div className="flex justify-between text-ink-muted">
                  <span>Subtotal</span>
                  <span>{formatRupiah(subtotal)}</span>
                </div>
                {discountAmount > 0 && (
                  <div className="flex justify-between text-emerald-700 font-semibold">
                    <span>Diskon Voucher</span>
                    <span>-{formatRupiah(discountAmount)}</span>
                  </div>
                )}
                <div className="flex justify-between text-base font-bold text-espresso pt-1">
                  <span>Total Pembayaran</span>
                  <span>{formatRupiah(totalAmount)}</span>
                </div>
              </div>

              <button
                type="submit"
                disabled={isSubmitting || !settings.isOpenNow}
                className="w-full inline-flex items-center justify-center gap-2 py-3.5 px-5 rounded-xl bg-espresso hover:bg-espresso-hover text-white text-sm font-semibold transition-colors shadow-sm disabled:opacity-50"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Memproses Pesanan...</span>
                  </>
                ) : !settings.isOpenNow ? (
                  <span>Toko Sedang Tutup</span>
                ) : (
                  <span>Buat Pesanan Sekarang</span>
                )}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
