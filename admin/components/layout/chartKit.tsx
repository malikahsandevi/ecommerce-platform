// Shared chart styling for the admin, in ONE place: the design
// language is the dashboard's Revenue Analytics chart (Ahsan's picked
// reference — "pury admin me graph dashboard waly lagwo"). Every
// per-module chart (ModuleAnalytics) renders through these helpers so
// the whole admin shares the dashboard's grid, axes, tooltip, legend
// and gradient-area language, all driven by the active palette colour.
//
// The dashboard chart itself (RevenueAnalytics) is the reference and
// is intentionally NOT refactored onto this file — it stays the
// untouched original the rest of the admin now mirrors.
import React from "react";
import { shade, tint } from "@/services/appearance";

/** CartesianGrid props, dashboard values verbatim. */
export const CHART_GRID = {
  strokeDasharray: "4 4",
  stroke: "rgba(148,163,184,0.22)",
  vertical: false,
} as const;

/** Axis tick text style, dashboard values verbatim. */
export const CHART_TICK = { fontSize: 11, fill: "#9ca3af" } as const;

/** The visible value axis carries a border line (dashboard order). */
export const CHART_AXIS_LINE = { stroke: "rgba(148,163,184,0.55)", strokeWidth: 1 } as const;

/** Chart margins, dashboard values verbatim: the left margin + axis
 *  width + tick margin are sized together so value labels always sit
 *  fully inside the chart box. */
export const CHART_MARGIN = { top: 10, right: 6, left: 8, bottom: 4 } as const;

/** Gradient stops for a dashboard area fill: strongest at the line,
 *  fading to transparent at the baseline. The primary series uses
 *  0.28; the secondary (dashed) series is softer at 0.12. */
export const areaGradient = (id: string, color: string, peakOpacity: number) => (
  <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
    <stop offset="0%" stopColor={color} stopOpacity={peakOpacity} />
    <stop offset="100%" stopColor={color} stopOpacity={0} />
  </linearGradient>
);

/**
 * X-axis tick selection, the dashboard's auto ladder verbatim: the
 * label step grows with the length of the displayed range
 *   ≤ 14 days → every 1    46–120 days → every 7 (weekly)
 *   15–45 days → every 3   121–200 days → every 14
 *   > 200 days → every 30
 * Ticks anchor on the LAST label and step backwards, so every gap
 * equals the step exactly. Returns undefined when every label shows
 * (step 1). The series is a zero-filled daily series (one entry per
 * store day), so stepping N entries steps exactly N days.
 */
export function buildAxisTicks(labels: string[]): string[] | undefined {
  const n = labels.length;
  const step = n <= 14 ? 1 : n <= 45 ? 3 : n <= 120 ? 7 : n <= 200 ? 14 : 30;
  if (step <= 1) return undefined;
  const ticks: string[] = [];
  for (let i = n - 1; i >= 0; i -= step) ticks.unshift(labels[i]);
  return ticks;
}

/** The dashboard tooltip card shell: rounded, bordered, shadowed,
 *  with the label as a small muted line on top. Series lines are the
 *  children (bold value line first, muted count line second — the
 *  dashboard's own arrangement). */
export const ChartTooltipShell: React.FC<{ label?: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="rounded-xl border border-(--border) bg-(--background) px-3 py-2 shadow-lg">
    {label ? <p className="text-[10px] font-medium text-(--text-muted)">{label}</p> : null}
    {children}
  </div>
);

/** Hover cursor for area charts, dashboard value verbatim. */
export const chartCursor = (color: string) => ({
  stroke: `color-mix(in srgb, ${color} 25%, transparent)`,
});

/**
 * Categorical colour ramp from the palette colour — the same device
 * as the dashboard's Orders-by-Status card (light tint → the colour
 * itself → darker shade), so a breakdown reads as one palette family
 * instead of the old fixed rainbow. Position 0 is the lightest tint,
 * the middle is the palette colour, the end the darkest shade.
 */
export function rampColor(base: string, index: number, count: number): string {
  if (count <= 1) return base;
  const p = index / (count - 1);
  if (p <= 0.5) return tint(base, (0.5 - p) * 1.1);
  return shade(base, (p - 0.5) * 0.65);
}
