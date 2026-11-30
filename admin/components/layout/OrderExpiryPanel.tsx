"use client";

import { useEffect, useState } from "react";
import { LoaderCircle, TimerOff } from "lucide-react";
import Button from "@/components/ui/Button";
import { SettingsCard, SettingsInput, SettingsToggle } from "./SettingsControls";
import { securityCheckDialog } from "@/components/ui/SecurityCheckDialog";
import { settingsService } from "@/services/settingsService";
import type { OrderExpiryState } from "@/services/settingsService";
import { extractApiError } from "@/services/api";
import { toast } from "@/components/ui/Toast";
import { useLanguage } from "@/services/i18n";

// ── Unpaid Order Expiry (Phase 13) ──────────────────────────────────
// Lives on the Payment Methods tab (Super-Admin-only, like the rest
// of that tab): when enabled, the daily scheduler cancels storefront
// Stripe orders whose payment never arrived within the window —
// through the real cancel path, so their reserved stock returns and
// their coupon redemption is released exactly as a manual cancel.
// Ships disabled; the card also shows the last actual sweep's
// outcome so the owner can see it working.

export default function OrderExpiryPanel({ timeZone }: { timeZone?: string }) {
  const { t } = useLanguage();
  const [state, setState] = useState<OrderExpiryState | null>(null);
  const [loading, setLoading] = useState(true);
  const [enabled, setEnabled] = useState(false);
  const [hours, setHours] = useState("24");
  const [saving, setSaving] = useState(false);

  const applyState = (next: OrderExpiryState) => {
    setState(next);
    setEnabled(next.enabled);
    setHours(String(next.hours));
  };

  useEffect(() => {
    let cancelled = false;
    settingsService
      .getOrderExpiry()
      .then((next) => {
        if (!cancelled) applyState(next);
      })
      .catch(() => {
        /* the card shows its empty state */
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const save = async () => {
    const parsed = Number(hours);
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 720) {
      toast.error(t("The expiry window must be between 1 and 720 hours."));
      return;
    }
    const securityPassword = await securityCheckDialog({
      message: t("Enter your own account password to save the expiry settings."),
      confirmLabel: t("Verify & Save"),
    });
    if (!securityPassword) return;
    setSaving(true);
    try {
      const next = await settingsService.updateOrderExpiry(enabled, Math.floor(parsed), securityPassword);
      applyState(next);
      toast.success(t("Expiry settings saved."));
    } catch (error) {
      toast.error(extractApiError(error));
    } finally {
      setSaving(false);
    }
  };

  const formatAt = (value?: string) => {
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

  return (
    <SettingsCard
      title="Unpaid Order Expiry"
      description="Automatically cancel Stripe orders that were never paid, so their reserved stock and coupon go back on sale."
    >
      {loading ? (
        <p className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
          <LoaderCircle size={14} className="animate-spin" /> {t("Loading expiry settings...")}
        </p>
      ) : (
        <>
          <p className="max-w-2xl text-xs leading-relaxed text-[var(--text-muted)]">
            {t(
              "When this is on, a daily check cancels every Stripe order that is still unpaid after the window below — the same cancel as doing it by hand: stock returns to the shelf and the coupon use is released. Cash-on-delivery orders are never touched, and an order that already shipped is skipped for manual review instead.",
            )}
          </p>
          <div className="mt-5 flex flex-wrap items-end gap-6">
            <div>
              <span className="mb-2 block text-xs font-medium text-[var(--text-soft)]">
                {t("Enable unpaid order expiry")}
              </span>
              <SettingsToggle
                label="Enable unpaid order expiry"
                enabled={enabled}
                onChange={setEnabled}
              />
            </div>
            <div className="w-44">
              <SettingsInput
                label={t("Cancel unpaid orders after (hours)")}
                type="number"
                min={1}
                max={720}
                step={1}
                value={hours}
                onChange={(event) => setHours(event.target.value)}
              />
            </div>
          </div>

          <dl className="mt-5 grid grid-cols-1 gap-x-6 gap-y-3 rounded-lg border border-[var(--border)] bg-[var(--background)] p-4 sm:grid-cols-3">
            <div>
              <dt className="text-xs text-[var(--text-muted)]">{t("Auto-expiry")}</dt>
              <dd className="mt-0.5 text-sm font-semibold text-[var(--text)]">
                {state?.enabled
                  ? t("Enabled · after {hours} hours").replace("{hours}", String(state.hours))
                  : t("Disabled")}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-[var(--text-muted)]">{t("Last sweep")}</dt>
              <dd className="mt-0.5 text-sm font-semibold text-[var(--text)]">
                {state?.lastRun
                  ? `${formatAt(state.lastRun.at)} · ${
                      state.lastRun.status === "success" ? t("Succeeded") : t("Failed")
                    }`
                  : t("Never")}
              </dd>
              {state?.lastRun?.status === "failed" && state.lastRun.message && (
                <dd className="mt-0.5 text-xs text-[var(--danger,#dc2626)]">{state.lastRun.message}</dd>
              )}
            </div>
            <div>
              <dt className="text-xs text-[var(--text-muted)]">{t("Last sweep result")}</dt>
              <dd className="mt-0.5 text-sm font-semibold text-[var(--text)]">
                {state?.lastRun
                  ? t("{cancelled} cancelled · {skipped} skipped")
                      .replace("{cancelled}", String(state.lastRun.cancelled))
                      .replace("{skipped}", String(state.lastRun.skipped))
                  : "—"}
              </dd>
            </div>
          </dl>

          <div className="mt-6 flex justify-end border-t border-[var(--border)] pt-5">
            <Button onClick={() => void save()} disabled={saving} icon={saving ? LoaderCircle : TimerOff}>
              {saving ? t("Saving...") : t("Save Expiry Settings")}
            </Button>
          </div>
        </>
      )}
    </SettingsCard>
  );
}
