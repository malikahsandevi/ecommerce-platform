"use client";

// Returns / RMA (Phase 11) — dedicated module page, like Activity:
// the lifecycle (approve / reject / mark received / complete) does
// not fit the generic CRUD table. Restock happens server-side on
// Mark Received; Complete carries the refund step and the panel
// says exactly what happened to the money (internal record, real
// Stripe refund, or a recorded manual refund for partial Stripe
// returns — the backend refuses to complete a partial Stripe
// return without that note).
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Lock, Undo2, X } from "lucide-react";
import TopBar from "@/components/ui/TopBar";
import dynamic from "next/dynamic";
const ModuleAnalytics = dynamic(() => import("@/components/layout/ModuleAnalytics"), { ssr: false });
import PermissionNotice from "@/components/ui/PermissionNotice";
import { PersonAvatar } from "@/components/ui/PersonAvatar";
import FilterBar, { FilterConfigItem } from "@/components/models/FilterBar";
import { Pagination } from "@/components/models/Pagination";
import { apiClient, extractApiError } from "@/services/api";
import { useScrollLock } from "@/hooks/useScrollLock";
import { useAdminAuth } from "@/services/authContext";
import { useLanguage } from "@/services/i18n";
import { useStoreTimeZone } from "@/services/storeTime";
import { formatMoney, useStoreCurrency } from "@/services/currency";
import { toast } from "@/components/ui/Toast";
import {
  DetailInfoCell,
  DetailSectionCard,
  DetailSectionTitle,
} from "@/components/models/DetailSection";

interface ReturnItem {
  name: string;
  variant?: string;
  sku?: string;
  price: number;
  quantity: number;
}
interface ReturnRow {
  _id: string;
  id: string;
  code?: string;
  orderNumber: string;
  order?: string;
  status: string;
  reason: string;
  note?: string;
  adminNote?: string;
  items: ReturnItem[];
  refundAmount: number;
  refundMethod?: string;
  refundNote?: string;
  restockedAt?: string;
  completedAt?: string;
  createdAt?: string;
  customer?: { id?: string; name: string; email?: string; avatar?: string } | null;
  customerName?: string;
}

const PAGE_SIZE = 10;
const STATUSES = ["requested", "approved", "received", "completed", "rejected", "cancelled"];
const titleCase = (v: string) => (v || "").replace(/^\w/, (c) => c.toUpperCase());

export default function ReturnsPage() {
  const { isAuthenticated, user, hasPermission } = useAdminAuth();
  const { t } = useLanguage();
  const storeTz = useStoreTimeZone();
  useStoreCurrency();
  const canView = typeof hasPermission !== "function" || hasPermission("Returns", "view");
  const canEdit = typeof hasPermission !== "function" || hasPermission("Returns", "edit");
  const [forbidden, setForbidden] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [rows, setRows] = useState<ReturnRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [filtered, setFiltered] = useState<ReturnRow[]>([]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [refundNote, setRefundNote] = useState("");
  const [busy, setBusy] = useState(false);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    try {
      const { data } = await apiClient.get("/returns");
      const list: ReturnRow[] = (data?.returns || []).map((r: ReturnRow) => ({
        ...r,
        id: r._id,
        customerName: r.customer?.name || "",
      }));
      setRows(list);
    } catch (error) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      if ((error as any)?.response?.status === 403) setForbidden(true);
      else {
        // A failed load is not an empty list — the panel shows the
        // failure with a Retry instead of "No returns found".
        setLoadFailed(true);
        toast.error(t("Couldn't load returns"));
      }
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (isAuthenticated && canView) void fetchData();
    else if (isAuthenticated) setLoading(false);
  }, [isAuthenticated, canView, fetchData]);

  const filtersData: FilterConfigItem[] = useMemo(
    () => [
      {
        id: "status",
        placeholder: t("All Statuses"),
        options: [
          { label: t("All Statuses"), value: "all" },
          ...STATUSES.map((s) => ({ label: t(titleCase(s)), value: s })),
        ],
        matchValue: (item: ReturnRow) => item.status,
      },
    ],
    [t],
  );

  const onDataChange = useCallback((next: ReturnRow[]) => {
    setFiltered(next);
    setPage(1);
  }, []);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const pageRows = filtered.slice((page - 1) * pageSize, page * pageSize);
  const selected = rows.find((r) => r._id === selectedId) || null;

  // The return detail is a popup now (Ahsan's order — the same house
  // modal pattern as the generic DetailPanel): Escape closes it, and a
  // backdrop press closes it only when the press both started and
  // ended on the backdrop itself. Closing clears the draft notes,
  // exactly like the old toggle-off did.
  const backdropPressRef = useRef(false);
  const closeDetail = useCallback(() => {
    setSelectedId(null);
    setNote("");
    setRefundNote("");
  }, []);
  useEffect(() => {
    if (!selectedId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeDetail();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedId, closeDetail]);

  // Scroll lock (shared popup rule) while the detail popup is open.
  useScrollLock(Boolean(selectedId));

  const formatWhen = (iso?: string): string => {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "—";
    return d.toLocaleString(undefined, {
      ...(storeTz ? { timeZone: storeTz } : {}),
      month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
    });
  };

  const runTransition = async (action: string, extra: Record<string, unknown> = {}) => {
    if (!selected || busy) return;
    setBusy(true);
    try {
      const { data } = await apiClient.put(`/returns/${selected._id}/transition`, {
        action,
        note,
        refundNote,
        ...extra,
      });
      setRows((prev) => prev.map((r) => (r._id === selected._id ? { ...data, id: data._id, customerName: data.customer?.name || "" } : r)));
      setNote("");
      setRefundNote("");
      toast.success(
        action === "approve" ? t("Return approved.")
          : action === "reject" ? t("Return rejected.")
          : action === "received" ? t("Return marked received — items restocked.")
          : t("Return completed."),
      );
    } catch (error) {
      toast.error(extractApiError(error) || t("Couldn't update this return"));
    } finally {
      setBusy(false);
    }
  };

  const topBarUser = {
    name: user?.name || "Admin",
    role: user?.role || "Admin",
    email: user?.email,
    avatar: user?.avatar || "",
  };

  if (isAuthenticated && (!canView || forbidden)) {
    return (
      <div className="flex-1 min-w-0 p-3 bg-[var(--background)] text-[var(--text)] flex flex-col gap-3">
        <TopBar title={t("Returns")} subtitle={t("Customer return requests and refunds")} user={topBarUser} />
        <PermissionNotice section="Returns" />
      </div>
    );
  }

  return (
    <div className="flex-1 min-w-0 p-3 bg-[var(--background)] text-[var(--text)] flex flex-col gap-3">
      <TopBar title={t("Returns")} subtitle={t("Customer return requests and refunds")} user={topBarUser} globalSearch />
      <ModuleAnalytics endpoint="/returns/analytics" />

      <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4 flex flex-col gap-4">
        <h2 className="text-sm font-bold">{t("Return Requests")}</h2>

        <FilterBar<ReturnRow>
          sourceData={rows}
          searchableFieldsKeys={["orderNumber", "customerName", "reason", "status"]}
          searchPlaceholder={t("Search returns...")}
          filtersData={filtersData}
          dateField="createdAt"
          onDataChange={onDataChange}
        />

        {loading ? (
          <div className="py-16 text-center text-xs text-[var(--text-muted)]">{t("Loading...")}</div>
        ) : loadFailed ? (
          <div className="flex flex-col items-center justify-center gap-2 py-16 text-center" role="alert">
            <p className="text-xs font-semibold">{t("Couldn't load returns")}</p>
            <button type="button" onClick={() => void fetchData()} className="rounded-xl bg-[var(--primary)] px-4 py-2 text-xs font-semibold text-white">
              {t("Retry")}
            </button>
          </div>
        ) : pageRows.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-1.5 py-16 text-center">
            <span className="w-11 h-11 rounded-2xl bg-[var(--primary-soft)] text-[var(--primary)] flex items-center justify-center">
              <Undo2 className="w-5 h-5" />
            </span>
            <p className="text-xs font-semibold">{t("No returns found")}</p>
            <p className="text-[11px] text-[var(--text-muted)]">{t("Try a different search or filter.")}</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs min-w-[820px]">
              <thead>
                <tr className="border-b border-[var(--border)] text-[var(--text-muted)]">
                  <th className="py-2 pr-3 font-semibold">{t("Return")}</th>
                  <th className="py-2 pr-3 font-semibold">{t("Order")}</th>
                  <th className="py-2 pr-3 font-semibold">{t("Customer")}</th>
                  <th className="py-2 pr-3 font-semibold">{t("Items")}</th>
                  <th className="py-2 pr-3 font-semibold">{t("Reason")}</th>
                  <th className="py-2 pr-3 font-semibold">{t("Refund")}</th>
                  <th className="py-2 pr-3 font-semibold">{t("Status")}</th>
                  <th className="py-2 font-semibold">{t("Requested")}</th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((row) => (
                  <tr
                    key={row._id}
                    onClick={() => { setSelectedId(row._id); setNote(""); setRefundNote(""); }}
                    className={`border-b border-[var(--border)]/60 last:border-0 align-top cursor-pointer hover:bg-[var(--background)] ${row._id === selectedId ? "bg-[var(--background)]" : ""}`}
                  >
                    <td className="py-3 pr-3 font-semibold">{row.code || "—"}</td>
                    <td className="py-3 pr-3">{row.orderNumber}</td>
                    <td className="py-3 pr-3">
                      {row.customer ? (
                        <span className="flex items-center gap-2 min-w-0">
                          <PersonAvatar src={row.customer.avatar} name={row.customer.name} sizeClass="w-8 h-8" />
                          <span className="font-semibold truncate">{row.customer.name}</span>
                        </span>
                      ) : "—"}
                    </td>
                    <td className="py-3 pr-3">{row.items.reduce((s, i) => s + i.quantity, 0)}</td>
                    <td className="py-3 pr-3">{t(row.reason)}</td>
                    <td className="py-3 pr-3">{formatMoney(row.refundAmount)}</td>
                    <td className="py-3 pr-3">
                      <span className="inline-flex rounded-full bg-[var(--primary-soft)] text-[var(--primary)] px-2.5 py-1 font-semibold">{t(titleCase(row.status))}</span>
                    </td>
                    <td className="py-3 whitespace-nowrap">{formatWhen(row.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {!loading && filtered.length > 0 && (
          <Pagination
            currentPage={Math.min(page, totalPages)}
            totalPages={totalPages}
            itemsPerPage={pageSize}
            totalItems={filtered.length}
            onPageChange={setPage}
            onItemsPerPageChange={(n) => { setPageSize(n); setPage(1); }}
          />
        )}
      </div>

      {selected && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/50 backdrop-blur-xs animate-in fade-in duration-200"
          role="dialog"
          aria-modal="true"
          aria-label={`${t("Return")} ${selected.code || ""}`}
          onMouseDown={(event) => {
            backdropPressRef.current = event.target === event.currentTarget;
          }}
          onClick={(event) => {
            if (backdropPressRef.current && event.target === event.currentTarget) {
              closeDetail();
            }
            backdropPressRef.current = false;
          }}
        >
        <div className="bg-[var(--surface)] rounded-2xl shadow-2xl border border-[var(--border)] flex flex-col w-full max-w-4xl max-h-[92vh] overflow-hidden" onClick={(event) => event.stopPropagation()}>
          {/* Identity header band (the User Details language) */}
          <div className="shrink-0 border-b border-[var(--border)] bg-[var(--background)] px-5 py-4">
            <div className="flex items-start gap-3.5">
              {selected.customer ? (
                <PersonAvatar
                  src={selected.customer.avatar}
                  name={selected.customer.name || selected.customer.email || "?"}
                  sizeClass="w-12 h-12"
                />
              ) : (
                <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--primary-soft)] text-[var(--primary-dark)]">
                  <Undo2 className="h-5 w-5" />
                </span>
              )}
              <div className="min-w-0 flex-1">
                <span className="block text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                  {t("Returns")}
                </span>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <h3 className="truncate text-base font-bold text-[var(--text)]" title={`${t("Return")} ${selected.code || ""}`}>
                    {t("Return")} {selected.code || ""}
                  </h3>
                  <span className="inline-flex rounded-full bg-[var(--primary-soft)] text-[var(--primary)] px-2.5 py-1 text-xs font-semibold">{t(titleCase(selected.status))}</span>
                </div>
                <p className="mt-0.5 truncate text-xs text-[var(--text-muted)]" title={selected.orderNumber}>
                  {t("Order")} {selected.orderNumber}
                </p>
                {selected.code && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center rounded-full border border-[var(--border)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-muted)]">
                      {t("ID: #{id}").replace("{id}", selected.code)}
                    </span>
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={closeDetail}
                aria-label={t("Close")}
                className="close-x shrink-0 text-[var(--text-muted)] cursor-pointer p-1 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="flex-1 space-y-6 overflow-y-auto px-5 py-4 [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-[var(--primary)] [&::-webkit-scrollbar-track]:bg-[var(--surface)]">
          <section>
            <DetailSectionTitle>{t("Items returned")}</DetailSectionTitle>
            <DetailSectionCard className="p-4">
              <ul className="flex flex-col divide-y divide-[var(--border)]">
                {selected.items.map((item, i) => (
                  <li key={i} className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0 text-xs">
                    <span className="min-w-0 truncate text-[var(--text)]" title={`${item.name}${item.variant ? ` — ${item.variant}` : ""} × ${item.quantity}`}>{item.name}{item.variant ? ` — ${item.variant}` : ""} × {item.quantity}</span>
                    <span className="shrink-0 font-semibold text-[var(--text)]">{formatMoney(item.price * item.quantity)}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-2.5 flex items-center justify-between border-t border-[var(--border)] pt-2.5 text-xs">
                <span className="text-[var(--text-muted)]">{t("Refund amount")}</span>
                <span className="text-sm font-bold text-[var(--text)]">{formatMoney(selected.refundAmount)}</span>
              </p>
            </DetailSectionCard>
          </section>

          <section>
            <DetailSectionTitle>{t("Details")}</DetailSectionTitle>
            <div className="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
              <DetailInfoCell label={t("Reason")} value={t(selected.reason)} />
              {selected.customer?.email && (
                <DetailInfoCell
                  label={t("Customer")}
                  value={`${selected.customer.name} (${selected.customer.email})`}
                  span
                />
              )}
              {selected.note && (
                <DetailInfoCell label={t("Customer note")} span>
                  <span className="mt-0.5 block whitespace-pre-wrap text-[13px] font-semibold text-[var(--text)]">
                    {selected.note}
                  </span>
                </DetailInfoCell>
              )}
              {selected.adminNote && (
                <DetailInfoCell label={t("Staff note")} span>
                  <span className="mt-0.5 block whitespace-pre-wrap text-[13px] font-semibold text-[var(--text)]">
                    {selected.adminNote}
                  </span>
                </DetailInfoCell>
              )}
              {selected.restockedAt && (
                <DetailInfoCell label={t("Restocked")} value={formatWhen(selected.restockedAt)} />
              )}
              {selected.status === "completed" && (
                <DetailInfoCell label={t("Refund")} span>
                  <span className="mt-0.5 block whitespace-pre-wrap text-[13px] font-semibold text-[var(--text)]">
                    {selected.refundMethod === "stripe" ? t("Refunded through Stripe.")
                      : selected.refundMethod === "stripe-manual" ? t("Refunded manually in Stripe (recorded note).")
                      : selected.refundMethod === "internal" ? t("Refund recorded internally.")
                      : t("No refund was due — the order was not paid.")}
                    {selected.refundNote ? ` ${selected.refundNote}` : ""}
                  </span>
                </DetailInfoCell>
              )}
            </div>
          </section>

          {["requested", "approved", "received"].includes(selected.status) && (
            <section>
            <DetailSectionCard className="flex flex-col gap-3 p-4">
              {!canEdit && (
                <p className="inline-flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
                  <Lock className="w-3.5 h-3.5" /> {t("You don't have permission to process returns.")}
                </p>
              )}
              <div className="grid gap-3 md:grid-cols-2">
                <textarea
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  disabled={!canEdit}
                  placeholder={t("Staff note (optional)")}
                  rows={2}
                  className="w-full rounded-xl border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs disabled:opacity-50"
                />
                {selected.status === "received" && (
                  <textarea
                    value={refundNote}
                    onChange={(e) => setRefundNote(e.target.value)}
                    disabled={!canEdit}
                    placeholder={t("Manual refund note (required for a partial Stripe return)")}
                    rows={2}
                    className="w-full rounded-xl border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs disabled:opacity-50"
                  />
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {selected.status === "requested" && (
                  <>
                    <button type="button" disabled={!canEdit || busy} onClick={() => void runTransition("approve")} className="rounded-xl px-4 py-2 text-xs font-semibold bg-[var(--primary)] text-white disabled:opacity-40" title={!canEdit ? t("You don't have permission to process returns.") : undefined}>{!canEdit && <Lock className="mr-1.5 inline h-3.5 w-3.5" />}{t("Approve")}</button>
                    <button type="button" disabled={!canEdit || busy} onClick={() => void runTransition("reject")} className="rounded-xl px-4 py-2 text-xs font-semibold border border-[var(--border)] disabled:opacity-40" title={!canEdit ? t("You don't have permission to process returns.") : undefined}>{!canEdit && <Lock className="mr-1.5 inline h-3.5 w-3.5" />}{t("Reject")}</button>
                  </>
                )}
                {selected.status === "approved" && (
                  <>
                    <button type="button" disabled={!canEdit || busy} onClick={() => void runTransition("received")} className="rounded-xl px-4 py-2 text-xs font-semibold bg-[var(--primary)] text-white disabled:opacity-40" title={!canEdit ? t("You don't have permission to process returns.") : undefined}>{!canEdit && <Lock className="mr-1.5 inline h-3.5 w-3.5" />}{t("Mark Received")}</button>
                    <button type="button" disabled={!canEdit || busy} onClick={() => void runTransition("reject")} className="rounded-xl px-4 py-2 text-xs font-semibold border border-[var(--border)] disabled:opacity-40" title={!canEdit ? t("You don't have permission to process returns.") : undefined}>{!canEdit && <Lock className="mr-1.5 inline h-3.5 w-3.5" />}{t("Reject")}</button>
                  </>
                )}
                {selected.status === "received" && (
                  <>
                    <button type="button" disabled={!canEdit || busy} onClick={() => void runTransition("complete")} className="rounded-xl px-4 py-2 text-xs font-semibold bg-[var(--primary)] text-white disabled:opacity-40" title={!canEdit ? t("You don't have permission to process returns.") : undefined}>{!canEdit && <Lock className="mr-1.5 inline h-3.5 w-3.5" />}{t("Complete Return")}</button>
                    <button type="button" disabled={!canEdit || busy} onClick={() => void runTransition("complete", { refundViaStripe: true })} className="rounded-xl px-4 py-2 text-xs font-semibold border border-[var(--border)] disabled:opacity-40" title={!canEdit ? t("You don't have permission to process returns.") : undefined}>{!canEdit && <Lock className="mr-1.5 inline h-3.5 w-3.5" />}{t("Complete + Refund via Stripe")}</button>
                  </>
                )}
              </div>
              {selected.status === "received" && (
                <p className="text-[11px] text-[var(--text-muted)]">{t("Stripe refunds are full-order only: use Refund via Stripe only when the whole order is being returned; for a partial return, refund in Stripe yourself and record it in the manual refund note.")}</p>
              )}
            </DetailSectionCard>
            </section>
          )}
          </div>
        </div>
        </div>
      )}
    </div>
  );
}
