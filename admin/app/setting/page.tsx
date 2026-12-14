"use client";

import { useCallback, useEffect, useState } from "react";
import type { LucideIcon } from "lucide-react";
import {
  AlertTriangle,
  Bell,
  Code2,
  CreditCard,
  DatabaseBackup,
  LayoutTemplate,
  Link2,
  Palette,
  Settings,
  ShieldCheck,
  Store,
  Trash2,
  Truck,
  Users,
} from "lucide-react";
import Button from "@/components/ui/Button";
import PermissionNotice from "@/components/ui/PermissionNotice";
import TopBar from "@/components/ui/TopBar";
import { confirmDialog } from "@/components/ui/ConfirmDialog";
import {
  securityCheckDialog,
  SecurityCheckCancelledError,
} from "@/components/ui/SecurityCheckDialog";
import SettingsLockScreen from "@/components/layout/SettingsLockScreen";
import {
  clearSettingsUnlock,
  hasSettingsUnlock,
  isSettingsLockedError,
  isUnauthorizedError,
} from "@/services/settingsLock";
import { settingsService } from "@/services/settingsService";
import { extractApiError, sanitizeApiMessage } from "@/services/api";
import type { SettingsDocument, SettingsSection, SettingsUser, UpdateUserValues } from "@/services/settingsService";
import { useAdminAuth } from "@/services/authContext";
import { applyAppearance, type AppearanceSettings } from "@/services/appearance";
import { applyLanguage, useLanguage } from "@/services/i18n";
import { applyStoreCurrency } from "@/services/currency";
import { toast } from "@/components/ui/Toast";
import { SettingsPanel } from "../../components/layout/SettingsPanels";

type SettingMenu =
  | "General"
  | "Store Information"
  | "Payment Methods"
  | "Shipping"
  | "Notifications"
  | "Users & Roles"
  | "Deleted Items"
  | "Security"
  | "API / Integrations"
  | "Appearance"
  | "Backup & Recovery"
  | "Page Management"
  | "System Errors";

const settingMenus: { name: SettingMenu; icon: LucideIcon }[] = [
  { name: "General", icon: Settings },
  { name: "Store Information", icon: Store },
  { name: "Payment Methods", icon: CreditCard },
  { name: "Shipping", icon: Truck },
  { name: "Notifications", icon: Bell },
  { name: "Users & Roles", icon: Users },
  { name: "Deleted Items", icon: Trash2 },
  { name: "Security", icon: ShieldCheck },
  // { name: "API Settings", icon: Code2 },
  { name: "API / Integrations", icon: Code2 },
  { name: "Appearance", icon: Palette },
  { name: "Backup & Recovery", icon: DatabaseBackup },
  { name: "Page Management", icon: LayoutTemplate },
  { name: "System Errors", icon: AlertTriangle },
];

export default function SettingsPage() {
  const { isAuthenticated, user, hasPermission } = useAdminAuth();
  const { t } = useLanguage();

  const canViewSettings =
    typeof hasPermission !== "function" || hasPermission("Settings", "view");
  const canViewUsers =
    typeof hasPermission !== "function" || hasPermission("Users", "view");

  const topBarUser = {
    name: user?.name || "Admin",
    role: user?.role
      ? user.role.charAt(0).toUpperCase() + user.role.slice(1)
      : "Admin",
    email: user?.email,
    avatar: user?.avatar || "",
  };

  // Every menu entry stays visible for every staff user (Ahsan's
  // order: a section a role cannot access is SHOWN with the
  // permission notice, never removed) — Users & Roles included:
  // selecting it without Users view renders the shared notice in
  // place of the panel, and no users data is fetched. Every service —
  // including the store's own storage and session auth — is a normal
  // entry in the integrations builder, gated by the Settings
  // permissions, so no menu rule is needed here.
  const visibleMenus = settingMenus;
  const [activeMenu, setActiveMenu] = useState<SettingMenu>("General");
  const [settings, setSettings] = useState<SettingsDocument>({});
  const [users, setUsers] = useState<SettingsUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // Settings Lock: until the admin re-verifies their own password,
  // this page shows the lock screen and no settings data is loaded
  // (the API refuses the full read with 403 SETTINGS_LOCKED anyway).
  const [locked, setLocked] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  const loadSettings = useCallback(() => {
    setLoading(true);
    return settingsService
      .getSettings()
      .then((data) => {
        setSettings(data);
        setLocked(false);
        setLoadFailed(false);
      })
      .catch((loadError: unknown) => {
        if (isSettingsLockedError(loadError)) {
          // The stored unlock proof is gone/expired — back to the
          // lock screen, never an error toast.
          clearSettingsUnlock();
          setLocked(true);
        } else if (!isUnauthorizedError(loadError)) {
          // A 401 belongs to the auth layer (session-expired notice +
          // login popup) — no second toast from here.
          setLoadFailed(true);
          toast.error(loadError instanceof Error ? extractApiError(loadError) : t("Unable to load settings."));
        }
      })
      .finally(() => {
        setLoading(false);
      });
  }, [t]);

  // Any settings-area fetch can learn the unlock proof died mid-
  // session (the api layer broadcasts a 403 SETTINGS_LOCKED as this
  // event): drop straight back to the lock screen, whichever section
  // is open — no panel content, no error toast.
  useEffect(() => {
    const handleSettingsLocked = () => {
      clearSettingsUnlock();
      setLocked(true);
    };
    window.addEventListener("admin:settings-locked", handleSettingsLocked);
    return () =>
      window.removeEventListener("admin:settings-locked", handleSettingsLocked);
  }, []);

  // The settings API requires the admin token — wait for the session
  // before loading, and reload once it appears (the shell renders this
  // page behind the login popup, so a mount-only fetch would 401 and the
  // page would sit on an error even after signing in). A role without
  // Settings view never fires the fetch at all: the page renders the
  // permission notice below and no settings data is even requested
  // (the API would answer 403 anyway — this keeps the state clean).
  // With Settings view but NO unlock proof, the read would only earn
  // the locked refusal — go straight to the lock screen instead.
  useEffect(() => {
    if (!isAuthenticated || !canViewSettings) return;
    if (!hasSettingsUnlock()) {
      setLocked(true);
      setLoading(false);
      return;
    }
    void loadSettings();
  }, [isAuthenticated, canViewSettings, loadSettings]);

  useEffect(() => {
    if (activeMenu !== "Users & Roles" || !isAuthenticated || !canViewSettings || !canViewUsers || locked) return;
    let cancelled = false;

    // Users & Roles manages STAFF accounts only — customers are
    // managed in the Customers module and never list here.
    settingsService.getUsers("staff")
      .then((data) => {
        if (!cancelled) setUsers(data);
      })
      .catch((loadError: unknown) => {
        // Locked (the page is switching to the lock screen) and 401
        // (the auth layer owns it) are not error toasts.
        if (
          !cancelled &&
          !isSettingsLockedError(loadError) &&
          !isUnauthorizedError(loadError)
        ) {
          toast.error(loadError instanceof Error ? extractApiError(loadError) : t("Unable to load users."));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeMenu, isAuthenticated, canViewSettings, canViewUsers, locked]);

  const saveSection = async (section: SettingsSection, value: unknown) => {
    // Settings Lock: every Settings save first verifies the admin's
    // own password (the modal); a cancel saves nothing. The password
    // rides with this one request only — the API re-verifies it
    // server-side before writing.
    const securityPassword = await securityCheckDialog({
      message: t("Enter your own account password to save these settings."),
    });
    if (!securityPassword) return;
    setSaving(true);
    try {
      const updated = await settingsService.updateSection(section, value, securityPassword);
      setSettings(updated);
      // Appearance takes effect immediately, not just in the database.
      if (section === "appearance") {
        applyAppearance(updated.appearance as AppearanceSettings);
      }
      // Language too: saving General re-renders the whole shell in
      // the chosen language without waiting for a reload.
      if (section === "general") {
        const general = updated.general as { language?: string; currency?: string } | undefined;
        if (general?.language) applyLanguage(general.language);
        if (general?.currency) applyStoreCurrency(general.currency);
      }
      toast.success(t("Settings saved."));
    } catch (saveError) {
      // Surface the API's own message (extractApiError) — a refused
      // security check, like any other save refusal, must tell the
      // admin WHY nothing was saved, not a generic failure line.
      toast.error(extractApiError(saveError));
    } finally {
      setSaving(false);
    }
  };

  // Page Management saves page layout + store-profile fields
  // (header/footer) in one go — one password check, one request.
  const saveSections = async (sections: Record<string, unknown>) => {
    const securityPassword = await securityCheckDialog({
      message: t("Enter your own account password to save these settings."),
    });
    if (!securityPassword) return;
    setSaving(true);
    try {
      const updated = await settingsService.updateSections(
        sections as Parameters<typeof settingsService.updateSections>[0],
        securityPassword,
      );
      setSettings(updated);
      toast.success(t("Settings saved."));
    } catch (saveError) {
      toast.error(extractApiError(saveError));
    } finally {
      setSaving(false);
    }
  };

  const deleteUser = async (id: string) => {
    const confirmed = await confirmDialog({
      title: t("Delete this user?"),
      message: t("It will move to Deleted Items in Settings and can be restored."),
      confirmLabel: t("Delete"),
      variant: "danger",
    });
    if (!confirmed) return;
    // Settings Lock: the deletion is a Settings save — it verifies
    // the admin's own password after the danger confirmation.
    const securityPassword = await securityCheckDialog({
      message: t("Enter your own account password to delete this user."),
      confirmLabel: t("Verify & Delete"),
    });
    if (!securityPassword) return;
    try {
      await settingsService.deleteUser(id, securityPassword);
      setUsers((currentUsers) => currentUsers.filter((user) => user._id !== id));
    } catch (deleteError) {
      toast.error(deleteError instanceof Error ? extractApiError(deleteError) : t("Unable to delete user."));
    }
  };

  // Bulk user delete (select feature): ONE confirm + ONE Settings
  // Lock password check for the whole batch, then the existing
  // per-user delete per account — the per-account guards (ownership,
  // last Super Admin) run server-side per item, and the summary
  // reports honestly how many went and how many were skipped.
  const deleteUsers = async (ids: string[]) => {
    if (!ids.length) return;
    const confirmed = await confirmDialog({
      title: t("Delete {count} users?").replace("{count}", String(ids.length)),
      message: t("They will move to Deleted Items in Settings and can be restored."),
      confirmLabel: t("Delete"),
      variant: "danger",
    });
    if (!confirmed) return;
    const securityPassword = await securityCheckDialog({
      message: t("Enter your own account password to delete these users."),
      confirmLabel: t("Verify & Delete"),
    });
    if (!securityPassword) return;
    const succeededIds: string[] = [];
    let failed = 0;
    for (const id of ids) {
      try {
        // eslint-disable-next-line no-await-in-loop
        await settingsService.deleteUser(id, securityPassword);
        succeededIds.push(id);
      } catch {
        failed += 1;
      }
    }
    if (succeededIds.length) {
      const gone = new Set(succeededIds);
      setUsers((currentUsers) => currentUsers.filter((user) => !gone.has(String(user._id))));
    }
    if (succeededIds.length && !failed) {
      toast.success(
        t("{count} users deleted.").replace("{count}", String(succeededIds.length)),
      );
    } else if (succeededIds.length) {
      toast.success(
        t("{count} deleted, {failed} skipped.")
          .replace("{count}", String(succeededIds.length))
          .replace("{failed}", String(failed)),
      );
    } else {
      toast.error(t("Unable to delete users."));
    }
  };

  const resetUserTwoFactor = async (id: string) => {
    const target = users.find((user) => user._id === id);
    const targetEmail = target?.email || "this user";
    const sessionId = (user as { id?: string } | null)?.id;
    const isSelf =
      Boolean(target) &&
      ((sessionId && String(target?._id) === String(sessionId)) ||
        (user?.email && target?.email === user.email));
    // Deleting your OWN setup gets one extra, explicit warning first
    // (owner's order, 2026-12-08): the Super Admin is the only person
    // who can recover a lost authenticator — including his own — and
    // he walks in knowing a fresh setup waits at his next sign-in
    // while his requirement is on.
    if (isSelf) {
      const warned = await confirmDialog({
        title: t("Delete your OWN two-factor setup?"),
        message: t(
          "This is your own account. Deleting the setup wipes your authenticator and recovery codes for good. While two-factor authentication is required for your account, you must set it up again at your next sign-in — have an authenticator app ready when you do.",
        ),
        confirmLabel: t("Continue"),
        variant: "danger",
      });
      if (!warned) return;
    }
    const confirmed = await confirmDialog({
      title: t("Delete this user's two-factor setup?"),
      message: t(
        "This permanently deletes the authenticator setup and recovery codes for {email} — the fix for a lost phone or a deleted authenticator app. The saved setup cannot be brought back. If two-factor authentication is required for them, they will set it up fresh at their next sign-in.",
      ).replace("{email}", targetEmail),
      confirmLabel: t("Delete 2FA setup"),
      variant: "danger",
    });
    if (!confirmed) return;
    // Settings Lock: the delete is a Settings save — it verifies the
    // admin's own password after the danger confirmation.
    const securityPassword = await securityCheckDialog({
      message: t("Enter your own account password to delete two-factor authentication for this user."),
      confirmLabel: t("Verify & Delete"),
    });
    if (!securityPassword) return;
    try {
      const updated = await settingsService.resetUserTwoFactor(id, securityPassword);
      setUsers((currentUsers) =>
        currentUsers.map((user) => (user._id === id ? { ...user, ...updated } : user)),
      );
      toast.success(t("Two-factor setup deleted for this user."));
    } catch (resetError) {
      toast.error(extractApiError(resetError));
    }
  };

  const createUser = async (values: {
    firstName: string;
    lastName: string;
    email: string;
    password: string;
    confirmPassword?: string;
    role: string;
    isActive: boolean;
  }) => {
    // Settings Lock: creating an account from Users & Roles is a
    // Settings save — verify first; a cancel aborts silently (the
    // panel treats SecurityCheckCancelledError as "stay quiet").
    const securityPassword = await securityCheckDialog({
      message: t("Enter your own account password to create this user."),
    });
    if (!securityPassword) throw new SecurityCheckCancelledError();
    try {
      const created = await settingsService.createUser(values, securityPassword);
      setUsers((currentUsers) => [...currentUsers, created]);
      toast.success(t("User created."));
    } catch (createError) {
      // Rethrow with the API's message so the Add User form can show it
      // in place (e.g. "A user with this email already exists.").
      const apiMessage = (createError as { response?: { data?: { message?: string } } })?.response
        ?.data?.message;
      throw new Error(
        apiMessage
          ? sanitizeApiMessage(apiMessage)
          : createError instanceof Error
            ? sanitizeApiMessage(createError.message)
            : t("Unable to create user."),
      );
    }
  };

  const updateUser = async (id: string, values: UpdateUserValues) => {
    // Settings Lock: same per-save verification as createUser. (A
    // password change inside the edit form keeps its own trio check
    // on top — that flow is unchanged.)
    const securityPassword = await securityCheckDialog({
      message: t("Enter your own account password to save this user."),
    });
    if (!securityPassword) throw new SecurityCheckCancelledError();
    // The Edit User form's 2FA requirement toggle rides THIS save
    // (owner's fix, 2026-12-08): it used to be applied by a second,
    // separate confirm + password sequence that only started after
    // this save had already closed the form with a success toast —
    // cancelling or missing either extra dialog silently dropped
    // the change, so the switch looked saved but never applied. Now
    // the one password already verified for this save also covers
    // the requirement change, applied through its dedicated endpoint
    // immediately after the profile save. The flag itself never
    // rides the profile PUT (the API strips it there).
    const { twoFactorRequired, ...profileValues } = values;
    try {
      const updated = await settingsService.updateUser(id, profileValues, securityPassword);
      setUsers((currentUsers) =>
        currentUsers.map((user) => (user._id === id ? { ...user, ...updated } : user)),
      );
      if (
        twoFactorRequired !== undefined &&
        twoFactorRequired !== (updated.twoFactorRequired !== false)
      ) {
        try {
          const flagged = await settingsService.setUserTwoFactorRequired(
            id,
            twoFactorRequired,
            securityPassword,
          );
          setUsers((currentUsers) =>
            currentUsers.map((user) => (user._id === id ? { ...user, ...flagged } : user)),
          );
        } catch (flagError) {
          // The profile part IS saved — say exactly what failed so
          // the form can show it and the admin can simply save
          // again, instead of the change vanishing silently.
          const flagMessage = (flagError as { response?: { data?: { message?: string } } })
            ?.response?.data?.message;
          throw new Error(
            t(
              "The user was saved, but the two-factor change could not be applied{detail}. Check the Two-Factor Authentication switch and save again.",
            ).replace(
              "{detail}",
              flagMessage ? `: ${sanitizeApiMessage(flagMessage)}` : "",
            ),
          );
        }
      }
      toast.success(t("User updated."));
    } catch (updateError) {
      // Rethrow with the API's message — the panel shows it in place
      // (the Edit User form) or as a toast (inline row changes). The
      // API's own wording explains guard refusals (own role, last
      // Super Admin) better than a generic fallback.
      const apiMessage = (updateError as { response?: { data?: { message?: string } } })?.response
        ?.data?.message;
      throw new Error(
        apiMessage
          ? sanitizeApiMessage(apiMessage)
          : updateError instanceof Error
            ? sanitizeApiMessage(updateError.message)
            : t("Unable to update user."),
      );
    }
  };

  // Roles without Settings view get a clean notice, not a broken page
  // (the settings API answers 403 for them anyway).
  if (isAuthenticated && !canViewSettings) {
    return (
      <main className="bg-[var(--background)] p-3">
        <header className="mb-3 flex w-full items-center justify-between">
          <TopBar
            title={t("Settings")}
            subtitle={t("Manage your store settings and preferences")}
            user={topBarUser}
          />
        </header>
        <PermissionNotice
          section="Settings"
          heading={t("You don't have permission to view Settings")}
        />
      </main>
    );
  }

  // Settings Lock: a role WITH Settings view gets the lock screen
  // until they re-verify their own password — no panel, no settings
  // data (the API refuses the reads too). Precedence is deliberate:
  // no-view → the permission notice above; view + locked → here;
  // view + unlocked → the panels below.
  if (isAuthenticated && locked) {
    return (
      <main className="bg-[var(--background)] p-3">
        <header className="mb-3 flex w-full items-center justify-between">
          <TopBar
            title={t("Settings")}
            subtitle={t("Manage your store settings and preferences")}
            user={topBarUser}
          />
        </header>
        <SettingsLockScreen
          onUnlocked={() => {
            setLocked(false);
            void loadSettings();
          }}
        />
      </main>
    );
  }

  if (loadFailed && !locked) {
    return (
      <main className="bg-[var(--background)] p-3 flex flex-col gap-3">
        <TopBar title={t("Settings")} subtitle={t("Manage your store settings and preferences")} user={topBarUser} />
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-8 text-center flex flex-col items-center gap-3">
          <p className="text-sm font-semibold text-red-500">{t("Settings could not be loaded. Nothing was changed.")}</p>
          <button type="button" onClick={() => void loadSettings()} className="rounded-lg bg-[var(--primary)] px-4 py-2 text-sm font-semibold text-white">{t("Retry")}</button>
        </div>
      </main>
    );
  }

  /* Full Page Theme-Matched Skeleton Component */
  if (loading) {
    return (
      <main className="bg-[var(--background)] p-3 flex flex-col gap-3">
        {/* The same TopBar the loaded page shows — it used to be missing
            here entirely, which is why Settings looked different. */}
        <header className="flex w-full items-center justify-between">
          <TopBar
            title={t("Settings")}
            subtitle={t("Manage your store settings and preferences")}
            user={topBarUser}
          />
        </header>

        <div className="grid grid-row-2 gap-3 flex-1 animate-pulse">
          {/* Navigation Tab Grid Skeleton */}
          <nav className="h-fit rounded-xl border border-[var(--border)] bg-[var(--background)] p-2 flex flex-wrap gap-3">
            {Array.from({ length: 10 }).map((_, index) => (
              <div
                key={index}
                className="h-10 min-w-[clamp(130px,18%,100%)] flex-1 rounded-lg bg-[var(--primary-soft)] border border-[var(--border)]/60"
              />
            ))}
          </nav>

          {/* Full Page Content Panel Skeleton */}
          <section className="min-w-0 rounded-xl border border-[var(--border)] bg-[var(--surface)]/50 p-6 flex flex-col justify-between space-y-8 flex-1">
            <div className="space-y-6">
              {/* Section Header */}
              <div className="space-y-2 border-b border-[var(--border)] pb-5">
                <div className="h-6 w-48 rounded-md bg-[var(--primary-soft)]" />
                <div className="h-4 w-64 rounded-md bg-[var(--primary-soft)] opacity-70" />
              </div>

              {/* Form Input Fields Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {Array.from({ length: 2 }).map((_, index) => (
                  <div key={index} className="space-y-2">
                    <div className="h-4 w-28 rounded bg-[var(--primary-soft)]" />
                    <div className="h-10 w-full rounded-xl bg-[var(--background)] border border-[var(--border)]" />
                  </div>
                ))}
              </div>

              {/* Store Logo & Image Block Skeleton */}
              <div className="space-y-3 pt-2">
                <div className="space-y-2">
                  <div className="h-4 w-32 rounded bg-[var(--primary-soft)]" />
                  <div className="h-10 w-full rounded-xl bg-[var(--background)] border border-[var(--border)]" />
                </div>
                <div className="h-20 w-20 rounded-xl bg-[var(--surface)] border border-[var(--border)]" />
              </div>
            </div>

            {/* Action Save Button Skeleton */}
            <div className="pt-4 border-t border-[var(--border)] flex justify-end">
              <div className="h-10 w-36 rounded-xl bg-[var(--primary)] opacity-40" />
            </div>
          </section>
        </div>
      </main>
    );
  }

  return (
    <main className="bg-[var(--background)] p-3">
      <header className="mb-3 flex w-full items-center justify-between">
        <TopBar
          title={t("Settings")}
          subtitle={t("Manage your store settings and preferences")}
          user={topBarUser}
        />
      </header>

      <div className="grid grid-row-2 gap-3 ">
        <nav aria-label={t("Settings sections")} className="h-fit rounded-xl border border-[var(--border)] bg-[var(--background)] p-2 flex flex-wrap gap-3">
          {visibleMenus.map(({ name, icon: Icon }) => {
            const active = activeMenu === name;
            return (
              <Button
                key={name}
                variant="secondary"
                aria-current={active ? "page" : undefined}
                onClick={() => {
                  setActiveMenu(name);
                }}
                className={`min-w-[clamp(130px,18%,100%)] flex-1 justify-start text-left ${active ? "text-[var(--primary)]!" : ""}`}
              >
                <Icon size={17} className={active ? "text-[var(--primary)]" : "text-[var(--text-muted)]"} />
                <span className="truncate">{t(name)}</span>
              </Button>
            );
          })}
        </nav>

        <section className="min-w-0">
          {activeMenu === "Users & Roles" && !canViewUsers ? (
            <PermissionNotice section="Users & Roles" />
          ) : (
          <SettingsPanel
            activeMenu={activeMenu}
            settings={settings}
            users={users}
            saving={saving}
            onSave={saveSection}
            onSaveSections={saveSections}
            onDeleteUser={(id) => void deleteUser(id)}
            onDeleteUsers={(ids) => void deleteUsers(ids)}
            onUpdateUser={updateUser}
            onCreateUser={createUser}
            onResetUserTwoFactor={(id) => void resetUserTwoFactor(id)}
            onIntegrationsSync={(integrations) =>
              setSettings((current) => ({ ...current, integrations }))
            }
          />
          )}
        </section>
      </div>
    </main>
  );
}