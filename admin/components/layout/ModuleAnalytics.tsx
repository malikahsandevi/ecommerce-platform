"use client";
import React, { useEffect, useMemo, useState } from "react";
import { Area, CartesianGrid, ComposedChart, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ChevronDown, ChevronUp } from "lucide-react";
import Select from "@/components/ui/Select";
import DateRangePicker, { formatRangeDayShort, type DateRange } from "@/components/ui/DateRangePicker";
import { apiClient } from "@/services/api";
import { useLanguage } from "@/services/i18n";
import { tint, useAdminColor } from "@/services/appearance";
import { formatMoney, formatMoneyCompact, useStoreCurrency } from "@/services/currency";
import {
  CHART_AXIS_LINE,
  CHART_GRID,
  CHART_MARGIN,
  CHART_TICK,
  ChartTooltipShell,
  areaGradient,
  buildAxisTicks,
  chartCursor,
  rampColor,
} from "./chartKit";

// Shared per-module Analytics section (Phase B): collapsible, range via house
// Select (All / Last 7 / 30 / 90 / Custom via shared DateRangePicker). Data is
// whatever the module's /analytics endpoint returns — KPIs + a daily series +
// breakdown lists.
//
// Chart styling (Ahsan's order, 2026-12-08 — "pury admin me graph
// dashboard waly lagwo"): every chart here mirrors the dashboard's
// Revenue Analytics chart, the design reference, through the shared
// helpers in chartKit — time series as smooth monotone Areas with
// gradient fills (solid palette line for the value metric, dashed
// tint line for the count metric on a hidden padded axis; a single
// metric gets the solid treatment alone), the dashboard's grid, axes,
// diagonal date labels with its auto tick ladder, legend and tooltip.
// Categorical breakdowns render as ranked palette-ramp bars with the
// dashboard's legend language (colour chip, name, value, share) —
// the same family as the dashboard's Orders-by-Status card — instead
// of the old fixed-rainbow donuts. This supersedes the 2026-12-03
// Bars+Line / Donut picks for the module pages only; the dashboard
// page itself is untouched. Presentation only: same endpoints, same
// series, same values, same ranges.
type Row = { label?: string; date?: string; value?: number; count?: number; revenue?: number; orders?: number };
type Slice = { label: string; value: number };
type BreakdownSpec = { title: string; metric: string; rows: Slice[]; labelMap?: Record<string, string>; prettify?: boolean; money?: boolean };

const compactNum = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

const SeriesChart: React.FC<{ series: Row[]; color: string; money?: boolean }> = ({ series, color, money = false }) => {
  const { t } = useLanguage();
  useStoreCurrency();
  const hasValue = series.some((d) => (Number(d.value) || 0) !== 0);
  const countColor = tint(color, 0.52);
  // X labels in the dashboard's short day form ("3 Dec"); the raw day
  // keys stay in the data — only their rendering changes.
  const data = series.map((d) => ({
    label: formatRangeDayShort(String(d.label ?? "")) || String(d.label ?? ""),
    count: Number(d.count) || 0,
    value: Number(d.value) || 0,
  }));
  const axisTicks = buildAxisTicks(data.map((d) => d.label));
  const fmtValue = (v: number) => (money ? formatMoneyCompact(v) : compactNum.format(v));

  const SeriesTooltip = ({
    active,
    payload,
    label,
  }: {
    active?: boolean;
    payload?: Array<{ payload: { count: number; value: number } }>;
    label?: string;
  }) => {
    useStoreCurrency();
    if (!active || !payload?.length) return null;
    const point = payload[0].payload;
    return (
      <ChartTooltipShell label={label}>
        {hasValue ? (
          <>
            <p className="text-sm font-bold text-(--text)">
              {t("Value")} {money ? formatMoney(point.value, 2) : point.value.toLocaleString()}
            </p>
            <p className="text-[11px] font-medium text-(--text-muted)">
              {point.count.toLocaleString()} {t("Count").toLowerCase()}
            </p>
          </>
        ) : (
          <p className="text-sm font-bold text-(--text)">
            {point.count.toLocaleString()} {t("Count").toLowerCase()}
          </p>
        )}
      </ChartTooltipShell>
    );
  };

  return (
    <div>
      {/* Legend — the dashboard's own: solid swatch = the value
          metric, dashed swatch = the count metric. */}
      <div className="flex items-center gap-5 mt-1 mb-1 text-[11px] font-medium text-(--text-muted)">
        {hasValue && (
          <span className="inline-flex items-center gap-2">
            <span className="inline-block w-5 border-t-[2.5px] rounded" style={{ borderColor: color }} />
            {t("Value")}
          </span>
        )}
        <span className="inline-flex items-center gap-2">
          <span
            className={`inline-block w-5 border-t-[2.5px] rounded ${hasValue ? "border-dashed" : ""}`}
            style={{ borderColor: hasValue ? countColor : color }}
          />
          {t("Count")}
        </span>
      </div>
      <div className="h-56">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={CHART_MARGIN}>
            <defs>
              {areaGradient("moduleValueFill", color, 0.28)}
              {areaGradient("moduleCountFill", hasValue ? countColor : color, hasValue ? 0.12 : 0.28)}
            </defs>
            <CartesianGrid {...CHART_GRID} />
            <XAxis
              dataKey="label"
              tick={CHART_TICK}
              axisLine={false}
              tickLine={false}
              dy={4}
              tickMargin={4}
              ticks={axisTicks}
              interval={0}
              angle={-35}
              textAnchor="end"
              height={52}
            />
            {/* The value axis carries the dashboard's border line; the
                count axis hides on the right with the padded domain
                when both metrics exist, and becomes the visible axis
                (same styling) when the count is the only metric. */}
            <YAxis
              yAxisId="value"
              hide={!hasValue}
              tick={CHART_TICK}
              axisLine={CHART_AXIS_LINE}
              tickLine={false}
              width={54}
              tickMargin={6}
              tickFormatter={fmtValue}
            />
            <YAxis
              yAxisId="count"
              orientation={hasValue ? "right" : "left"}
              hide={hasValue}
              tick={CHART_TICK}
              axisLine={CHART_AXIS_LINE}
              tickLine={false}
              width={54}
              tickMargin={6}
              tickFormatter={(v: number) => compactNum.format(v)}
              domain={hasValue ? [0, (dataMax: number) => Math.max(2, Math.ceil(dataMax * 1.8))] : undefined}
            />
            <Tooltip content={<SeriesTooltip />} cursor={chartCursor(color)} />
            {hasValue && (
              <Area
                yAxisId="value"
                type="monotone"
                dataKey="value"
                stroke={color}
                strokeWidth={2.5}
                fill="url(#moduleValueFill)"
                dot={false}
                activeDot={{ r: 4.5, fill: color, stroke: "#fff", strokeWidth: 2 }}
                name={t("Value")}
              />
            )}
            <Area
              yAxisId="count"
              type="monotone"
              dataKey="count"
              stroke={hasValue ? countColor : color}
              strokeWidth={hasValue ? 2 : 2.5}
              strokeDasharray={hasValue ? "6 6" : undefined}
              fill="url(#moduleCountFill)"
              dot={false}
              activeDot={{ r: hasValue ? 4 : 4.5, fill: hasValue ? countColor : color, stroke: "#fff", strokeWidth: 2 }}
              name={t("Count")}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
};

const BreakdownChart: React.FC<BreakdownSpec> = ({ title, metric, rows, labelMap, prettify, money }) => {
  const { t } = useLanguage();
  useStoreCurrency();
  const color = useAdminColor();
  const total = rows.reduce((s, r) => s + (Number(r.value) || 0), 0);
  const displayLabel = (raw: string) => {
    if (labelMap?.[raw]) return t(labelMap[raw]);
    if (prettify) {
      const p = raw.replace(/_/g, " ").toLowerCase();
      return p.charAt(0).toUpperCase() + p.slice(1);
    }
    return raw;
  };
  const fmt = (v: number) => (money ? formatMoneyCompact(v) : v.toLocaleString());
  return (
    <div className="flex h-56 flex-col">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <p className="text-xs font-semibold text-(--text)">{t(title)}</p>
        {total > 0 && (
          <p className="shrink-0 text-[11px] font-medium text-(--text-muted)">
            <span className="text-sm font-bold text-(--text)">{fmt(total)}</span> {t(metric)}
          </p>
        )}
      </div>
      {total <= 0 ? (
        <div className="flex flex-1 items-center justify-center">
          <p className="text-sm text-(--text-muted)">{t("No analytics data yet.")}</p>
        </div>
      ) : (
        <ul className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          {rows.map((r, i) => {
            const c = rampColor(color, i, rows.length);
            const pct = ((Number(r.value) || 0) / total) * 100;
            return (
              <li key={i}>
                <div className="flex items-center gap-2 text-[11px]">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ backgroundColor: c }} />
                  <span className="min-w-0 flex-1 truncate text-(--text-muted)">{displayLabel(r.label)}</span>
                  <span className="shrink-0 font-semibold text-(--text)">{fmt(Number(r.value) || 0)}</span>
                  <span className="shrink-0 font-medium text-(--text-muted)">{Math.round(pct)}%</span>
                </div>
                <div
                  className="mt-1.5 h-2 overflow-hidden rounded-full"
                  style={{ backgroundColor: `color-mix(in srgb, ${c} 15%, transparent)` }}
                >
                  <div
                    className="h-full rounded-full"
                    style={{ width: `${pct}%`, backgroundImage: `linear-gradient(90deg, ${tint(c, 0.35)}, ${c})` }}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};

// Growth-over-time multi-line (Ahsan 2026-12-12): top brands /
// categories' daily revenue lines so growth per entity is visible
// and comparable in one graph, dashboard chart language.
type GrowthSpec = { labels: string[]; series: Array<Record<string, string | number>> };
const GrowthChart: React.FC<{ growth: GrowthSpec; title: string }> = ({ growth, title }) => {
  const { t } = useLanguage();
  useStoreCurrency();
  const color = useAdminColor();
  const data = growth.series.map((d) => ({
    ...d,
    label: formatRangeDayShort(String(d.date ?? "")) || String(d.date ?? ""),
  }));
  const axisTicks = buildAxisTicks(data.map((d) => String(d.label)));
  const colors = growth.labels.map((_, i) => rampColor(color, i, Math.max(growth.labels.length, 2)));
  return (
    <div>
      <p className="text-xs font-semibold text-(--text)">{t(title)}</p>
      <div className="mt-1.5 mb-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-medium text-(--text-muted)">
        {growth.labels.map((label, i) => (
          <span key={label} className="inline-flex items-center gap-1.5">
            <span className="inline-block w-4 border-t-[2.5px] rounded" style={{ borderColor: colors[i] }} />
            {label}
          </span>
        ))}
      </div>
      <div className="h-56">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={CHART_MARGIN}>
            <CartesianGrid {...CHART_GRID} />
            <XAxis dataKey="label" tick={CHART_TICK} axisLine={false} tickLine={false} dy={4} tickMargin={4} ticks={axisTicks} interval={0} angle={-35} textAnchor="end" height={52} />
            <YAxis tick={CHART_TICK} axisLine={CHART_AXIS_LINE} tickLine={false} width={54} tickMargin={6} tickFormatter={(v: number) => formatMoneyCompact(v)} />
            <Tooltip
              cursor={chartCursor(color)}
              content={({ active, payload, label }) =>
                active && payload?.length ? (
                  <ChartTooltipShell label={String(label ?? "")}>
                    {payload.map((entry) => (
                      <p key={String(entry.dataKey)} className="text-[12px] font-semibold" style={{ color: entry.color }}>
                        {String(entry.dataKey)}: {formatMoney(Number(entry.value) || 0, 2)}
                      </p>
                    ))}
                  </ChartTooltipShell>
                ) : null
              }
            />
            {growth.labels.map((label, i) => (
              <Line key={label} type="monotone" dataKey={label} stroke={colors[i]} strokeWidth={2.5} dot={false} activeDot={{ r: 4, stroke: "#fff", strokeWidth: 2 }} />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
};

// Comparison rows (Ahsan 2026-12-12): rank, products, sales, share
// and growth vs the previous equal-length period — the numbers an
// admin actually compares brands/categories by.
type ComparisonRow = { label: string; products: number; sales: number; units: number; share: number; growth: number | null };
const ComparisonList: React.FC<{ rows: ComparisonRow[]; title: string }> = ({ rows, title }) => {
  const { t } = useLanguage();
  useStoreCurrency();
  const color = useAdminColor();
  const max = Math.max(...rows.map((r) => r.sales), 1);
  return (
    <div>
      <p className="mb-2 text-xs font-semibold text-(--text)">{t(title)}</p>
      <ul className="space-y-3">
        {rows.map((r, i) => {
          const c = rampColor(color, i, Math.max(rows.length, 2));
          const up = (r.growth ?? 0) >= 0;
          return (
            <li key={r.label}>
              <div className="flex items-center gap-2 text-[11px]">
                <span className="w-4 shrink-0 font-bold text-(--text-muted)">{i + 1}</span>
                <span className="min-w-0 flex-1 truncate font-medium text-(--text)">{r.label}</span>
                <span className="shrink-0 text-(--text-muted)">{r.products} {t("Products").toLowerCase()}</span>
                <span className="shrink-0 font-semibold text-(--text)">{formatMoneyCompact(r.sales)}</span>
                <span className="shrink-0 text-(--text-muted)">{r.share}%</span>
                {r.growth !== null && (
                  <span className={`shrink-0 rounded-full px-1.5 py-0.5 font-bold ${up ? "bg-emerald-500/15 text-emerald-600" : "bg-red-500/15 text-red-600"}`}>
                    {up ? "▲" : "▼"} {Math.abs(r.growth)}%
                  </span>
                )}
              </div>
              <div className="mt-1.5 ml-6 h-2 overflow-hidden rounded-full" style={{ backgroundColor: `color-mix(in srgb, ${c} 15%, transparent)` }}>
                <div className="h-full rounded-full" style={{ width: `${(r.sales / max) * 100}%`, backgroundImage: `linear-gradient(90deg, ${tint(c, 0.35)}, ${c})` }} />
              </div>
            </li>
          );
        })}
      </ul>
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
  const [failed, setFailed] = useState(false);
  const [reloadCount, setReloadCount] = useState(0);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const params: Record<string, string> = { range };
        if (range === "custom" && custom) { params.from = custom.from; params.to = custom.to; }
        if (range === "custom" && !custom) return;
        const res = await apiClient.get(endpoint, { params });
        if (!cancelled) { setData(res.data); setFailed(false); }
      } catch {
        // A failed fetch is not "no data": keep any loaded data on
        // screen and offer a Retry below instead of silently
        // blanking the section.
        if (!cancelled) setFailed(true);
      }
    })();
    return () => { cancelled = true; };
  }, [endpoint, range, custom, reloadCount]);
  const series: Row[] = useMemo(() => {
    // Coupons returns its discount amounts as a separate daily series;
    // fold them in as the series value so the chart gets its real
    // second metric (redemptions as the count, discount as the value).
    const disc = new Map<string, number>(((data?.discountSeries || []) as Row[]).map((d) => [String(d.date), Number(d.value ?? 0)]));
    return ((data?.series || []) as Row[]).map((d) => ({ label: d.date, count: d.count ?? d.orders ?? 0, value: (d.value ?? d.revenue ?? 0) || disc.get(String(d.date)) || 0 }));
  }, [data]);
  // The series' value metric is money for Orders (revenue) and
  // Coupons (discount); every other module's series is counts only.
  const seriesMoney = endpoint.includes("/orders") || endpoint.includes("/coupons");
  const breakdowns: BreakdownSpec[] = useMemo(() => {
    if (!data) return [];
    const list = (v: unknown): Slice[] =>
      Array.isArray(v) ? v.map((d: Row) => ({ label: String(d.label ?? ""), value: Number(d.value ?? 0) })) : [];
    const out: BreakdownSpec[] = [];
    if (endpoint.includes("/products")) {
      out.push({ title: "Stock Health", metric: "Products", rows: list(data.stockHealth), labelMap: { in: "In Stock", low: "Low Stock", out: "Out of Stock" } });
      out.push({ title: "Top Sellers", metric: "Units", rows: list(data.topSellers) });
    } else if (endpoint.includes("/categories") || endpoint.includes("/brands")) {
      const brand = endpoint.includes("/brands");
      // Top Brands graph (Ahsan 2026-12-14): same ranking as the
      // storefront Top Brands — live product count desc, top 12.
      out.push(brand
        ? { title: "Top Brands", metric: "Products", rows: list(data.productsPer).filter((r) => r.value > 0).sort((a, b) => b.value - a.value).slice(0, 12) }
        : { title: "Products per Category", metric: "Products", rows: list(data.productsPer) });
      out.push({ title: brand ? "Sales per Brand" : "Sales per Category", metric: "Sales", rows: list(data.salesPer), money: true });
    } else if (endpoint.includes("/media")) {
      out.push({ title: "Assets by Type", metric: "Assets", rows: list(data.countsByType), prettify: true });
      out.push({ title: "Storage by Type", metric: "Storage", rows: list(data.storageByType), prettify: true });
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
  const chartCount = (series.length > 0 ? 1 : 0) + breakdowns.length;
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
          {failed && (
            <div className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-red-300 bg-red-500/10 px-3 py-2" role="alert">
              <p className="text-xs font-semibold text-red-600">{t("Couldn't load analytics")}</p>
              <button type="button" onClick={() => setReloadCount((n) => n + 1)} className="rounded-lg bg-[var(--primary)] px-3 py-1.5 text-xs font-semibold text-white">
                {t("Retry")}
              </button>
            </div>
          )}
          <div className="mb-4 flex flex-wrap gap-3">
            {kpis.map(([k, v]) => (
              <div key={k} className="rounded-xl border border-(--border) px-3 py-2">
                <p className="text-[10px] font-medium text-(--text-muted)">{t(k)}</p>
                <p className="text-sm font-bold text-(--text)">
                  {/growth/i.test(k) ? (
                    <span className={Number(v) >= 0 ? "text-emerald-600" : "text-red-600"}>{Number(v) >= 0 ? "▲" : "▼"} {Math.abs(Number(v))}%</span>
                  ) : /revenue|discount|spend|sales/i.test(k) ? formatMoney(Number(v), 2) : Number(v).toLocaleString()}
                </p>
              </div>
            ))}
            {kpis.length === 0 && !failed && <p className="text-sm text-(--text-muted)">{t("No analytics data yet.")}</p>}
          </div>
          {data === null ? (
            // Loading / failed fetch: keep the chart frame mounted with
            // an empty series, exactly like the previous charts did, so
            // the section never collapses to nothing while data loads.
            <div className={`grid gap-4 ${stacked ? "grid-cols-1" : "md:grid-cols-2"}`}>
              <div className={stacked ? undefined : "md:col-span-2"}>
                <SeriesChart series={[]} color={color} money={seriesMoney} />
              </div>
            </div>
          ) : chartCount > 0 ? (
            <div className={`grid gap-4 ${stacked ? "grid-cols-1" : "md:grid-cols-2"}`}>
              {series.length > 0 && (
                <div className={!stacked && chartCount === 1 ? "md:col-span-2" : undefined}>
                  <SeriesChart series={series} color={color} money={seriesMoney} />
                </div>
              )}
              {(endpoint.includes("/brands") || endpoint.includes("/categories")) && data?.growth?.labels?.length > 0 && (
                <div className={!stacked ? "md:col-span-2" : undefined}>
                  <GrowthChart growth={data.growth} title={endpoint.includes("/brands") ? "Brand Growth Over Time" : "Category Growth Over Time"} />
                </div>
              )}
              {(endpoint.includes("/brands") || endpoint.includes("/categories")) && Array.isArray(data?.comparison) && data.comparison.length > 0 && (
                <div className={!stacked ? "md:col-span-2" : undefined}>
                  <ComparisonList rows={data.comparison} title={endpoint.includes("/brands") ? "Brand Comparison" : "Category Comparison"} />
                </div>
              )}
              {breakdowns.map((d, i) => (
                <div key={i} className={!stacked && chartCount === 1 ? "md:col-span-2" : undefined}>
                  <BreakdownChart {...d} />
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
