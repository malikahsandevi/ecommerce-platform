"use client";

import { useEffect, useRef, useState } from "react";
import { Pencil, ShieldCheck, ShieldOff, Trash2, X } from "lucide-react";
import Button from "@/components/ui/Button";
import { StatusPill } from "@/components/models/CreateTable";
import { AvatarViewerTrigger } from "@/components/ui/AvatarViewer";
import { personInitials, personPhotoSrc } from "@/components/ui/PersonAvatar";
import { useScrollLock } from "@/hooks/useScrollLock";
import { useLanguage } from "@/services/i18n";
import type {
  SettingsUser,
  UserActivitySummary,
} from "@/services/settingsService";

export interface UserDetailPanelProps {
  user: SettingsUser;
  displayName: string;
  activity: UserActivitySummary | null;
  activityLoading: boolean;
  activityFailed: boolean;
  /** Edit/Delete enabled (Super Admin, or the account's own owner). */
  canAct: boolean;
  onClose: () => void;
  onEdit: () => void;
  onDelete: () => void;
  formatDate: (value?: string | null) => string;
  formatDateTime: (value?: string | null) => string;
}

/** Small section heading in the panel's voice. */
function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h4 className="mb-2 text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
      {children}
    </h4>
  );
}

/** One label-over-value cell of the Basic Info grid: even rhythm,
 *  a hairline under every cell, long values truncate with the full
 *  text on hover instead of breaking the layout. */
function InfoCell({
  label,
  value,
  span,
}: {
  label: string;
  value: string;
  span?: boolean;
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
      <span
        className="mt-0.5 block truncate text-[13px] font-semibold text-[var(--text)]"
        title={value}
      >
        {value}
      </span>
    </div>
  );
}

/** Designed loading state for the activity section: pulse rows in
 *  the same shapes the loaded content takes (stats strip + entries),
 *  so the section never shows a bare "Loading…" line. */
function ActivitySkeleton() {
  return (
    <div aria-hidden="true">
      <div className="mb-3 grid grid-cols-3 divide-x divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--background)] py-3">
        {[0, 1, 2].map((cell) => (
          <div key={cell} className="px-3.5">
            <div className="h-3.5 w-10 animate-pulse rounded bg-[var(--border)]" />
            <div className="mt-1.5 h-2 w-16 animate-pulse rounded bg-[var(--border)]" />
          </div>
        ))}
      </div>
      <div className="space-y-2.5">
        {[0, 1, 2].map((row) => (
          <div key={row} className="flex items-center gap-3">
            <div className="h-4 w-14 shrink-0 animate-pulse rounded bg-[var(--border)]" />
            <div className="h-3 min-w-0 flex-1 animate-pulse rounded bg-[var(--border)]" />
            <div className="h-2.5 w-12 shrink-0 animate-pulse rounded bg-[var(--border)]" />
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * The User Details popup (Settings → Users & Roles, row click) —
 * redesigned 2026-12-08 at the owner's order: a proper identity
 * header band, an even label/value grid, the account's two-factor
 * state as a display-only field, and the recent activity as a
 * real list with a designed loading state. This popup only SHOWS
 * the account's facts — every change (including the 2FA settings)
 * happens in the Edit User form, and the role's permissions are
 * managed in the Role Permissions matrix below on the same page,
 * so neither is repeated here.
 *
 * Popup behaviour follows the house rules, same as DetailPanel:
 * the counted scroll lock holds the page behind, Escape closes,
 * and a backdrop press closes only when it both started and ended
 * on the backdrop itself.
 */
export function UserDetailPanel({
  user,
  displayName,
  activity,
  activityLoading,
  activityFailed,
  canAct,
  onClose,
  onEdit,
  onDelete,
  formatDate,
  formatDateTime,
}: UserDetailPanelProps) {
  const { t } = useLanguage();

  const panelRef = useRef<HTMLDivElement>(null);
  const backdropPressRef = useRef(false);

  // Scroll lock (shared popup rule): the page behind stays put
  // while the panel is open; only the panel's own body scrolls.
  useScrollLock(true);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  // Focus lands on the popup when it opens, so keyboard users
  // start inside it.
  useEffect(() => {
    panelRef.current?.focus();
  }, []);

  const isActive = user.isActive !== false;
  const isStaff = user.role !== "Customer";
  const enrolled = Boolean(user.twoFactorEnabled);
  const required = user.twoFactorRequired !== false;

  // Photo with the same fallback rule as everywhere else: a stored
  // photo that fails to load gives way to the initials disc.
  const photo = personPhotoSrc(user.avatar);
  const [failedPhoto, setFailedPhoto] = useState<string | null>(null);
  const showPhoto = Boolean(photo && failedPhoto !== photo);

  const lastLogin = activity
    ? activity.lastLoginAt
      ? formatDateTime(activity.lastLoginAt)
      : t("Never")
    : "—";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 backdrop-blur-xs animate-in fade-in duration-200 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t("User Details")}
      onMouseDown={(event) => {
        backdropPressRef.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (backdropPressRef.current && event.target === event.currentTarget) {
          onClose();
        }
        backdropPressRef.current = false;
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-2xl outline-none"
        onClick={(event) => event.stopPropagation()}
      >
        {/* ── Identity header band ─────────────────────────────── */}
        <div className="shrink-0 border-b border-[var(--border)] bg-[var(--background)] px-5 py-4">
          <div className="flex items-start gap-3.5">
            {showPhoto ? (
              <AvatarViewerTrigger
                src={photo as string}
                alt={displayName}
                sizeClass="w-12 h-12"
                roundedClass="rounded-full"
                className="shrink-0 border border-[var(--border)]"
                onError={() => setFailedPhoto(photo)}
              />
            ) : (
              <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--primary-soft)] text-sm font-bold text-[var(--primary-dark)]">
                {personInitials(displayName)}
              </span>
            )}

            <div className="min-w-0 flex-1">
              <span className="block text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                {t("User Details")}
              </span>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <h3
                  className="truncate text-base font-bold text-[var(--text)]"
                  title={displayName}
                >
                  {displayName}
                </h3>
                <StatusPill status={isActive ? "active" : "inactive"} />
              </div>
              <p
                className="mt-0.5 truncate text-xs text-[var(--text-muted)]"
                title={user.email}
              >
                {user.email}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {user.role && (
                  <span className="inline-flex items-center rounded-full bg-[var(--primary-soft)] px-2 py-0.5 text-[10px] font-bold text-[var(--primary-dark)]">
                    {t(user.role)}
                  </span>
                )}
                <span className="inline-flex items-center rounded-full border border-[var(--border)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-muted)]">
                  {t("ID: #{id}").replace(
                    "{id}",
                    String(user.code || user._id),
                  )}
                </span>
              </div>
            </div>

            <button
              onClick={onClose}
              aria-label={t("Close")}
              className="close-x shrink-0 cursor-pointer rounded-lg p-1 text-[var(--text-muted)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* ── Scrollable body ──────────────────────────────────── */}
        <div className="flex-1 space-y-6 overflow-y-auto px-5 py-4 [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-[var(--primary)] [&::-webkit-scrollbar-track]:bg-[var(--surface)]">
          {/* Basic info */}
          <section>
            <SectionTitle>{t("Basic Info")}</SectionTitle>
            <div className="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
              <InfoCell label={t("Email")} value={user.email} span />
              <InfoCell label={t("Username")} value={user.username || "—"} />
              <InfoCell label={t("Phone")} value={user.phone || "—"} />
              <InfoCell label={t("Role")} value={user.role ? t(user.role) : "—"} />
              <InfoCell
                label={t("Account Status")}
                value={t(isActive ? "Active" : "Inactive")}
              />
              <InfoCell
                label={t("Member Since")}
                value={formatDate(user.createdAt)}
              />
              <InfoCell label={t("Last Login")} value={lastLogin} />
            </div>
          </section>

          {/* The account's two-factor authentication, shown as a
              display field only (owner's order, 2026-12-08): this
              popup shows whether 2FA is applied to the account —
              it changes nothing. The requirement switch and the
              enrolment removal live in the Edit User form. */}
          <section>
            <SectionTitle>{t("Two-Factor Authentication")}</SectionTitle>
            <div className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-4">
              <div className="flex items-center gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--primary-soft)] text-[var(--primary)]">
                  {enrolled ? (
                    <ShieldCheck className="h-4.5 w-4.5" />
                  ) : (
                    <ShieldOff className="h-4.5 w-4.5" />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-semibold text-[var(--text)]">
                    {enrolled ? t("Enrolled") : t("Not enrolled")}
                  </p>
                  {isStaff && (
                    <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      {required
                        ? t("This user must enter an authenticator code when signing in.")
                        : t("This user signs in with their password alone.")}
                    </p>
                  )}
                  {isStaff && !enrolled && (
                    <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      {t("Two-factor authentication can be set up from the Security tab.")}
                    </p>
                  )}
                </div>
                {isStaff && (
                  <span
                    className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                      required
                        ? "border-[var(--primary)] bg-[var(--primary-soft)] text-[var(--primary-dark)]"
                        : "border-[var(--border)] text-[var(--text-muted)]"
                    }`}
                  >
                    {t("Required")}: {required ? t("On") : t("Off")}
                  </span>
                )}
              </div>
            </div>
          </section>

          {/* Their recorded work: totals + the latest entries the
              activity log holds under their name. */}
          <section>
            <SectionTitle>{t("Recent Activity")}</SectionTitle>
            {activityLoading ? (
              <ActivitySkeleton />
            ) : activityFailed ? (
              <p className="text-xs text-[var(--text-muted)]">
                {t("Activity could not be loaded.")}
              </p>
            ) : activity ? (
              <>
                <div className="mb-2 grid grid-cols-3 divide-x divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--background)] py-3">
                  <div className="px-3.5">
                    <p className="text-sm font-bold text-[var(--text)]">
                      {activity.totalActions}
                    </p>
                    <p className="mt-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      {t("Total recorded actions")}
                    </p>
                  </div>
                  <div className="px-3.5">
                    <p className="text-sm font-bold text-[var(--text)]">
                      {activity.actionsLast30Days}
                    </p>
                    <p className="mt-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      {t("Last 30 days")}
                    </p>
                  </div>
                  <div className="min-w-0 px-3.5">
                    <p
                      className="truncate text-sm font-bold text-[var(--text)]"
                      title={
                        activity.lastActivityAt
                          ? formatDateTime(activity.lastActivityAt)
                          : undefined
                      }
                    >
                      {activity.lastActivityAt
                        ? formatDateTime(activity.lastActivityAt)
                        : t("Never")}
                    </p>
                    <p className="mt-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      {t("Last activity")}
                    </p>
                  </div>
                </div>

                {activity.recent.length > 0 ? (
                  <ul className="divide-y divide-[var(--border)]">
                    {activity.recent.map((entry, index) => (
                      <li
                        key={`${entry.createdAt}-${index}`}
                        className="flex items-baseline justify-between gap-3 py-2 text-xs first:pt-1 last:pb-0"
                      >
                        <span className="min-w-0 text-[var(--text)]">
                          <span className="mr-1.5 rounded bg-[var(--background)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-soft)]">
                            {t(entry.module)}
                          </span>
                          {entry.description}
                        </span>
                        <span className="shrink-0 text-[10px] text-[var(--text-muted)]">
                          {formatDateTime(entry.createdAt)}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-[var(--text-muted)]">
                    {t("No recorded activity for this user yet.")}
                  </p>
                )}
                <p className="mt-2.5 text-[10px] text-[var(--text-muted)]">
                  {t("Counts cover only the actions recorded under this user's name; older entries without a recorded actor are not included.")}
                </p>
              </>
            ) : null}
          </section>
        </div>

        {/* ── Footer actions ───────────────────────────────────── */}
        <div className="flex shrink-0 flex-col items-center gap-3 border-t border-[var(--border)] bg-[var(--surface)] px-5 py-3.5 sm:flex-row">
          <Button
            variant="secondary"
            size="md"
            icon={Pencil}
            fullWidth
            locked={!canAct}
            title={!canAct ? t("Only a Super Admin can delete another account") : undefined}
            onClick={onEdit}
          >
            {t("Edit User")}
          </Button>
          <Button
            variant="danger"
            size="md"
            icon={Trash2}
            fullWidth
            locked={!canAct}
            title={!canAct ? t("Only a Super Admin can delete another account") : undefined}
            onClick={onDelete}
          >
            {t("Delete User")}
          </Button>
        </div>
      </div>
    </div>
  );
}

export default UserDetailPanel;
