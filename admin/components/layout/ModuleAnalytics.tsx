"use client";
import React, { useEffect, useMemo, useState } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ChevronDown, ChevronUp } from "lucide-react";
import Select from "@/components/ui/Select";
import DateRangePicker, { type DateRange } from "@/components/ui/DateRangePicker";
import { apiClient } from "@/services/api";
import { useLanguage } from "@/services/i18n";
import { tint, useAdminColor } from "@/services/appearance";
import { formatMoney, useStoreCurrency } from "@/services/currency";

// Shared per-module Analytics section (Phase B): collapsible, range via house
// Select (All / Last 7 / 30 / 90 / Custom via shared DateRangePicker), charts
// in Recharts with palette-reactive colours. Data is whatever the module's
// /analytics endpoint returns — KPIs + a daily series + a ranked/breakdown list.
type Row = { label?: string; date?: string; value?: number; count?: number; revenue?: number; orders?: number };
export const ModuleAnalytics: React.FC<{ endpoint: string; title?: string }> = ({ endpoint }) => {
  const { t } = useLanguage(); useStoreCurrency();
  const color = useAdminColor(); const color2 = tint(color, 0.52);
  const [open, setOpen] = useState(true);
  const [range, setRange] = useState("30");
  const [custom, setCustom] = useState<DateRange | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [data, setData] = useState<any>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const params: Record<string, string> = { range };
        if (range === "custom" && custom) { params.from = custom.from; params.to = custom.to; }
        if (range === "custom" && !custom) return;
        const res = await apiClient.get(endpoint, { params });
        if (!cancelled) setData(res.data);
      } catch { if (!cancelled) setData(null); }
    })();
    return () => { cancelled = true; };
  }, [endpoint, range, custom]);
  const series: Row[] = useMemo(() => (data?.series || []).map((d: Row) => ({ label: d.date, count: d.count ?? d.orders ?? 0, value: d.value ?? d.revenue ?? 0 })), [data]);
  const bars: Row[] = useMemo(() => {
    const src = data?.breakdown || data?.topSellers || data?.topCustomers || data?.distribution || data?.byType || data?.countsByType || data?.productsPer || [];
    return src.map((d: Row) => ({ label: String(d.label ?? ""), value: Number(d.value ?? 0) }));
  }, [data]);
  const kpis = Object.entries(data?.kpis || {}) as Array<[string, number]>;
  return (
    <section data-testid="module-analytics" className="mb-4 rounded-2xl border border-(--border) bg-(--background) p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" onClick={() => setOpen(!open)} className="flex items-center gap-2 text-base font-bold text-(--text)">
          {t("Analytics")} {open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </button>
        <div className="flex items-center gap-2">
          <Select value={range} onChange={(v) => { setRange(v); if (v === "custom") setPickerOpen(true); }} options={[
            { label: t("All Time"), value: "all" }, { label: t("Last 7 Days"), value: "7" }, { label: t("Last 30 Days"), value: "30" }, { label: t("Last 90 Days"), value: "90" }, { label: t("Custom"), value: "custom" },
          ]} />
        </div>
      </div>
      {pickerOpen && (
        <DateRangePicker value={custom} onApply={(r) => { setCustom(r); setPickerOpen(false); }} onClose={() => setPickerOpen(false)} open={pickerOpen} />
      )}
      {open && (
        <div className="mt-4">
          <div className="mb-4 flex flex-wrap gap-3">
            {kpis.map(([k, v]) => (
              <div key={k} className="rounded-xl border border-(--border) px-3 py-2">
                <p className="text-[10px] font-medium text-(--text-muted)">{t(k)}</p>
                <p className="text-sm font-bold text-(--text)">{/revenue|discount|spend/i.test(k) ? formatMoney(Number(v), 2) : Number(v).toLocaleString()}</p>
              </div>
            ))}
            {kpis.length === 0 && <p className="text-sm text-(--text-muted)">{t("No analytics data yet.")}</p>}
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <div className="h-56"><ResponsiveContainer width="100%" height="100%"><AreaChart data={series}>
              <defs><linearGradient id="maFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={color} stopOpacity={0.35} /><stop offset="100%" stopColor={color} stopOpacity={0.02} /></linearGradient></defs>
              <CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="label" tick={{ fontSize: 10 }} /><YAxis tick={{ fontSize: 10 }} /><Tooltip />
              <Area type="monotone" dataKey="count" stroke={color} fill="url(#maFill)" name={t("Count")} />
              <Area type="monotone" dataKey="value" stroke={color2} fill="url(#maFill)" name={t("Value")} />
            </AreaChart></ResponsiveContainer></div>
            <div className="h-56"><ResponsiveContainer width="100%" height="100%"><BarChart data={bars} layout="vertical">
              <CartesianGrid strokeDasharray="3 3" /><XAxis type="number" tick={{ fontSize: 10 }} /><YAxis type="category" dataKey="label" width={110} tick={{ fontSize: 10 }} /><Tooltip />
              <Bar dataKey="value" name={t("Value")}>{bars.map((_, i) => <Cell key={i} fill={i % 2 ? color2 : color} />)}</Bar>
            </BarChart></ResponsiveContainer></div>
          </div>
        </div>
      )}
    </section>
  );
};
export default ModuleAnalytics;
