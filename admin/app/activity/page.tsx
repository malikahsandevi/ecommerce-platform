"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Activity as ActivityIcon, RotateCcw } from "lucide-react";
import TopBar from "@/components/ui/TopBar";
import dynamic from "next/dynamic";
const ModuleAnalytics = dynamic(() => import("@/components/layout/ModuleAnalytics"), { ssr: false });
import PermissionNotice from "@/components/ui/PermissionNotice";
import { PersonAvatar } from "@/components/ui/PersonAvatar";
import FilterBar, { FilterConfigItem, FilterCriteria } from "@/components/models/FilterBar";
import { Pagination } from "@/components/models/Pagination";
import { apiClient } from "@/services/api";
import { useAdminAuth } from "@/services/authContext";
import { useLanguage } from "@/services/i18n";
import { useStoreTimeZone } from "@/services/storeTime";
import { toast } from "@/components/ui/Toast";

interface ActivityPerson {
  id?: string;
  name: string;
  avatar?: string | null;
}

interface ActivityEntry {
  id: string;
  type: string;
  description: string;
  createdAt?: string;
  module: string;
  resource: string;
  reference?: string | null;
  actor?: ActivityPerson | null;
  person?: ActivityPerson | null;
  // Flattened copies FilterBar's search runs over.
  actorName?: string;
  personName?: string;
}

const PAGE_SIZE = 20;

const titleCase = (value: string): string =>
  (value || "")
    .replace(/_/g, " ")
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());

export default function ActivityPage() {
  const { isAuthenticated, user, hasPermission } = useAdminAuth();
  const { t } = useLanguage();
  const storeTz = useStoreTimeZone();
  const canView =
    typeof hasPermission !== "function" || hasPermission("Activity", "view");
  const [forbidden, setForbidden] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [entries, setEntries] = useState<ActivityEntry[]>([]);
  const [actors, setActors] = useState<ActivityPerson[]>([]);
  const [modules, setModules] = useState<string[]>([]);
  const [types, setTypes] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [total, setTotal] = useState(0);
  const [criteria, setCriteria] = useState<FilterCriteria | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const [clearSignal, setClearSignal] = useState(0);
  const [clearActive, setClearActive] = useState(false);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    try {
      const params: Record<string, unknown> = { page, pageSize };
      if (criteria?.search) params.search = criteria.search;
      const f = criteria?.filters || {};
      if (f.module && f.module !== "all") params.module = f.module;
      if (f.type && f.type !== "all") params.type = f.type;
      if (f.actor && f.actor !== "all") params.actor = f.actor;
      if (criteria?.dateRange?.from) params.from = criteria.dateRange.from;
      if (criteria?.dateRange?.to) params.to = criteria.dateRange.to;
      const { data } = await apiClient.get("/activity", { params });
      const rows: ActivityEntry[] = (data?.entries || []).map(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (e: any) => ({
          ...e,
          actorName: e.actor?.name || "",
          personName: e.person?.name || "",
        }),
      );
      if (rows.length === 0 && (data?.total || 0) > 0 && page > 1) {
        setPage(page - 1);
        return;
      }
      setEntries(rows);
      setTotal(data?.total || 0);
      setActors(data?.actors || []);
      setModules(data?.modules || []);
      setTypes(data?.types || []);
    } catch (error) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      if ((error as any)?.response?.status === 403) setForbidden(true);
      else {
        setLoadFailed(true);
        toast.error(t("Couldn't load activity history"));
      }
    } finally {
      setLoading(false);
    }
  }, [t, page, pageSize, criteria]);

  useEffect(() => {
    if (isAuthenticated && canView) {
      const timer = setTimeout(() => void fetchData(), criteria?.search ? 300 : 0);
      return () => clearTimeout(timer);
    }
    if (isAuthenticated && !canView) setLoading(false);
  }, [isAuthenticated, canView, fetchData]);

  const filtersData: FilterConfigItem[] = useMemo(
    () => [
      {
        id: "module",
        placeholder: t("All Modules"),
        options: [
          { label: t("All Modules"), value: "all" },
          ...modules.map((m) => ({ label: t(m), value: m })),
        ],
        matchValue: (item: ActivityEntry) => item.module,
      },
      {
        id: "type",
        placeholder: t("All Actions"),
        options: [
          { label: t("All Actions"), value: "all" },
          ...types.map((ty) => ({ label: t(titleCase(ty)), value: ty })),
        ],
        matchValue: (item: ActivityEntry) => item.type,
      },
      {
        id: "actor",
        placeholder: t("All Staff"),
        options: [
          { label: t("All Staff"), value: "all" },
          ...actors
            .filter((a) => a.id)
            .map((a) => ({ label: a.name, value: String(a.id) })),
        ],
        matchValue: (item: ActivityEntry) => item.actor?.id || "",
      },
    ],
    [modules, types, actors, t],
  );

  const onCriteriaChange = useCallback((next: FilterCriteria) => {
    setCriteria((prev) => {
      if (JSON.stringify(prev) === JSON.stringify(next)) return prev;
      setPage(1);
      return next;
    });
  }, []);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const pageRows = entries;

  const formatWhen = (iso?: string): string => {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "—";
    return d.toLocaleString(undefined, {
      ...(storeTz ? { timeZone: storeTz } : {}),
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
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
        <TopBar title={t("Activity")} subtitle={t("Who did what, and when")} user={topBarUser} />
        <PermissionNotice section="Activity" />
      </div>
    );
  }

  return (
    <div className="flex-1 min-w-0 p-3 bg-[var(--background)] text-[var(--text)] flex flex-col gap-3">
      <TopBar title={t("Activity")} subtitle={t("Who did what, and when")} user={topBarUser} globalSearch />
      <ModuleAnalytics endpoint="/activity/analytics" />

      <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4 flex flex-col gap-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <h2 className="text-sm font-bold">{t("Activity History")}</h2>
          <button
            type="button"
            disabled={!clearActive}
            onClick={() => setClearSignal((n) => n + 1)}
            className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold border border-[var(--border)] disabled:opacity-40 hover:bg-[var(--background)] transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            {t("Clear")}
          </button>
        </div>

        <FilterBar<ActivityEntry>
          serverSide
          sourceData={entries}
          searchableFieldsKeys={["description", "module", "type", "actorName", "personName", "reference"]}
          searchPlaceholder={t("Search activity...")}
          filtersData={filtersData}
          dateField="createdAt"
          onDataChange={() => {}}
          onCriteriaChange={onCriteriaChange}
          clearSignal={clearSignal}
          onClearActiveChange={setClearActive}
        />

        {loading ? (
          <div className="py-16 text-center text-xs text-[var(--text-muted)]">{t("Loading...")}</div>
        ) : loadFailed ? (
          <div className="flex flex-col items-center justify-center gap-2 py-16 text-center" role="alert">
            <p className="text-xs font-semibold">{t("Couldn't load activity history")}</p>
            <button type="button" onClick={() => void fetchData()} className="rounded-xl bg-[var(--primary)] px-4 py-2 text-xs font-semibold text-white">
              {t("Retry")}
            </button>
          </div>
        ) : pageRows.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-1.5 py-16 text-center">
            <span className="w-11 h-11 rounded-2xl bg-[var(--primary-soft)] text-[var(--primary)] flex items-center justify-center">
              <ActivityIcon className="w-5 h-5" />
            </span>
            <p className="text-xs font-semibold">{t("No activity found")}</p>
            <p className="text-[11px] text-[var(--text-muted)]">{t("Try a different search or filter.")}</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs min-w-[760px]">
              <thead>
                <tr className="border-b border-[var(--border)] text-[var(--text-muted)]">
                  <th className="py-2 pr-3 font-semibold">{t("Who")}</th>
                  <th className="py-2 pr-3 font-semibold">{t("What")}</th>
                  <th className="py-2 pr-3 font-semibold">{t("Module")}</th>
                  <th className="py-2 pr-3 font-semibold">{t("Action")}</th>
                  <th className="py-2 pr-3 font-semibold">{t("Reference")}</th>
                  <th className="py-2 font-semibold">{t("When")}</th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((entry) => {
                  const who = entry.actor || entry.person;
                  return (
                    <tr key={entry.id} className="border-b border-[var(--border)]/60 last:border-0 align-top">
                      <td className="py-3 pr-3">
                        {who ? (
                          <span className="flex items-center gap-2 min-w-0">
                            <PersonAvatar src={who.avatar} name={who.name} sizeClass="w-8 h-8" />
                            <span className="font-semibold truncate">{who.name}</span>
                          </span>
                        ) : (
                          <span className="text-[var(--text-muted)]">{t("System")}</span>
                        )}
                      </td>
                      <td className="py-3 pr-3 max-w-[340px]">{entry.description}</td>
                      <td className="py-3 pr-3">{t(entry.module)}</td>
                      <td className="py-3 pr-3">{t(titleCase(entry.type))}</td>
                      <td className="py-3 pr-3 text-[var(--text-muted)] break-all">{entry.reference || "—"}</td>
                      <td className="py-3 whitespace-nowrap">{formatWhen(entry.createdAt)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {!loading && total > 0 && (
          <Pagination
            currentPage={Math.min(page, totalPages)}
            totalPages={totalPages}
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
