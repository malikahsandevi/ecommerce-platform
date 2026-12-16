"use client";

import { useEffect, useRef, useState } from "react";
import { CalendarClock, Check, Copy, Download, FileJson, KeyRound, LoaderCircle, Upload } from "lucide-react";
import Button from "@/components/ui/Button";
import { SettingsCard, SettingsSelect, SettingsToggle } from "./SettingsControls";
import { confirmDialog } from "@/components/ui/ConfirmDialog";
import { securityCheckDialog } from "@/components/ui/SecurityCheckDialog";
import { settingsService } from "@/services/settingsService";
import type { BackupRestoreCounts, BackupScheduleState } from "@/services/settingsService";
import { extractApiError, sanitizeApiMessage } from "@/services/api";
import { toast } from "@/components/ui/Toast";
import { useLanguage } from "@/services/i18n";

// ── Backup & Recovery ───────────────────────────────────────────────
// Super-Admin-only (the switch in SettingsPanels renders the lock
// notice for every other role, and the API refuses them anyway): a
// backup is ONE downloadable file holding the whole store — settings
// with every integration's stored configuration, roles & permissions,
// and every business collection, so a restore brings the system back
// running in exactly the backed-up state. Restoring REPLACES the
// current data with the file's contents. Both operations are Settings
// saves under the Lock: each runs the per-save security check, and
// the API re-verifies the password server-side before generating or
// writing anything. Account password hashes and two-factor secrets
// ARE in the file — without them no account could sign in after a
// restore onto an empty system (see the restore card's copy).

const COUNT_LABELS: Array<[keyof BackupRestoreCounts, string]> = [
  ["settings", "Settings"],
  ["rolePermissions", "Roles & Permissions"],
  ["products", "Products"],
  ["categories", "Categories"],
  ["brands", "Brands"],
  ["coupons", "Coupons"],
  ["orders", "Orders"],
  ["users", "Users"],
  ["reviews", "Reviews"],
  ["media", "Media"],
  ["returns", "Returns"],
  ["activityLog", "Activity Log"],
  ["credentials", "Credential Store"],
  ["backupSnapshots", "Backup Snapshots"],
];

/** Plain names for the restore result's notInBackup keys (sections an
 *  older backup file does not contain and a restore therefore left
 *  untouched). */
const NOT_IN_BACKUP_LABELS: Record<string, string> = {
  returns: "Returns",
  activityLog: "Activity Log",
  credentials: "Credential Store",
  backupSnapshots: "Backup Snapshots",
};

interface LoadedBackup {
  fileName: string;
  createdAt?: string;
  storeName?: string;
  counts: Partial<BackupRestoreCounts>;
  /** The parsed file, sent back to the API on restore. */
  payload: unknown;
}

/** Reads an API error that arrived as a Blob (responseType "blob"
 *  turns even a 403 JSON body into one) back into the API's own
 *  message — the same handling the Data Export download uses. */
async function blobErrorMessage(error: unknown): Promise<string> {
  let message = extractApiError(error);
  const data = (error as { response?: { data?: unknown } })?.response?.data;
  if (typeof Blob !== "undefined" && data instanceof Blob) {
    try {
      const parsed = JSON.parse(await data.text());
      if (parsed?.message) message = sanitizeApiMessage(parsed.message);
    } catch {
      /* keep the generic message */
    }
  }
  return message;
}

function countRows(counts: Partial<BackupRestoreCounts>) {
  return COUNT_LABELS.filter(([key]) => typeof counts[key] === "number");
}

export default function BackupPanel({ timeZone }: { timeZone?: string }) {
  const { t } = useLanguage();
  const [creating, setCreating] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [downloadingSafety, setDownloadingSafety] = useState(false);
  const [loaded, setLoaded] = useState<LoadedBackup | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // ── Automatic (scheduled) backups ──
  const [schedule, setSchedule] = useState<BackupScheduleState | null>(null);
  const [scheduleLoading, setScheduleLoading] = useState(true);
  const [autoEnabled, setAutoEnabled] = useState(false);
  const [frequency, setFrequency] = useState<"daily" | "weekly">("daily");
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [generatingSecret, setGeneratingSecret] = useState(false);
  const [newSecret, setNewSecret] = useState<string | null>(null);
  const [secretCopied, setSecretCopied] = useState(false);
  const [downloadingAutoId, setDownloadingAutoId] = useState<string | null>(null);

  const applySchedule = (state: BackupScheduleState) => {
    setSchedule(state);
    setAutoEnabled(state.enabled);
    setFrequency(state.frequency);
  };

  useEffect(() => {
    let cancelled = false;
    settingsService
      .getBackupSchedule()
      .then((state) => {
        if (!cancelled) applySchedule(state);
      })
      .catch(() => {
        /* the card shows its empty state; manual backups are unaffected */
      })
      .finally(() => {
        if (!cancelled) setScheduleLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const saveSchedule = async () => {
    const securityPassword = await securityCheckDialog({
      message: t("Enter your own account password to save the backup schedule."),
      confirmLabel: t("Verify & Save"),
    });
    if (!securityPassword) return;
    setSavingSchedule(true);
    try {
      const state = await settingsService.updateBackupSchedule(autoEnabled, frequency, securityPassword);
      applySchedule(state);
      toast.success(t("Backup schedule saved."));
    } catch (error) {
      toast.error(extractApiError(error));
    } finally {
      setSavingSchedule(false);
    }
  };

  const generateSecret = async () => {
    if (schedule?.hasCronSecret) {
      const confirmed = await confirmDialog({
        title: t("Regenerate the cron secret?"),
        message: t(
          "The current secret stops working immediately. Update CRON_SECRET in the backend's Vercel project with the new value, or scheduled backups will be refused.",
        ),
        confirmLabel: t("Regenerate Secret"),
        variant: "danger",
      });
      if (!confirmed) return;
    }
    const securityPassword = await securityCheckDialog({
      message: t("Enter your own account password to generate the cron secret."),
      confirmLabel: t("Verify & Generate"),
    });
    if (!securityPassword) return;
    setGeneratingSecret(true);
    try {
      const { secret } = await settingsService.generateCronSecret(securityPassword);
      setNewSecret(secret);
      setSecretCopied(false);
      setSchedule((current) => (current ? { ...current, hasCronSecret: true } : current));
    } catch (error) {
      toast.error(extractApiError(error));
    } finally {
      setGeneratingSecret(false);
    }
  };

  const copySecret = async () => {
    if (!newSecret) return;
    try {
      await navigator.clipboard.writeText(newSecret);
      setSecretCopied(true);
    } catch {
      toast.error(t("Copy failed — select the secret and copy it manually."));
    }
  };

  const downloadAutoBackup = async (id: string) => {
    const securityPassword = await securityCheckDialog({
      message: t("Enter your own account password to download this automatic backup."),
      confirmLabel: t("Verify & Download"),
    });
    if (!securityPassword) return;
    setDownloadingAutoId(id);
    try {
      const response = await settingsService.downloadAutoBackup(id, securityPassword);
      const disposition = String(response.headers?.["content-disposition"] || "");
      const match = /filename="?([^"]+)"?/.exec(disposition);
      const url = URL.createObjectURL(response.data);
      const link = document.createElement("a");
      link.href = url;
      link.download = match ? match[1] : "auto-backup.json";
      link.click();
      URL.revokeObjectURL(url);
      toast.success(t("Automatic backup downloaded."));
    } catch (error) {
      toast.error(await blobErrorMessage(error));
    } finally {
      setDownloadingAutoId(null);
    }
  };

  const formatSize = (bytes: number) => {
    if (!bytes) return "0 B";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const formatCreatedAt = (value?: string) => {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    try {
      return new Intl.DateTimeFormat("en-GB", {
        timeZone,
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(date);
    } catch {
      return date.toLocaleString();
    }
  };

  const createBackup = async () => {
    // Settings Lock: creating a backup is a Settings save — verify
    // first; a cancel creates nothing. The API re-verifies the
    // password server-side before the file is generated, so a wrong
    // password can never leak it.
    const securityPassword = await securityCheckDialog({
      message: t("Enter your own account password to create a backup."),
      confirmLabel: t("Verify & Create"),
    });
    if (!securityPassword) return;
    setCreating(true);
    try {
      const response = await settingsService.createBackup(securityPassword);
      const disposition = String(response.headers?.["content-disposition"] || "");
      const match = /filename="?([^"]+)"?/.exec(disposition);
      const url = URL.createObjectURL(response.data);
      const link = document.createElement("a");
      link.href = url;
      link.download = match ? match[1] : "backup.json";
      link.click();
      URL.revokeObjectURL(url);
      toast.success(t("Backup downloaded."));
    } catch (error) {
      toast.error(await blobErrorMessage(error));
    } finally {
      setCreating(false);
    }
  };

  const downloadSafetyBackup = async () => {
    // Same per-save security check as every other backup operation —
    // the safety copy carries the same integration settings.
    const securityPassword = await securityCheckDialog({
      message: t("Enter your own account password to download the safety copy."),
      confirmLabel: t("Verify & Download"),
    });
    if (!securityPassword) return;
    setDownloadingSafety(true);
    try {
      const response = await settingsService.downloadSafetyBackup(securityPassword);
      const disposition = String(response.headers?.["content-disposition"] || "");
      const match = /filename="?([^"]+)"?/.exec(disposition);
      const url = URL.createObjectURL(response.data);
      const link = document.createElement("a");
      link.href = url;
      link.download = match ? match[1] : "safety-backup.json";
      link.click();
      URL.revokeObjectURL(url);
      toast.success(t("Safety copy downloaded."));
    } catch (error) {
      toast.error(await blobErrorMessage(error));
    } finally {
      setDownloadingSafety(false);
    }
  };

  const pickFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const parsed: unknown = JSON.parse(await file.text());
      const record = parsed as {
        format?: unknown;
        version?: unknown;
        createdAt?: unknown;
        storeName?: unknown;
        data?: Record<string, unknown>;
      } | null;
      if (
        !record ||
        typeof record !== "object" ||
        record.format !== "ecommerce-admin-backup" ||
        !record.data ||
        typeof record.data !== "object"
      ) {
        toast.error(t("That file is not a backup file for this store."));
        return;
      }
      const counts: Partial<BackupRestoreCounts> = {};
      for (const [key] of COUNT_LABELS) {
        const value = record.data[key];
        if (Array.isArray(value)) counts[key] = value.length;
      }
      setLoaded({
        fileName: file.name,
        createdAt: typeof record.createdAt === "string" ? record.createdAt : undefined,
        storeName: typeof record.storeName === "string" ? record.storeName : undefined,
        counts,
        payload: parsed,
      });
    } catch {
      toast.error(t("That file could not be read. Choose a backup file created by this store."));
    }
  };

  const restoreBackup = async () => {
    if (!loaded) return;
    // Unmistakable danger confirmation FIRST (this replaces the
    // store's current data), then the Settings Lock security check —
    // the same order every other destructive Settings write uses.
    const confirmed = await confirmDialog({
      title: t("Restore this backup?"),
      message: t(
        "This REPLACES the store's current settings and data with the backup's contents. Anything created or changed after the backup was taken will be lost. A safety copy of the current data is saved automatically before the restore runs, so it can be undone by restoring that copy.",
      ),
      confirmLabel: t("Restore Backup"),
      variant: "danger",
    });
    if (!confirmed) return;
    const securityPassword = await securityCheckDialog({
      message: t("Enter your own account password to restore this backup."),
      confirmLabel: t("Verify & Restore"),
    });
    if (!securityPassword) return;
    setRestoring(true);
    try {
      const { counts, notInBackup } = await settingsService.restoreBackup(loaded.payload, securityPassword);
      const total = COUNT_LABELS.reduce(
        (sum, [key]) => sum + (typeof counts[key] === "number" ? Number(counts[key]) : 0),
        0,
      );
      toast.success(
        t("Backup restored — {count} records are back. Reloading…").replace(
          "{count}",
          String(total),
        ),
      );
      // Honesty for older files: a section the file never contained
      // was left exactly as it is — say which, instead of letting the
      // success toast imply everything came from the file.
      if (notInBackup && notInBackup.length > 0) {
        const names = notInBackup
          .map((key) => NOT_IN_BACKUP_LABELS[key] || key)
          .join(", ");
        toast.info(
          t("Not in this backup file, so left unchanged: {names}.").replace(
            "{names}",
            names,
          ),
        );
      }
      // The restore may have replaced the theme, language, currency
      // and every panel's data — reload so the whole admin re-reads
      // the restored state, exactly as it would on a fresh sign-in.
      window.setTimeout(() => window.location.reload(), 1500);
    } catch (error) {
      toast.error(extractApiError(error));
      setRestoring(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <SettingsCard
        title="Create Backup"
        description="Download one file with the whole store: every setting (including each integration's stored configuration), roles and permissions, products, categories, brands, coupons, orders, customers, reviews, media records, returns, the activity log and the stored backup snapshots — restoring it brings the system back running in exactly this state."
      >
        <p className="max-w-2xl text-xs leading-relaxed text-[var(--text-muted)]">
          {t(
            "The file includes account password hashes and two-factor secrets, so every account can sign in after a restore exactly as it can now — even onto an empty system. Integration settings are included in full, because a settings restore is impossible without them. Keep the downloaded file private: anyone holding it holds the store's keys.",
          )}
        </p>
        <div className="mt-6 flex justify-end border-t border-[var(--border)] pt-5">
          <Button
            onClick={() => void createBackup()}
            disabled={creating}
            icon={creating ? LoaderCircle : Download}
          >
            {creating ? t("Creating...") : t("Create Backup")}
          </Button>
        </div>
      </SettingsCard>

      <SettingsCard
        title="Automatic Backups"
        description="Scheduled backups are saved on the server automatically, so the newest copy is never stale. Download one any time and restore it like a normal backup file."
      >
        {scheduleLoading ? (
          <p className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
            <LoaderCircle size={14} className="animate-spin" /> {t("Loading schedule...")}
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-end gap-6">
              <div>
                <span className="mb-2 block text-xs font-medium text-[var(--text-soft)]">
                  {t("Enable automatic backups")}
                </span>
                <SettingsToggle
                  label="Enable automatic backups"
                  enabled={autoEnabled}
                  onChange={(enabled) => {
                    if (enabled && !schedule?.hasCronSecret && !schedule?.envCronSecretAccepted) {
                      toast.error(t("Configure this Automatic Backups service"));
                      return;
                    }
                    setAutoEnabled(enabled);
                  }}
                />
              </div>
              <div className="min-w-44">
                <SettingsSelect
                  label="Frequency"
                  value={frequency}
                  options={[
                    { label: t("Daily"), value: "daily" },
                    { label: t("Weekly"), value: "weekly" },
                  ]}
                  onChange={(value) => setFrequency(value === "weekly" ? "weekly" : "daily")}
                />
              </div>
            </div>

            <dl className="mt-5 grid grid-cols-1 gap-x-6 gap-y-3 rounded-lg border border-[var(--border)] bg-[var(--background)] p-4 sm:grid-cols-3">
              <div>
                <dt className="text-xs text-[var(--text-muted)]">{t("Schedule")}</dt>
                <dd className="mt-0.5 text-sm font-semibold text-[var(--text)]">
                  {schedule?.enabled
                    ? frequency === "weekly"
                      ? t("Enabled · Weekly")
                      : t("Enabled · Daily")
                    : t("Disabled")}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-[var(--text-muted)]">{t("Last automatic run")}</dt>
                <dd className="mt-0.5 text-sm font-semibold text-[var(--text)]">
                  {schedule?.lastRun
                    ? `${formatCreatedAt(schedule.lastRun.at)} · ${
                        schedule.lastRun.status === "success" ? t("Succeeded") : t("Failed")
                      }`
                    : t("Never")}
                </dd>
                {schedule?.lastRun?.status === "failed" && schedule.lastRun.message && (
                  <dd className="mt-0.5 text-xs text-[var(--danger,#dc2626)]">{schedule.lastRun.message}</dd>
                )}
              </div>
              <div>
                <dt className="text-xs text-[var(--text-muted)]">{t("Next expected run")}</dt>
                <dd className="mt-0.5 text-sm font-semibold text-[var(--text)]">
                  {schedule?.nextRunAt ? formatCreatedAt(schedule.nextRunAt) : "—"}
                </dd>
              </div>
            </dl>
            <p className="mt-3 max-w-2xl text-xs leading-relaxed text-[var(--text-muted)]">
              {t(
                "The newest {count} automatic backups are kept; older ones are removed automatically. Pre-restore safety copies are kept separately and are never touched by this schedule.",
              ).replace("{count}", String(schedule?.retention ?? 7))}
            </p>

            <div className="mt-6 flex justify-end border-t border-[var(--border)] pt-5">
              <Button
                onClick={() => void saveSchedule()}
                disabled={savingSchedule}
                icon={savingSchedule ? LoaderCircle : CalendarClock}
              >
                {savingSchedule ? t("Saving...") : t("Save Schedule")}
              </Button>
            </div>

            <div className="mt-6 border-t border-[var(--border)] pt-5">
              <h3 className="text-sm font-semibold text-[var(--text)]">{t("Cron Secret")}</h3>
              <p className="mt-1 max-w-2xl text-xs leading-relaxed text-[var(--text-muted)]">
                {t(
                  "The scheduler calls the backup endpoint with this secret. Generate one here, then set it as the CRON_SECRET environment variable in the backend's Vercel project — the scheduled calls are refused without it.",
                )}
              </p>
              <p className="mt-2 text-xs font-medium text-[var(--text-soft)]">
                {schedule?.hasCronSecret || schedule?.envCronSecretAccepted
                  ? t("A cron secret is set.")
                  : t("No cron secret yet — automatic backups cannot run until one is generated.")}
              </p>
              {newSecret && (
                <div className="mt-3 rounded-lg border border-[var(--border)] bg-[var(--background)] p-3">
                  <p className="text-xs font-medium text-[var(--danger,#dc2626)]">
                    {t("Copy this secret now — it is shown only once.")}
                  </p>
                  <div className="mt-2 flex items-center gap-2">
                    <code className="min-w-0 flex-1 truncate rounded bg-[var(--surface-muted,var(--background))] px-2 py-1.5 text-xs text-[var(--text)]">
                      {newSecret}
                    </code>
                    <Button variant="secondary" onClick={() => void copySecret()} icon={secretCopied ? Check : Copy}>
                      {secretCopied ? t("Copied") : t("Copy")}
                    </Button>
                  </div>
                </div>
              )}
              <div className="mt-4 flex justify-end">
                <Button
                  variant="secondary"
                  onClick={() => void generateSecret()}
                  disabled={generatingSecret}
                  icon={generatingSecret ? LoaderCircle : KeyRound}
                >
                  {generatingSecret
                    ? t("Generating...")
                    : schedule?.hasCronSecret
                      ? t("Regenerate Secret")
                      : t("Generate Secret")}
                </Button>
              </div>
            </div>

            <div className="mt-6 border-t border-[var(--border)] pt-5">
              <h3 className="text-sm font-semibold text-[var(--text)]">{t("Automatic backup snapshots")}</h3>
              {schedule && schedule.snapshots.length > 0 ? (
                <ul className="mt-3 flex flex-col gap-2">
                  {schedule.snapshots.map((snapshot) => (
                    <li
                      key={snapshot.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2"
                    >
                      <span className="flex items-center gap-2 text-xs text-[var(--text-soft)]">
                        <FileJson size={15} className="shrink-0 text-[var(--primary)]" />
                        <span className="font-medium text-[var(--text)]">{formatCreatedAt(snapshot.createdAt)}</span>
                        <span>· {formatSize(snapshot.sizeBytes)}</span>
                        <span className="rounded-full border border-[var(--border)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide">
                          {t("Automatic")}
                        </span>
                        {snapshot.offsite?.stored ? (
                          <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold text-emerald-600">
                            {t("Offsite copy saved")}
                          </span>
                        ) : snapshot.offsite?.error ? (
                          <span
                            className="rounded-full bg-red-500/10 px-2 py-0.5 text-[10px] font-bold text-red-500"
                            title={snapshot.offsite.error}
                          >
                            {t("Offsite copy failed")}
                          </span>
                        ) : null}
                      </span>
                      <Button
                        variant="secondary"
                        onClick={() => void downloadAutoBackup(snapshot.id)}
                        disabled={downloadingAutoId === snapshot.id}
                        icon={downloadingAutoId === snapshot.id ? LoaderCircle : Download}
                      >
                        {downloadingAutoId === snapshot.id ? t("Downloading...") : t("Download")}
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-xs text-[var(--text-muted)]">{t("No automatic backups yet.")}</p>
              )}
            </div>
          </>
        )}
      </SettingsCard>

      <SettingsCard
        title="Restore Backup"
        description="Replace the store's current settings and data with a backup file's contents."
      >
        <p className="max-w-2xl text-xs leading-relaxed text-[var(--text-muted)]">
          {t(
            "Accounts come back exactly as they were when the backup was taken — same passwords and two-factor setup — so everyone can sign in again straight away. Accounts created after the backup was taken are removed by a restore — your own account is always kept. (A backup file from an older version, taken before accounts carried their sign-in details, restores accounts the old way: an account that still exists keeps its current password, and a deleted account comes back needing a new password set by an admin.)",
          )}
        </p>
        <p className="mt-3 max-w-2xl text-xs leading-relaxed text-[var(--text-muted)]">
          {t(
            "Safety copy: immediately before every restore, the store's current state is saved automatically on the server. If a restore was a mistake, download the safety copy and restore it to put everything back exactly as it was.",
          )}
        </p>

        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(event) => {
            void pickFile(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <Button
            variant="secondary"
            onClick={() => fileInputRef.current?.click()}
            icon={Upload}
          >
            {t("Choose Backup File")}
          </Button>
          {loaded && (
            <span className="flex min-w-0 items-center gap-2 text-xs text-[var(--text-soft)]">
              <FileJson size={15} className="shrink-0 text-[var(--primary)]" />
              <span className="truncate font-medium text-[var(--text)]">{loaded.fileName}</span>
              {loaded.storeName && <span>· {loaded.storeName}</span>}
              {loaded.createdAt && <span>· {formatCreatedAt(loaded.createdAt)}</span>}
            </span>
          )}
        </div>

        {loaded && (
          <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-2 rounded-lg border border-[var(--border)] bg-[var(--background)] p-4 sm:grid-cols-3 lg:grid-cols-5">
            {countRows(loaded.counts).map(([key, label]) => (
              <div key={key} className="flex items-baseline justify-between gap-2">
                <dt className="text-xs text-[var(--text-muted)]">{t(label)}</dt>
                <dd className="text-sm font-semibold text-[var(--text)]">
                  {loaded.counts[key]}
                </dd>
              </div>
            ))}
          </dl>
        )}

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-5">
          <Button
            variant="secondary"
            onClick={() => void downloadSafetyBackup()}
            disabled={downloadingSafety}
            icon={downloadingSafety ? LoaderCircle : Download}
          >
            {downloadingSafety ? t("Downloading...") : t("Download Safety Copy")}
          </Button>
          <Button
            variant="danger"
            onClick={() => void restoreBackup()}
            disabled={!loaded || restoring}
            icon={restoring ? LoaderCircle : Upload}
          >
            {restoring ? t("Restoring...") : t("Restore This Backup")}
          </Button>
        </div>
      </SettingsCard>
    </div>
  );
}
