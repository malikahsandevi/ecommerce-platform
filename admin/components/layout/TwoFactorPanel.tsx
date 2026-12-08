"use client";

import { useEffect, useState } from "react";
import { LoaderCircle, ShieldCheck } from "lucide-react";
import Button from "@/components/ui/Button";
import PermissionNotice from "@/components/ui/PermissionNotice";
import { SettingsCard, SettingsToggle } from "./SettingsControls";
import { securityCheckDialog } from "@/components/ui/SecurityCheckDialog";
import { settingsService } from "@/services/settingsService";
import type { TwoFactorSettingsState } from "@/services/settingsService";
import { useAdminAuth } from "@/services/authContext";
import { extractApiError } from "@/services/api";
import { toast } from "@/components/ui/Toast";
import { useLanguage } from "@/services/i18n";

// ── Two-Factor Authentication enforcement (owner's order, 2026-12-08) ──
// The store-wide on/off switch for mandatory staff 2FA. It lives in
// Users & Roles — the section that administers staff accounts — NOT
// on the Security tab, which holds the signed-in admin's OWN
// authenticator and is unchanged. Super Admin only (the API enforces
// the same): other roles see the standing permission notice in place
// of the control, never a missing card. Default ON — the behaviour
// the store has always run. OFF means staff sign in with their
// password alone; enrolments are kept, so turning it back ON
// restores the TOTP step and forced enrolment exactly as before.
// The change is a Settings save (per-save password check) and takes
// effect at the very next sign-in — the login flow reads the flag
// fresh every time.

export default function TwoFactorPanel() {
  const { t } = useLanguage();
  const { user } = useAdminAuth();
  const isSuperAdmin = user?.role === "Super Admin";
  const [state, setState] = useState<TwoFactorSettingsState | null>(null);
  const [loading, setLoading] = useState(true);
  const [required, setRequired] = useState(true);
  const [saving, setSaving] = useState(false);

  const applyState = (next: TwoFactorSettingsState) => {
    setState(next);
    setRequired(next.required);
  };

  useEffect(() => {
    if (!isSuperAdmin) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    settingsService
      .getTwoFactorSettings()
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
  }, [isSuperAdmin]);

  const save = async () => {
    const securityPassword = await securityCheckDialog({
      message: t("Enter your own account password to save the two-factor authentication setting."),
      confirmLabel: t("Verify & Save"),
    });
    if (!securityPassword) return;
    setSaving(true);
    try {
      const next = await settingsService.updateTwoFactorSettings(required, securityPassword);
      applyState(next);
      toast.success(t("Two-factor authentication setting saved."));
    } catch (error) {
      toast.error(extractApiError(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsCard
      title="Two-Factor Authentication"
      description="Whether staff must use an authenticator app when signing in to the admin panel."
    >
      {!isSuperAdmin ? (
        <PermissionNotice
          section="Two-Factor Authentication"
          heading={t("Two-factor authentication is managed by Super Admin only")}
          message="Your role ({role}) can't change this setting. Whether staff sign-ins require a second factor is decided by a Super Admin only."
        />
      ) : loading ? (
        <p className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
          <LoaderCircle size={14} className="animate-spin" /> {t("Loading two-factor setting...")}
        </p>
      ) : (
        <>
          <p className="max-w-2xl text-xs leading-relaxed text-[var(--text-muted)]">
            {t(
              "When this is on, every staff sign-in asks for a 6-digit code from an authenticator app, and a staff account without one set up is asked to set it up at sign-in. When it is off, staff sign in with their password alone. Turning it back on restores the code step for everyone who has it set up — nobody's setup is deleted by this switch. This applies to staff (admin panel) sign-ins only; customer sign-ins on the store are not affected.",
            )}
          </p>
          <div className="mt-5 flex flex-wrap items-end gap-6">
            <div>
              <span className="mb-2 block text-xs font-medium text-[var(--text-soft)]">
                {t("Require two-factor authentication for staff")}
              </span>
              <SettingsToggle
                label="Require two-factor authentication for staff"
                enabled={required}
                onChange={setRequired}
              />
            </div>
            <p className="pb-1 text-xs text-[var(--text-muted)]">
              {state
                ? state.required
                  ? t("Currently: ON — staff sign-ins ask for a code.")
                  : t("Currently: OFF — staff sign in with a password only.")
                : ""}
            </p>
          </div>

          <div className="mt-6 flex justify-end border-t border-[var(--border)] pt-5">
            <Button onClick={() => void save()} disabled={saving} icon={saving ? LoaderCircle : ShieldCheck}>
              {saving ? t("Saving...") : t("Save Two-Factor Setting")}
            </Button>
          </div>
        </>
      )}
    </SettingsCard>
  );
}
