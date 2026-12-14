"use client";

// System Errors: every backend 5xx, unhandled process error and
// browser crash report from the admin/storefront, grouped by
// fingerprint with counts. Super Admin only (backend enforces it) —
// before this page, production errors were invisible.

import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, Loader2, RotateCcw, Trash2 } from "lucide-react";
import PermissionNotice from "@/components/ui/PermissionNotice";
import { apiClient } from "@/services/api";
import { useAdminAuth } from "@/services/authContext";
import { useLanguage } from "@/services/i18n";
import { toast } from "@/components/ui/Toast";
import { Pagination } from "@/components/models/Pagination";

interface ErrorEntry {
  _id: string;
  source: "backend" | "admin" | "storefront";
  message: string;
  stack?: string;
  route?: string;
  method?: string;
  status?: number;
  userEmail?: string;
  count: number;
  resolved: boolean;
  firstSeen: string;
  lastSeen: string;
}

export default function SystemErrorsPanel({ embedded = false }: { embedded?: boolean }) {
  const { isAuthenticated, hasPermission } = useAdminAuth();
  const { t } = useLanguage();
  const canView =
    typeof hasPermission !== "function" || hasPermission("Settings", "view");
  const [errors, setErrors] = useState<ErrorEntry[]>([]);
  const [unresolved, setUnresolved] = useState(0);
  const [loading, setLoading] = useState(true);
  const [forbidden, setForbidden] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [filter, setFilter] = useState<"unresolved" | "resolved" | "all">("unresolved");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params: Record<string, unknown> =
        filter === "all" ? {} : { resolved: filter === "resolved" };
      params.page = page;
      params.pageSize = pageSize;
      const { data } = await apiClient.get("/errors", { params });
      if ((data.errors || []).length === 0 && (data.total || 0) > 0 && page > 1) {
        setPage(page - 1);
        return;
      }
      setErrors(data.errors || []);
      setTotal(data.total || 0);
      setUnresolved(data.unresolved || 0);
      setForbidden(false);
      setLoadFailed(false);
    } catch (error: unknown) {
      const status = (error as { response?: { status?: number } })?.response?.status;
      if (status === 401 || status === 403) setForbidden(true);
      else setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, [filter, page, pageSize]);

  useEffect(() => {
    if (isAuthenticated && canView) void load();
  }, [load, isAuthenticated, canView]);

  const toggleResolved = async (entry: ErrorEntry) => {
    try {
      await apiClient.put(`/errors/${entry._id}/resolve`, {
        resolved: !entry.resolved,
      });
      void load();
    } catch {
      toast.info(t("Could not update — try again."));
    }
  };

  const clearResolved = async () => {
    try {
      const { data } = await apiClient.delete("/errors/resolved");
      toast.success(
        t("{count} resolved errors cleared.").replace("{count}", String(data.deleted ?? 0)),
      );
      void load();
    } catch {
      toast.info(t("Could not update — try again."));
    }
  };


  if (isAuthenticated && (!canView || forbidden)) {
    return (
      <PermissionNotice section="Settings" />
    );
  }

  const sourceLabel = (source: ErrorEntry["source"]) =>
    source === "backend" ? t("Backend") : source === "admin" ? t("Admin panel") : t("Storefront");

  return (
    <div className={embedded ? "" : "flex-1 min-w-0 p-3 bg-[var(--background)] text-[var(--text)] flex flex-col gap-3"}>

      <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4 flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-sm font-bold">
            <AlertTriangle size={15} className={unresolved ? "text-red-500" : "text-[var(--text-muted)]"} />
            {unresolved} {t("unresolved")}
          </span>
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            {(["unresolved", "resolved", "all"] as const).map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => { setFilter(value); setPage(1); }}
                className={`rounded-lg border px-2.5 py-1.5 text-xs ${
                  filter === value
                    ? "border-[var(--primary)] bg-[var(--primary)] font-semibold text-white"
                    : "border-[var(--border)] text-[var(--text-soft)]"
                }`}
              >
                {value === "unresolved" ? t("Unresolved") : value === "resolved" ? t("Resolved") : t("All")}
              </button>
            ))}
            <button
              type="button"
              onClick={() => void load()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text-soft)]"
            >
              <RotateCcw size={13} /> {t("Refresh")}
            </button>
            <button
              type="button"
              onClick={() => void clearResolved()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text-soft)]"
            >
              <Trash2 size={13} /> {t("Clear resolved")}
            </button>
          </div>
        </div>

        {loading ? (
          <p className="flex items-center justify-center gap-2 py-10 text-xs text-[var(--text-muted)]">
            <Loader2 size={15} className="animate-spin" /> {t("Loading…")}
          </p>
        ) : loadFailed ? (
          <p className="flex items-center justify-center gap-2 py-10 text-sm font-medium text-red-500">
            <AlertTriangle size={17} />
            {t("Could not load errors — the store may not be healthy.")}
            <button type="button" onClick={() => void load()} className="underline font-semibold">{t("Retry")}</button>
          </p>
        ) : errors.length === 0 ? (
          <p className="flex items-center justify-center gap-2 py-10 text-sm font-medium text-emerald-600">
            <CheckCircle2 size={17} />
            {filter === "unresolved" ? t("No unresolved errors. The store is healthy.") : t("Nothing here.")}
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {errors.map((entry) => (
              <li key={entry._id} className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                  <span className="rounded-full bg-red-500/10 px-2 py-0.5 text-[10px] font-bold text-red-500">
                    {sourceLabel(entry.source)}
                  </span>
                  {entry.count > 1 && (
                    <span className="rounded-full bg-[var(--surface)] px-2 py-0.5 text-[10px] font-bold text-[var(--text-soft)]">
                      ×{entry.count}
                    </span>
                  )}
                  <span className="min-w-0 flex-1 truncate font-semibold text-[var(--text)]" title={entry.message}>
                    {entry.message}
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)]">
                    {new Date(entry.lastSeen).toLocaleString()}
                  </span>
                  <button
                    type="button"
                    onClick={() => void toggleResolved(entry)}
                    className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-soft)]"
                  >
                    {entry.resolved ? t("Reopen") : t("Mark resolved")}
                  </button>
                  {entry.stack && (
                    <button
                      type="button"
                      onClick={() => setOpenId(openId === entry._id ? null : entry._id)}
                      aria-label={t("Details")}
                      className="rounded-lg border border-[var(--border)] p-1.5 text-[var(--text-soft)]"
                    >
                      <ChevronDown size={13} className={openId === entry._id ? "rotate-180 transition-transform" : "transition-transform"} />
                    </button>
                  )}
                </div>
                <p className="mt-1 text-[11px] text-[var(--text-muted)]">
                  {[entry.method, entry.route, entry.status ? `HTTP ${entry.status}` : "", entry.userEmail]
                    .filter(Boolean)
                    .join(" · ")}
                  {entry.count > 1
                    ? ` · ${t("first seen")} ${new Date(entry.firstSeen).toLocaleString()}`
                    : ""}
                </p>
                {openId === entry._id && entry.stack && (
                  <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--surface)] p-3 text-[11px] leading-relaxed text-[var(--text-soft)]">
                    {entry.stack}
                  </pre>
                )}
              </li>
            ))}
          </ul>
        )}
        {!loading && total > 0 && (
          <Pagination
            currentPage={page}
            totalPages={Math.max(1, Math.ceil(total / pageSize))}
            itemsPerPage={pageSize}
            totalItems={total}
            onPageChange={setPage}
            onItemsPerPageChange={(n) => { setPageSize(n); setPage(1); }}
          />
        )}
      </div>
    </div>
  );
}
