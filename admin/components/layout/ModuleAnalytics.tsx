"use client";
import React, { useEffect, useMemo, useState } from "react";
import { Bar, CartesianGrid, Cell, ComposedChart, Line, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ChevronDown, ChevronUp } from "lucide-react";
import Select from "@/components/ui/Select";
import DateRangePicker, { type DateRange } from "@/components/ui/DateRangePicker";
import { apiClient } from "@/services/api";
import { useLanguage } from "@/services/i18n";
import { tint, useAdminColor } from "@/services/appearance";
import { formatMoney, formatMoneyCompact, useStoreCurrency } from "@/services/currency";

// Shared per-module Analytics section (Phase B): collapsible, range via house
// Select (All / Last 7 / 30 / 90 / Custom via shared DateRangePicker). Data is
// whatever the module's /analytics endpoint returns — KPIs + a daily series +
// breakdown lists. Chart styles are Ahsan's picked samples: time series render
// as Bars + Line (muted bars for the count metric, primary line for the value
// metric; bars alone when the series has a single metric) and every
// categorical breakdown renders as a Donut with a centre total and a
// name + percentage legend.
type Row = { label?: string; date?: string; value?: number; count?: number; revenue?: number; orders?: number };
type Slice = { label: string; value: number };
type DonutSpec = { title: string; metric: string; rows: Slice[]; labelMap?: Record<string, string>; prettify?: boolean; money?: boolean };

const DONUT_COLORS = ["#34d399", "#f59e0b", "#818cf8", "#f472b6", "#2dd4bf", "#94a3b8"];

const SeriesChart: React.FC<{ series: Row[]; color: string }> = ({ series, color }) => {
  const { t } = useLanguage();
  const hasValue = series.some((d) => (Number(d.value) || 0) !== 0);
  const barColor = tint(color, 0.45);
  return (
    <div className="h-56">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={series}>
          <CartesianGrid strokeDasharray="3 3" />
          <XAxis dataKey="label" tick={{ fontSize: 10 }} />
          {/* With two metrics the value line owns the visible axis and
              the count bars ride a hidden, padded right axis (same
              arrangement as the dashboard revenue chart); a single
              metric gets one plain visible axis for its bars. */}
          <YAxis yAxisId="value" hide={!hasValue} tick={{ fontSize: 10 }} />
          <YAxis
            yAxisId="count"
            orientation={hasValue ? "right" : "left"}
            hide={hasValue}
            tick={{ fontSize: 10 }}
            domain={hasValue ? [0, (dataMax: number) => Math.max(2, Math.ceil(dataMax * 1.8))] : undefined}
          />
          <Tooltip />
          <Bar yAxisId="count" dataKey="count" fill={barColor} radius={[5, 5, 0, 0]} maxBarSize={26} name={t("Count")} />
          {hasValue && (
            <Line yAxisId="value" type="monotone" dataKey="value" stroke={color} strokeWidth={2.5} dot={false} name={t("Value")} />
          )}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
};

const DonutChart: React.FC<DonutSpec> = ({ title, metric, rows, labelMap, prettify, money }) => {
  const { t } = useLanguage();
  const total = rows.reduce((s, r) => s + (Number(r.value) || 0), 0);
  const displayLabel = (raw: string) => {
    if (labelMap?.[raw]) return t(labelMap[raw]);
    if (prettify) {
      const p = raw.replace(/_/g, " ").toLowerCase();
      return p.charAt(0).toUpperCase() + p.slice(1);
    }
    return raw;
  };
  return (
    <div className="flex h-56 flex-col">
      <p className="mb-1 text-xs font-semibold text-(--text)">{t(title)}</p>
      {total <= 0 ? (
        <div className="flex flex-1 items-center justify-center">
          <p className="text-sm text-(--text-muted)">{t("No analytics data yet.")}</p>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 items-center gap-3">
          <div className="relative h-full w-[46%] shrink-0">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Tooltip />
                <Pie data={rows} dataKey="value" nameKey="label" innerRadius="62%" outerRadius="88%" paddingAngle={2} cornerRadius={4} stroke="none">
                  {rows.map((_, i) => (
                    <Cell key={i} fill={DONUT_COLORS[i % DONUT_COLORS.length]} />
                  ))}
                </Pie>
              </PieChart>
            </ResponsiveContainer>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
              <span className="text-lg font-bold leading-none text-(--text)">
                {money ? formatMoneyCompact(total) : total.toLocaleString()}
              </span>
              <span className="mt-1 text-[10px] font-medium text-(--text-muted)">{t(metric)}</span>
            </div>
          </div>
          <ul className="min-w-0 flex-1 space-y-1.5 overflow-y-auto pr-1">
            {rows.map((r, i) => (
              <li key={i} className="flex items-center gap-2 text-[11px]">
                <span className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ backgroundColor: DONUT_COLORS[i % DONUT_COLORS.length] }} />
                <span className="min-w-0 flex-1 truncate text-(--text-muted)">{displayLabel(r.label)}</span>
                <span className="shrink-0 font-semibold text-(--text)">
                  {Math.round(((Number(r.value) || 0) / total) * 100)}%
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};

export const ModuleAnalytics: React.FC<{ endpoint: string; title?: string; stacked?: boolean }> = ({ endpoint, stacked = false }) => {
  const { t } = useLanguage(); useStoreCurrency();
  const color = useAdminColor();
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
  const series: Row[] = useMemo(() => {
    // Coupons returns its discount amounts as a separate daily series;
    // fold them in as the series value so the chart gets its real
    // second metric (redemptions as bars, discount as the line).
    const disc = new Map<string, number>(((data?.discountSeries || []) as Row[]).map((d) => [String(d.date), Number(d.value ?? 0)]));
    return ((data?.series || []) as Row[]).map((d) => ({ label: d.date, count: d.count ?? d.orders ?? 0, value: (d.value ?? d.revenue ?? 0) || disc.get(String(d.date)) || 0 }));
  }, [data]);
  const donuts: DonutSpec[] = useMemo(() => {
    if (!data) return [];
    const list = (v: unknown): Slice[] =>
      Array.isArray(v) ? v.map((d: Row) => ({ label: String(d.label ?? ""), value: Number(d.value ?? 0) })) : [];
    const out: DonutSpec[] = [];
    if (endpoint.includes("/products")) {
      out.push({ title: "Stock Health", metric: "Products", rows: list(data.stockHealth), labelMap: { in: "In Stock", low: "Low Stock", out: "Out of Stock" } });
      out.push({ title: "Top Sellers", metric: "Units", rows: list(data.topSellers) });
    } else if (endpoint.includes("/categories") || endpoint.includes("/brands")) {
      const brand = endpoint.includes("/brands");
      out.push({ title: brand ? "Products per Brand" : "Products per Category", metric: "Products", rows: list(data.productsPer) });
      out.push({ title: brand ? "Sales per Brand" : "Sales per Category", metric: "Sales", rows: list(data.salesPer), money: true });
    } else if (endpoint.includes("/media")) {
      out.push({ title: "Assets by Type", metric: "Assets", rows: list(data.countsByType), prettify: true });
      out.push({ title: "Storage by Type", metric: "Assets", rows: list(data.storageByType), prettify: true });
    } else if (endpoint.includes("/orders")) {
      out.push({ title: "Orders by Status", metric: "Orders", rows: list(data.breakdown), prettify: true });
    } else if (endpoint.includes("/returns")) {
      out.push({ title: "Returns by Status", metric: "Returns", rows: list(data.breakdown), prettify: true });
    } else if (endpoint.includes("/reviews")) {
      out.push({ title: "Rating Distribution", metric: "Reviews", rows: list(data.distribution) });
    } else if (endpoint.includes("/customers")) {
      out.push({ title: "Top Customers", metric: "Customers", rows: list(data.topCustomers), money: true });
    } else if (endpoint.includes("/activity")) {
      out.push({ title: "Actions by Type", metric: "Actions", rows: list(data.byType), prettify: true });
    }
    return out.filter((d) => d.rows.length > 0);
  }, [data, endpoint]);
  const kpis = Object.entries(data?.kpis || {}) as Array<[string, number]>;
  const chartCount = (series.length > 0 ? 1 : 0) + donuts.length;
  return (
    <section data-testid="module-analytics" className={`${stacked ? "" : "mb-4 "}rounded-2xl border border-(--border) bg-(--background) p-4 shadow-sm`}>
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
          {data === null ? (
            // Loading / failed fetch: keep the chart frame mounted with
            // an empty series, exactly like the previous charts did, so
            // the section never collapses to nothing while data loads.
            <div className={`grid gap-4 ${stacked ? "grid-cols-1" : "md:grid-cols-2"}`}>
              <div className={stacked ? undefined : "md:col-span-2"}>
                <SeriesChart series={[]} color={color} />
              </div>
            </div>
          ) : chartCount > 0 ? (
            <div className={`grid gap-4 ${stacked ? "grid-cols-1" : "md:grid-cols-2"}`}>
              {series.length > 0 && (
                <div className={!stacked && chartCount === 1 ? "md:col-span-2" : undefined}>
                  <SeriesChart series={series} color={color} />
                </div>
              )}
              {donuts.map((d, i) => (
                <div key={i} className={!stacked && chartCount === 1 ? "md:col-span-2" : undefined}>
                  <DonutChart {...d} />
                </div>
              ))}
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
};
export default ModuleAnalytics;
