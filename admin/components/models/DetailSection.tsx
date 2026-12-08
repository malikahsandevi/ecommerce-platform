// components/models/DetailSection.tsx
//
// Shared building blocks for the record detail popups, in the User
// Details popup's design language: a small section title, the
// label-over-value info cell with its hairline, and the rounded
// section card. The User Details popup (UserDetailPanel) is the
// reference design and carries its own copies — it stays untouched;
// every OTHER detail popup (the generic DetailPanel, its caller
// sections, the customer profile popup, the returns popup) builds
// from these so the whole family reads as one system.
import React from "react";

/** Small section heading in the detail-popup voice. */
export function DetailSectionTitle({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <h4 className="mb-2 text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
      {children}
    </h4>
  );
}

/** One label-over-value cell of an info grid: even rhythm, a
 *  hairline under every cell, long values truncate with the full
 *  text on hover instead of breaking the layout. Pass `value` for
 *  the plain text case, or children for a rich value (e.g. a value
 *  with its copy button). `span` stretches the cell across both
 *  grid columns — for values too long to sit beside another cell. */
export function DetailInfoCell({
  label,
  value,
  span,
  children,
}: {
  label: string;
  value?: string;
  span?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <div
      className={`border-b border-[var(--border)] pb-2.5 pt-1 ${
        span ? "sm:col-span-2" : ""
      }`}
    >
      <span className="block text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
        {label}
      </span>
      {children ?? (
        <span
          className="mt-0.5 block truncate text-[13px] font-semibold text-[var(--text)]"
          title={value}
        >
          {value}
        </span>
      )}
    </div>
  );
}

/** The rounded section card the detail popups group content in.
 *  Padding is the caller's (p-4 by default in most sections). */
export function DetailSectionCard({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`rounded-xl border border-[var(--border)] bg-[var(--background)] ${className}`}
    >
      {children}
    </div>
  );
}

/** Designed loading placeholder in the shapes the loaded content
 *  takes (pulse rows), so a section never shows a bare "Loading…"
 *  line while its data is on the way. */
export function DetailSkeletonRows({ rows = 3 }: { rows?: number }) {
  return (
    <div aria-hidden="true" className="space-y-2.5">
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} className="flex items-center gap-3">
          <div className="h-9 w-9 shrink-0 animate-pulse rounded-lg bg-[var(--border)]" />
          <div className="h-3 min-w-0 flex-1 animate-pulse rounded bg-[var(--border)]" />
          <div className="h-2.5 w-12 shrink-0 animate-pulse rounded bg-[var(--border)]" />
        </div>
      ))}
    </div>
  );
}
