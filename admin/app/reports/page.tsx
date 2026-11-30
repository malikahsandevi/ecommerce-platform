"use client";

// Reports (Phase 12, REPORT B15) — dedicated page like Activity and
// Returns. Every figure comes from GET /api/reports, which computes
// from real orders with the dashboard's own definitions (revenue
// excludes cancelled AND refunded orders; days are store days). The
// period control is the admin's ONE uniform date rule: All Dates ·
// Last 7 · Last 30 · Last 90 · Custom (shared DateRangePicker). A
// month-end summary is a Custom range over that month — no separate
// month picker, so the page never grows a second date pattern.
// Exports are .xlsx only, through the same role gate as every other
// export (Super Admin / Admin + the matrix's Reports Export tick);
// the buttons stay visible for everyone (show, don't remove).
import React, { useCallback, useEffect, useState } from "react";
import { BarChart3, Download } from "lucide-react";
import TopBar from "@/components/ui/TopBar";
import PermissionNotice from "@/components/ui/PermissionNotice";
import Select from "@/components/ui/Select";
import DateRangePicker, {
  formatRangeDayShort,
  type DateRange,
} from "@/components/ui/DateRangePicker";
import { apiClient, extractApiError } from "@/services/api";
import { useAdminAuth } from "@/services/authContext";
import { useLanguage } from "@/services/i18n";
import { presetRangeInStoreTz, useStoreTimeZone } from "@/services/storeTime";
import { formatMoney, useStoreCurrency } from "@/services/currency";
import { toast } from "@/components/ui/Toast";

interface BreakdownRow {
  period: string;
  orders: number;
  grossSales: number;
  discounts: number;
  tax: number;
  shipping: number;
  revenue: number;
  refunds: number;
  netRevenue: number;
}

interface CodUnpaid {
  id: string;
  orderNumber: string;
  customer: string;
  customerEmail: string;
  amount: number;
  deliveredAt?: string | null;
  daysSinceDelivery?: number | null;
}

interface ReportData {
  period: { from: string | null; to: string | null; storeTimeZone: string; granularity: "day" | "week" };
  sales: {
    ordersCount: number;
    countedOrders: number;
    cancelledOrders: number;
    grossSales: number;
    discounts: number;
    taxCollected: number;
    shippingCharged: number;
    grossRevenue: number;
    refunds: {
      total: number;
      fromReturns: number;
      completedReturns: number;
      fromRefundedOrders: number;
      refundedOrders: number;
    };
    netRevenue: number;
    averageOrderValue: number;
  };
  tax: { total: number };
  cod: {
    orders: number;
    delivered: number;
    paid: number;
    unpaid: number;
    expected: number;
    collected: number;
    outstanding: number;
    unpaidOrders: CodUnpaid[];
  };
  breakdown: BreakdownRow[];
}

type PeriodKey = "all" | "7" | "30" | "90" | "custom";

const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-11-05" → "5 Nov 2026" (the key IS a store day; render it as-is). */
const formatDayKey = (key: string): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key || "");
  if (!m) return key || "—";
  return `${Number(m[3])} ${MONTH_SHORT[Number(m[2]) - 1]} ${m[1]}`;
};

function StatCard({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-2xl border border-[var(--border)] bg-[var(--background)] p-3.5">
      <p className="text-[11px] font-semibold text-[var(--text-muted)]">{label}</p>
      <p className="mt-1 text-lg font-bold leading-none">{value}</p>
      {hint ? <p className="mt-1.5 text-[11px] text-[var(--text-muted)]">{hint}</p> : null}
    </div>
  );
}

export default function ReportsPage() {
  const { isAuthenticated, user, hasPermission } = useAdminAuth();
  const { t } = useLanguage();
  const storeTz = useStoreTimeZone();
  useStoreCurrency();
  const canView = typeof hasPermission !== "function" || hasPermission("Reports", "view");
  const [forbidden, setForbidden] = useState(false);
  const [report, setReport] = useState<ReportData | null>(null);
  const [loading, setLoading] = useState(true);
  const [period, setPeriod] = useState<PeriodKey>("30");
  const [presetWindow, setPresetWindow] = useState<DateRange>(() => presetRangeInStoreTz(30));
  const [customRange, setCustomRange] = useState<DateRange | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [exporting, setExporting] = useState<string | null>(null);

  // Preset windows are STORE days (same helper as the dashboard's
  // Revenue Analytics); recompute when the store timezone lands.
  useEffect(() => {
    if (!storeTz || period === "custom" || period === "all") return;
    setPresetWindow(presetRangeInStoreTz(Number(period)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeTz]);

  const effectiveRange: DateRange | null =
    period === "all" ? null : period === "custom" ? customRange : presetWindow;

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await apiClient.get("/reports", {
        params: effectiveRange ? { from: effectiveRange.from, to: effectiveRange.to } : {},
      });
      setReport(data as ReportData);
    } catch (error) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      if ((error as any)?.response?.status === 403) setForbidden(true);
      else toast.error(t("Couldn't load reports"));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveRange?.from, effectiveRange?.to, period, t]);

  useEffect(() => {
    if (isAuthenticated && canView) void fetchData();
    else if (isAuthenticated) setLoading(false);
  }, [isAuthenticated, canView, fetchData]);

  const handleExport = useCallback(
    async (section: "sales" | "tax" | "cod") => {
      // Show, don't remove: every role sees the button; roles that
      // may not export get the notice here and a 403 from the API.
      if (user?.role !== "Super Admin" && user?.role !== "Admin") {
        toast.error(t("Only Super Admin and Admin can export data."));
        return;
      }
      setExporting(section);
      try {
        const response = await apiClient.get("/reports/export", {
          params: {
            section,
            ...(effectiveRange ? { from: effectiveRange.from, to: effectiveRange.to } : {}),
          },
          responseType: "blob",
        });
        const disposition = String(response.headers?.["content-disposition"] || "");
        const match = /filename="?([^"]+)"?/.exec(disposition);
        const url = URL.createObjectURL(response.data as Blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = match ? match[1] : `reports-${section}.xlsx`;
        link.click();
        URL.revokeObjectURL(url);
        toast.success(t("Export downloaded."));
      } catch (error) {
        let message = extractApiError(error);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const data = (error as any)?.response?.data;
        if (typeof Blob !== "undefined" && data instanceof Blob) {
          try {
            const parsed = JSON.parse(await data.text());
            if (parsed?.message) message = parsed.message;
          } catch {
            /* keep the fallback message */
          }
        }
        toast.error(message);
      } finally {
        setExporting(null);
      }
    },
    [effectiveRange, user?.role, t],
  );

  const topBarUser = {
    name: user?.name || "Admin",
    role: user?.role || "Admin",
    email: user?.email,
    avatar: user?.avatar || "",
  };

  if (isAuthenticated && (!canView || forbidden)) {
    return (
      <div className="flex-1 min-w-0 p-3 bg-[var(--background)] text-[var(--text)] flex flex-col gap-3">
        <TopBar title={t("Reports")} subtitle={t("Sales, tax and COD from real orders")} user={topBarUser} />
        <PermissionNotice section="Reports" />
      </div>
    );
  }

  const periodLabel = (row: BreakdownRow) =>
    report?.period.granularity === "week"
      ? `${t("Week of")} ${formatDayKey(row.period)}`
      : formatDayKey(row.period);

  const formatWhen = (iso?: string | null): string => {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "—";
    return d.toLocaleString(undefined, {
      ...(storeTz ? { timeZone: storeTz } : {}),
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  };

  const exportButton = (section: "sales" | "tax" | "cod") => (
    <button
      type="button"
      disabled={exporting === section}
      onClick={() => void handleExport(section)}
      className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold border border-[var(--border)] disabled:opacity-40 hover:bg-[var(--background)] transition-colors"
    >
      <Download className="w-3.5 h-3.5" />
      {exporting === section ? t("Exporting...") : t("Export")}
    </button>
  );

  const s = report?.sales;
  const cod = report?.cod;

  return (
    <div className="flex-1 min-w-0 p-3 bg-[var(--background)] text-[var(--text)] flex flex-col gap-3">
      <TopBar title={t("Reports")} subtitle={t("Sales, tax and COD from real orders")} user={topBarUser} globalSearch />

      <div className="flex items-center justify-between gap-3 flex-wrap">
        <p className="text-xs text-[var(--text-muted)]">
          {t("For a month-end summary, pick Custom and set the range to that month.")}
        </p>
        <Select
          variant="primary"
          size="md"
          triggerFullWidth
          value={period}
          onChange={(value) => {
            if (value === "custom") {
              setPickerOpen(true);
              return;
            }
            setPeriod(value as PeriodKey);
            if (value !== "all") setPresetWindow(presetRangeInStoreTz(Number(value)));
          }}
          options={[
            { label: t("All Dates"), value: "all" },
            { label: t("Last 7 Days"), value: "7" },
            { label: t("Last 30 Days"), value: "30" },
            { label: t("Last 90 Days"), value: "90" },
            { label: t("Custom"), value: "custom" },
          ]}
          triggerLabel={
            period === "custom" && customRange
              ? `${formatRangeDayShort(customRange.from)} – ${formatRangeDayShort(customRange.to)}`
              : undefined
          }
          aria-label={t("Report period")}
          className="min-w-40"
        />
        <DateRangePicker
          open={pickerOpen}
          value={customRange}
          onClose={() => setPickerOpen(false)}
          onApply={(next) => {
            setCustomRange(next);
            setPeriod("custom");
            setPickerOpen(false);
          }}
        />
      </div>

      {loading && !report ? (
        <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] py-16 text-center text-xs text-[var(--text-muted)]">
          {t("Loading...")}
        </div>
      ) : !report || !s || !cod ? (
        <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] flex flex-col items-center justify-center gap-1.5 py-16 text-center">
          <span className="w-11 h-11 rounded-2xl bg-[var(--primary-soft)] text-[var(--primary)] flex items-center justify-center">
            <BarChart3 className="w-5 h-5" />
          </span>
          <p className="text-xs font-semibold">{t("No report data")}</p>
          <p className="text-[11px] text-[var(--text-muted)]">{t("Try a different period.")}</p>
        </div>
      ) : (
        <>
          {/* ── 1 · Sales Summary ─────────────────────────────── */}
          <section className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4 flex flex-col gap-4">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <h2 className="text-sm font-bold">{t("Sales Summary")}</h2>
              {exportButton("sales")}
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <StatCard label={t("Orders")} value={String(s.ordersCount)} hint={`${s.cancelledOrders} ${t("cancelled")}`} />
              <StatCard label={t("Gross Sales")} value={formatMoney(s.grossSales, 2)} />
              <StatCard label={t("Discounts Given")} value={formatMoney(s.discounts, 2)} />
              <StatCard label={t("Shipping Charged")} value={formatMoney(s.shippingCharged, 2)} />
              <StatCard
                label={t("Refunds")}
                value={formatMoney(s.refunds.total, 2)}
                hint={`${t("Returns")}: ${formatMoney(s.refunds.fromReturns, 2)} · ${t("Refunded orders")}: ${formatMoney(s.refunds.fromRefundedOrders, 2)}`}
              />
              <StatCard label={t("Net Revenue")} value={formatMoney(s.netRevenue, 2)} />
              <StatCard label={t("Average Order Value")} value={formatMoney(s.averageOrderValue, 2)} />
              <StatCard label={t("Tax Collected")} value={formatMoney(s.taxCollected, 2)} />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs min-w-[820px]">
                <thead>
                  <tr className="border-b border-[var(--border)] text-[var(--text-muted)]">
                    <th className="py-2 pr-3 font-semibold">{t("Period")}</th>
                    <th className="py-2 pr-3 font-semibold">{t("Orders")}</th>
                    <th className="py-2 pr-3 font-semibold">{t("Gross Sales")}</th>
                    <th className="py-2 pr-3 font-semibold">{t("Discounts")}</th>
                    <th className="py-2 pr-3 font-semibold">{t("Tax")}</th>
                    <th className="py-2 pr-3 font-semibold">{t("Shipping")}</th>
                    <th className="py-2 pr-3 font-semibold">{t("Revenue")}</th>
                    <th className="py-2 pr-3 font-semibold">{t("Refunds")}</th>
                    <th className="py-2 font-semibold">{t("Net Revenue")}</th>
                  </tr>
                </thead>
                <tbody>
                  {report.breakdown.map((row) => (
                    <tr key={row.period} className="border-b border-[var(--border)]/60 last:border-0">
                      <td className="py-2.5 pr-3 font-semibold whitespace-nowrap">{periodLabel(row)}</td>
                      <td className="py-2.5 pr-3">{row.orders}</td>
                      <td className="py-2.5 pr-3">{formatMoney(row.grossSales, 2)}</td>
                      <td className="py-2.5 pr-3">{formatMoney(row.discounts, 2)}</td>
                      <td className="py-2.5 pr-3">{formatMoney(row.tax, 2)}</td>
                      <td className="py-2.5 pr-3">{formatMoney(row.shipping, 2)}</td>
                      <td className="py-2.5 pr-3">{formatMoney(row.revenue, 2)}</td>
                      <td className="py-2.5 pr-3">{formatMoney(row.refunds, 2)}</td>
                      <td className="py-2.5 font-semibold">{formatMoney(row.netRevenue, 2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* ── 2 · Tax Collected ─────────────────────────────── */}
          <section className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4 flex flex-col gap-4">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <h2 className="text-sm font-bold">{t("Tax Collected")}</h2>
              {exportButton("tax")}
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <StatCard
                label={t("Total Tax Collected")}
                value={formatMoney(report.tax.total, 2)}
                hint={t("The tax recorded on each order in this period — orders record one tax figure, so no rate breakdown exists.")}
              />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs min-w-[520px]">
                <thead>
                  <tr className="border-b border-[var(--border)] text-[var(--text-muted)]">
                    <th className="py-2 pr-3 font-semibold">{t("Period")}</th>
                    <th className="py-2 pr-3 font-semibold">{t("Orders")}</th>
                    <th className="py-2 pr-3 font-semibold">{t("Gross Sales")}</th>
                    <th className="py-2 font-semibold">{t("Tax Collected")}</th>
                  </tr>
                </thead>
                <tbody>
                  {report.breakdown.map((row) => (
                    <tr key={row.period} className="border-b border-[var(--border)]/60 last:border-0">
                      <td className="py-2.5 pr-3 font-semibold whitespace-nowrap">{periodLabel(row)}</td>
                      <td className="py-2.5 pr-3">{row.orders}</td>
                      <td className="py-2.5 pr-3">{formatMoney(row.grossSales, 2)}</td>
                      <td className="py-2.5 font-semibold">{formatMoney(row.tax, 2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* ── 3 · COD Reconciliation ────────────────────────── */}
          <section className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4 flex flex-col gap-4">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <h2 className="text-sm font-bold">{t("COD Reconciliation")}</h2>
              {exportButton("cod")}
            </div>
            <p className="text-[11px] text-[var(--text-muted)]">
              {t("A delivered COD order counts as collected when its payment is marked Paid — automatically on delivery, or by staff.")}
            </p>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
              <StatCard label={t("COD Orders")} value={String(cod.orders)} />
              <StatCard label={t("Delivered")} value={String(cod.delivered)} />
              <StatCard label={t("Marked Paid")} value={String(cod.paid)} />
              <StatCard label={t("Expected")} value={formatMoney(cod.expected, 2)} hint={t("Totals of delivered COD orders")} />
              <StatCard label={t("Collected")} value={formatMoney(cod.collected, 2)} />
              <StatCard label={t("Outstanding")} value={formatMoney(cod.outstanding, 2)} />
            </div>
            <h3 className="text-xs font-bold">{t("Delivered but Unpaid")}</h3>
            {cod.unpaidOrders.length === 0 ? (
              <p className="text-[11px] text-[var(--text-muted)]">{t("No delivered COD orders are waiting for payment in this period.")}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs min-w-[640px]">
                  <thead>
                    <tr className="border-b border-[var(--border)] text-[var(--text-muted)]">
                      <th className="py-2 pr-3 font-semibold">{t("Order #")}</th>
                      <th className="py-2 pr-3 font-semibold">{t("Customer")}</th>
                      <th className="py-2 pr-3 font-semibold">{t("Amount")}</th>
                      <th className="py-2 pr-3 font-semibold">{t("Delivered")}</th>
                      <th className="py-2 font-semibold">{t("Days Since Delivery")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cod.unpaidOrders.map((o) => (
                      <tr key={o.id} className="border-b border-[var(--border)]/60 last:border-0">
                        <td className="py-2.5 pr-3 font-semibold">{o.orderNumber}</td>
                        <td className="py-2.5 pr-3">
                          {o.customer}
                          {o.customerEmail ? <span className="block text-[11px] text-[var(--text-muted)]">{o.customerEmail}</span> : null}
                        </td>
                        <td className="py-2.5 pr-3 font-semibold">{formatMoney(o.amount, 2)}</td>
                        <td className="py-2.5 pr-3 whitespace-nowrap">{formatWhen(o.deliveredAt)}</td>
                        <td className="py-2.5">{o.daysSinceDelivery == null ? "—" : o.daysSinceDelivery}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
