"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Image from "next/image";
import { Check, ChevronDown, Lock, ChevronUp, Copy, Eye, EyeOff, KeyRound, LoaderCircle, Pencil, Play, Plus, RotateCcw, Save, ShieldCheck, ShieldOff, Trash2, Code2 } from "lucide-react";
import ServiceIcon from "@/components/ui/ServiceIcon";
import {
  SERVICE_CATALOGUE,
  categoryById,
  subServiceById,
  type ServiceCategoryDef,
  type SubServiceDef,
} from "@/services/serviceCatalogue";
import Button from "@/components/ui/Button";
import PermissionNotice from "@/components/ui/PermissionNotice";
import { PersonAvatar } from "@/components/ui/PersonAvatar";
import { RowCheckbox } from "@/components/ui/RowCheckbox";
import Select from "@/components/ui/Select";
import { useBackdropClose } from "@/hooks/useBackdropClose";
import { useScrollLock } from "@/hooks/useScrollLock";
import MediaPickerModal from "@/components/models/MediaPickerModal";
import { UserDetailPanel } from "@/components/layout/UserDetailPanel";
import { apiClient, extractApiError, sanitizeApiMessage } from "@/services/api";
import {
  CURRENCY_OPTIONS,
  applyStoreCurrency,
  currencySymbolFor,
} from "@/services/currency";
import { getTimeZoneOptions, resolveTimeZoneValue } from "@/services/timeZones";
import { settingsService } from "@/services/settingsService";
import {
  isSettingsLockedError,
  isUnauthorizedError,
} from "@/services/settingsLock";
import { toast } from "@/components/ui/Toast";
import { useAdminAuth } from "@/services/authContext";
import type {
  DeletedItem,
  PermissionMatrixData,
  RolePermissionsData,
  UpdateUserValues,
  UserActivitySummary,
} from "@/services/settingsService";
import {
  SettingsCard,
  SettingsInput,
  SettingsSaveButton,
  SettingsSectionTitle,
  SettingsSelect,
  SettingsToggle,
} from "./SettingsControls";
import type {
  SettingsDocument,
  SettingsSection,
  SettingsUser,
} from "@/services/settingsService";
import { choiceDialog, confirmDialog } from "@/components/ui/ConfirmDialog";
import DateRangePicker, {
  type DateRange,
  formatRangeDayShort,
  fromIsoDay,
  toIsoDay,
} from "@/components/ui/DateRangePicker";
import {
  securityCheckDialog,
  isSecurityCheckCancelled,
} from "@/components/ui/SecurityCheckDialog";
import { LANGUAGE_OPTIONS, applyLanguage, useLanguage } from "@/services/i18n";
import ThemePalettePicker from "./ThemePalettePicker";
import BackupPanel from "./BackupPanel";
import OrderExpiryPanel from "./OrderExpiryPanel";
import ShippingCentrePanel from "./ShippingCentrePanel";
import PageManagementPanel, { type PageManagementData, type StoreProfileData } from "./PageManagementPanel";
import SystemErrorsPanel from "./SystemErrorsPanel";

type ObjectData = Record<string, unknown>;

/** True when a value is a src next/image can render (absolute URL or
 *  root-relative path) — used to guard live previews of URL fields. */
const isPreviewableImageSrc = (value: string): boolean => {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/")) return true;
  try {
    new URL(trimmed);
    return true;
  } catch {
    return false;
  }
};
type SectionPanelProps<T> = {
  data?: T;
  saving: boolean;
  onSave: (value: T) => void;
};

// Dynamic Zero-Selection Integration Types
type AuthType = "API_KEY" | "BEARER_TOKEN" | "BASIC" | "CUSTOM_HEADER" | "NONE";
type HttpMethod = "GET" | "POST" | "PUT" | "DELETE" | "PATCH";

interface DynamicEndpoint {
  name: string;
  path: string;
  method: HttpMethod;
  defaultHeaders?: Record<string, string>;
  responseMapping?: {
    successField?: string;
    dataField?: string;
    errorField?: string;
  };
}

export type NewUserValues = {
  firstName: string;
  lastName: string;
  email: string;
  password: string;
  /** Add User form only: the typed confirmation. The API rejects a
   *  mismatch and creates nothing. */
  confirmPassword?: string;
  role: string;
  isActive: boolean;
};

export function SettingsPanel({
  activeMenu,
  settings,
  users,
  saving,
  onSave,
  onSaveSections,
  onDeleteUser,
  onDeleteUsers,
  onUpdateUser,
  onCreateUser,
  onResetUserTwoFactor,
  onIntegrationsSync,
}: {
  activeMenu: string;
  settings: SettingsDocument;
  users: SettingsUser[];
  saving: boolean;
  onSave: (section: SettingsSection, value: unknown) => void;
  onSaveSections: (sections: Record<string, unknown>) => void;
  onIntegrationsSync: (integrations: Array<Record<string, unknown>>) => void;
  onDeleteUser: (id: string) => void;
  onDeleteUsers: (ids: string[]) => void;
  onUpdateUser: (id: string, values: UpdateUserValues) => Promise<void>;
  onCreateUser: (values: NewUserValues) => Promise<void>;
  onResetUserTwoFactor: (id: string) => void;
}) {
  const { user } = useAdminAuth();
  const { t } = useLanguage();
  switch (activeMenu) {
    case "General":
      return (
        <GeneralPanel
          data={settings.general}
          saving={saving}
          onSave={(value) => onSave("general", value)}
        />
      );
    case "Store Information":
      return (
        <StorePanel
          data={settings.storeInfo}
          saving={saving}
          onSave={(value) => onSave("storeInfo", value)}
        />
      );
    case "Payment Methods":
      // Payment methods are Super-Admin-only (Ahsan's order): the tab
      // stays visible for every role — shown, never removed — but a
      // non-Super-Admin gets the lock notice instead of the builder:
      // no entry cards, no Add button. There is no payment data on
      // this client to show anyway — the settings API omits payment
      // entries entirely for non-Super-Admin callers, and their saves
      // are refused server-side; this is only the presentation of it.
      if (user?.role !== "Super Admin") {
        return (
          <PermissionNotice
            section="Payment Methods"
            heading={t("Payment methods are managed by Super Admin only")}
            message="Your role ({role}) can't view or change payment methods. Payment gateways and their credentials are managed by a Super Admin only."
          />
        );
      }
      return (
        <div className="space-y-6">
          <ServiceBuilderPanel
            data={settings.integrations}
            categoryIds={["PAYMENT"]}
            title="Payment Methods"
            description="Payment gateways for the store. Pick a gateway and its own credential fields appear — every gateway is saved and tested on its own card, and runs only when it is configured AND its Active toggle is on."
            onSync={onIntegrationsSync}
            prelistBuiltIns
          />
          {/* Unpaid-order expiry (Phase 13): the auto-cancel control
              for abandoned Stripe orders — same Super-Admin-only tab,
              its own card + save under the Settings Lock. */}
          <OrderExpiryPanel
            timeZone={
              typeof settings.general?.timeZone === "string"
                ? settings.general.timeZone
                : undefined
            }
          />
        </div>
      );
    case "Shipping":
      return (
        <div className="space-y-6">
          {/* The Shipping CENTRE: methods & rates, delivery options
              & areas, couriers & automation — one section, one save. */}
          <ShippingCentrePanel
            data={settings.shipping}
            saving={saving}
            onSave={(value) => onSave("shipping", value)}
          />
          {/* Courier/delivery PROVIDER credentials (EasyPost, DHL…)
              stay services below the centre. */}
          <ServiceBuilderPanel
            data={settings.integrations}
            categoryIds={["SHIPPING"]}
            title="Shipping"
            description="Shipping and tracking providers for the store. Pick a provider and its own credential fields appear — every provider is saved and tested on its own card, and runs only when it is configured AND its Active toggle is on."
            onSync={onIntegrationsSync}
          />
        </div>
      );
    case "Notifications":
      return (
        <NotificationsPanel
          data={settings.notifications}
          saving={saving}
          onSave={(value) => onSave("notifications", value)}
        />
      );
    case "Users & Roles":
      return (
        <UsersPanel
          users={users}
          onDeleteUser={onDeleteUser}
          onDeleteUsers={onDeleteUsers}
          onUpdateUser={onUpdateUser}
          onCreateUser={onCreateUser}
          onResetUserTwoFactor={onResetUserTwoFactor}
        />
      );
    case "Deleted Items":
      return (
        <DeletedItemsPanel
          timeZone={
            typeof settings.general?.timeZone === "string"
              ? settings.general.timeZone
              : undefined
          }
        />
      );
    case "Security":
      return <SecurityPanel />;
    case "API / Integrations":
      return (
        <ServiceBuilderPanel
          data={settings.integrations}
          categoryIds={["STORAGE", "EMAIL", "SMS_NOTIFICATION", "AUTH", "ANALYTICS", "MAPS", "CUSTOM"]}
          title="API / Integrations"
          description="The store's platform services — storage, email, SMS, auth, analytics, maps and custom connectors. Payment gateways live in Payment Methods and shipping providers in Shipping. A service runs only when it is configured AND its Active toggle is on."
          onSync={onIntegrationsSync}
        />
      );
    case "Appearance":
      return (
        <AppearancePanel
          data={settings.appearance}
          saving={saving}
          onSave={(value) => onSave("appearance", value)}
        />
      );
    case "Backup & Recovery":
      // Backup & Recovery is Super-Admin-only (Ahsan's order): the
      // tab stays visible for every role — shown, never removed —
      // but a non-Super-Admin gets the lock notice instead of the
      // panel: no backup data, no restore control. The API enforces
      // the same rule server-side (403 before anything is generated
      // or restored), on top of the Settings Lock password check.
      if (user?.role !== "Super Admin") {
        return (
          <PermissionNotice
            section="Backup & Recovery"
            heading={t("Backup and recovery are managed by Super Admin only")}
            message="Your role ({role}) can't create or restore backups. Store backups and recovery are managed by a Super Admin only."
          />
        );
      }
      return (
        <BackupPanel
          timeZone={
            typeof settings.general?.timeZone === "string"
              ? settings.general.timeZone
              : undefined
          }
        />
      );
    case "Page Management":
      return (
        <PageManagementPanel
          data={settings.pageManagement as PageManagementData | undefined}
          general={settings.general as StoreProfileData | undefined}
          saving={saving}
          onSave={(value, profilePatch) =>
            Object.keys(profilePatch).length > 0
              ? onSaveSections({ pageManagement: value, general: profilePatch })
              : onSave("pageManagement", value)
          }
        />
      );
    case "System Errors":
      return <SystemErrorsPanel embedded />;
    default:
      return null;
  }
}

/** URL field for an image that lives in the media library (store logo,
 *  favicon): type/paste a URL by hand, or pick an existing image with the
 *  Select button. A small thumbnail of the current value sits next to the
 *  input. The preview is guarded by isPreviewableImageSrc — rendering a
 *  raw partial value in next/image can throw and unmount the panel. */
function MediaUrlField({
  label,
  value,
  onChange,
  onSelect,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onSelect: () => void;
}) {
  const { t } = useLanguage();
  return (
    <div>
      <span className="mb-2 block text-xs font-medium text-[var(--text-soft)]">{t(label)}</span>
      <div className="flex items-center gap-2">
        {isPreviewableImageSrc(value) && (
          <Image
            src={value}
            alt={t("{label} preview").replace("{label}", t(label))}
            width={40}
            height={40}
            loading="lazy"
            unoptimized
            className="h-10 w-10 shrink-0 rounded-lg border border-[var(--border)] object-contain"
          />
        )}
        <input
          type="text"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          autoComplete="off"
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          className="h-10 min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-sm text-[var(--text)] outline-none transition focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary-light)]"
        />
        <Button
          variant="secondary"
          size="md"
          onClick={onSelect}
          className="h-10 shrink-0 text-xs"
        >
          {t("Select")}
        </Button>
      </div>
    </div>
  );
}

function GeneralPanel({ data, saving, onSave }: SectionPanelProps<ObjectData>) {
  const { t } = useLanguage();
  const formFromData = () => ({
    storeName: String(data?.storeName ?? ""),
    storeTagline: String(data?.storeTagline ?? ""),
    storeEmail: String(data?.storeEmail ?? ""),
    phone: String(data?.phone ?? ""),
    whatsapp: String(data?.whatsapp ?? ""),
    workingHours: String(data?.workingHours ?? ""),
    socialFacebook: String(data?.socialFacebook ?? ""),
    socialInstagram: String(data?.socialInstagram ?? ""),
    socialTiktok: String(data?.socialTiktok ?? ""),
    timeZone: resolveTimeZoneValue(data?.timeZone),
    language: String(data?.language ?? ""),
    currency: data?.currency ? String(data.currency) : "PKR",
    logo: String(data?.logo ?? ""),
    footerText: String(data?.footerText ?? ""),
    favicon: String(data?.favicon ?? ""),
    monthlyTarget: String(data?.monthlyTarget ?? ""),
  });
  const [form, setForm] = useState(formFromData);
  const [pickerTarget, setPickerTarget] = useState<"logo" | "favicon" | null>(null);
  const ratesFromData = (): Array<{ code: string; rate: string }> =>
    Array.isArray(data?.exchangeRates)
      ? (data.exchangeRates as Array<{ code?: unknown; rate?: unknown }>).map((entry) => ({
          code: String(entry.code ?? ""),
          rate: String(entry.rate ?? ""),
        }))
      : [];
  const [exchangeRates, setExchangeRates] = useState(ratesFromData);

  // A save returns the stored document — resync to it (the Shipping
  // Centre's pattern) so server-normalised values (trimmed text,
  // canonical timezone/currency, filtered exchange rates) are what
  // the panel shows, not the pre-save draft.
  useEffect(() => {
    setForm(formFromData());
    setExchangeRates(ratesFromData());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  // The media picker already closes on a backdrop click; Escape closes
  // it too while it is the open popup on this page.
  useEffect(() => {
    if (pickerTarget === null) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPickerTarget(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pickerTarget]);

  return (
    <SettingsCard title={t("General Settings")} description="Basic information about your store">
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <SettingsInput
          label="Store Name"
          value={form.storeName}
          onChange={(event) => setForm({ ...form, storeName: event.target.value })}
        />
        <SettingsInput
          label="Store Tagline"
          value={form.storeTagline}
          onChange={(event) => setForm({ ...form, storeTagline: event.target.value })}
        />
        <SettingsInput
          label="Store Email"
          type="email"
          value={form.storeEmail}
          onChange={(event) => setForm({ ...form, storeEmail: event.target.value })}
        />
        <SettingsInput
          label="Phone Number"
          value={form.phone}
          onChange={(event) => setForm({ ...form, phone: event.target.value })}
        />
        <SettingsInput
          label="WhatsApp Number"
          value={form.whatsapp}
          onChange={(event) => setForm({ ...form, whatsapp: event.target.value })}
        />
        <SettingsInput
          label="Working Hours"
          value={form.workingHours}
          onChange={(event) => setForm({ ...form, workingHours: event.target.value })}
        />
        <SettingsInput
          label="Facebook URL"
          value={form.socialFacebook}
          onChange={(event) => setForm({ ...form, socialFacebook: event.target.value })}
        />
        <SettingsInput
          label="Instagram URL"
          value={form.socialInstagram}
          onChange={(event) => setForm({ ...form, socialInstagram: event.target.value })}
        />
        <SettingsInput
          label="TikTok URL"
          value={form.socialTiktok}
          onChange={(event) => setForm({ ...form, socialTiktok: event.target.value })}
        />
        <SettingsSelect
          label="Time Zone"
          value={form.timeZone}
          options={getTimeZoneOptions()}
          onChange={(timeZone) => setForm({ ...form, timeZone })}
          searchable
          searchPlaceholder="Search time zones..."
        />
        <SettingsSelect
          label="Language"
          value={form.language}
          options={LANGUAGE_OPTIONS}
          onChange={(language) => setForm({ ...form, language })}
        />
        <div>
          <SettingsSelect
            label="Store Currency"
            value={form.currency}
            options={CURRENCY_OPTIONS}
            onChange={(currency) => setForm({ ...form, currency })}
            searchable
            searchPlaceholder="Search currencies..."
          />
          <p className="mt-1.5 text-[11px] text-[var(--text-muted)]">
            {t("Every price and total in the panel is shown in this currency. Amounts are never converted — only the symbol changes.")}
          </p>
        </div>
        <div className="lg:col-span-2">
          <p className="text-sm font-medium text-[var(--text-primary)]">
            {t("Display Currencies (storefront conversion)")}
          </p>
          <p className="mt-1 text-[11px] text-[var(--text-muted)]">
            {t("Shoppers can view prices converted at these rates. Orders always charge in the store currency. Rate = how many units of the display currency equal 1 unit of store currency.")}
          </p>
          <div className="mt-3 space-y-3">
            {exchangeRates.map((entry, index) => (
              <div key={index} className="flex flex-wrap items-end gap-3">
                <div className="min-w-[200px] flex-1">
                  <SettingsSelect
                    label={t("Currency")}
                    value={entry.code}
                    options={CURRENCY_OPTIONS}
                    onChange={(code) =>
                      setExchangeRates((current) =>
                        current.map((row, i) => (i === index ? { ...row, code } : row)),
                      )
                    }
                    searchable
                    searchPlaceholder="Search currencies..."
                  />
                </div>
                <div className="min-w-[160px] flex-1">
                  <SettingsInput
                    label={t("Rate")}
                    type="number"
                    min="0"
                    step="any"
                    placeholder="e.g. 0.0036"
                    value={entry.rate}
                    onChange={(event) =>
                      setExchangeRates((current) =>
                        current.map((row, i) =>
                          i === index ? { ...row, rate: event.target.value } : row,
                        ),
                      )
                    }
                  />
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setExchangeRates((current) => current.filter((_, i) => i !== index))
                  }
                  className="pb-2 text-sm text-[var(--text-muted)] transition hover:text-red-500"
                >
                  {t("Remove")}
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={() =>
                setExchangeRates((current) => [...current, { code: "USD", rate: "" }])
              }
              className="text-sm font-medium text-[var(--primary)]"
            >
              + {t("Add display currency")}
            </button>
          </div>
        </div>
        <MediaUrlField
          label="Store Logo URL"
          value={form.logo}
          onChange={(logo) => setForm({ ...form, logo })}
          onSelect={() => setPickerTarget("logo")}
        />
        <div>
          <SettingsInput
            label={t("Monthly Target (amount {symbol})").replace("{symbol}", currencySymbolFor(form.currency))}
            type="number"
            min="0"
            step="any"
            placeholder="e.g. 5000"
            value={form.monthlyTarget}
            onChange={(event) => setForm({ ...form, monthlyTarget: event.target.value })}
          />
          <p className="mt-1.5 text-[11px] text-[var(--text-muted)]">
            {t("Revenue goal for the current month — shown as the gauge on the dashboard. Leave empty for no target.")}
          </p>
        </div>
        <SettingsInput
          label="Footer About Text"
          value={form.footerText}
          placeholder="Quality products, honest prices and delivery you can track — shop with confidence."
          onChange={(event) => setForm({ ...form, footerText: event.target.value })}
        />
        <MediaUrlField
          label="Favicon URL"
          value={form.favicon}
          onChange={(favicon) => setForm({ ...form, favicon })}
          onSelect={() => setPickerTarget("favicon")}
        />
      </div>
      <SettingsSaveButton
        onSave={() => {
          onSave({
            ...form,
            exchangeRates: exchangeRates
              .filter((entry) => entry.code && Number(entry.rate) > 0)
              .map((entry) => ({ code: entry.code, rate: Number(entry.rate) })),
            monthlyTarget:
              form.monthlyTarget.trim() === ""
                ? 0
                : Number(form.monthlyTarget) || 0,
          });
          // Currency/language apply in saveSection AFTER the save
          // is confirmed — cancelling the password must not leave
          // the panel in an unsaved currency/language.
        }}
        saving={saving}
      />
      <MediaPickerModal
        isOpen={pickerTarget !== null}
        single
        existing={[]}
        maxTotal={1}
        onClose={() => setPickerTarget(null)}
        onConfirm={(picked) => {
          const url = picked[0]?.url;
          if (url && pickerTarget) {
            setForm((current) => ({ ...current, [pickerTarget]: url }));
          }
          setPickerTarget(null);
        }}
      />
    </SettingsCard>
  );
}

function StorePanel({ data, saving, onSave }: SectionPanelProps<ObjectData>) {
  const formFromData = () => {
    const currentAddress = (data?.address ?? {}) as ObjectData;
    return {
    businessName: String(data?.businessName ?? ""),
    businessType: String(data?.businessType ?? ""),
    taxId: String(data?.taxId ?? ""),
    website: String(data?.website ?? ""),
    address: {
      addressLine1: String(currentAddress.addressLine1 ?? ""),
      addressLine2: String(currentAddress.addressLine2 ?? ""),
      city: String(currentAddress.city ?? ""),
      state: String(currentAddress.state ?? ""),
      postalCode: String(currentAddress.postalCode ?? ""),
      country: String(currentAddress.country ?? ""),
    },
    };
  };
  const [form, setForm] = useState(formFromData);
  // Resync to the stored document after a save (see GeneralPanel).
  useEffect(() => {
    setForm(formFromData());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);
  const updateAddress = (field: keyof typeof form.address, value: string) =>
    setForm({ ...form, address: { ...form.address, [field]: value } });

  return (
    <SettingsCard title="Store Information" description="Update your business details and address">
      <SettingsSectionTitle title="Business Details" />
      <div className="mt-4 grid grid-cols-1 gap-5 lg:grid-cols-2">
        <SettingsInput
          label="Business Name"
          value={form.businessName}
          onChange={(event) => setForm({ ...form, businessName: event.target.value })}
        />
        <SettingsSelect
          label="Business Type"
          value={form.businessType}
          options={["Retail Store", "Wholesale", "Marketplace"]}
          onChange={(businessType) => setForm({ ...form, businessType })}
        />
        <SettingsInput
          label="Tax ID / VAT Number"
          value={form.taxId}
          onChange={(event) => setForm({ ...form, taxId: event.target.value })}
        />
        <SettingsInput
          label="Website"
          value={form.website}
          onChange={(event) => setForm({ ...form, website: event.target.value })}
        />
      </div>
      <div className="mt-6 border-t border-[var(--border)] pt-6">
        <SettingsSectionTitle title="Address" />
        <div className="mt-4 grid grid-cols-1 gap-5 lg:grid-cols-2">
          <SettingsInput
            label="Address Line 1"
            value={form.address.addressLine1}
            onChange={(event) => updateAddress("addressLine1", event.target.value)}
          />
          <SettingsInput
            label="Address Line 2"
            value={form.address.addressLine2}
            onChange={(event) => updateAddress("addressLine2", event.target.value)}
          />
          <SettingsInput
            label="City"
            value={form.address.city}
            onChange={(event) => updateAddress("city", event.target.value)}
          />
          <SettingsInput
            label="State / Province"
            value={form.address.state}
            onChange={(event) => updateAddress("state", event.target.value)}
          />
          <SettingsInput
            label="Postal Code"
            value={form.address.postalCode}
            onChange={(event) => updateAddress("postalCode", event.target.value)}
          />
          <SettingsInput
            label="Country"
            value={form.address.country}
            onChange={(event) => updateAddress("country", event.target.value)}
          />
        </div>
      </div>
      <SettingsSaveButton onSave={() => onSave(form)} saving={saving} />
    </SettingsCard>
  );
}

const notificationFields = [
  ["newOrder", "New Order Notifications", "Get notified when a new order is placed"],
  ["lowStock", "Low Stock Alerts", "Get notified when product stock is low"],
  ["customerMessages", "Customer Messages", "Get notified when a customer sends a message"],
  ["marketingUpdates", "Marketing Updates", "Receive store updates and promotions"],
  ["systemNotifications", "System Notifications", "Get notified about system events"],
] as const;

function NotificationsPanel({ data, saving, onSave }: SectionPanelProps<ObjectData>) {
  const { t } = useLanguage();
  const valuesFromData = () =>
    Object.fromEntries(
      notificationFields.map(([key]) => [key, Boolean(data?.[key])]),
    ) as Record<(typeof notificationFields)[number][0], boolean>;
  const [values, setValues] = useState(valuesFromData);
  // Resync to the stored document after a save (see GeneralPanel).
  useEffect(() => {
    setValues(valuesFromData());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  return (
    <SettingsCard title="Notifications" description="Manage notification preferences">
      <div className="space-y-3">
        {notificationFields.map(([key, title, description]) => (
          <div key={key} className="flex items-center justify-between gap-4 rounded-lg border border-[var(--border)] p-4">
            <div>
              <h3 className="text-sm font-medium text-[var(--text)]">{t(title)}</h3>
              <p className="mt-1 text-xs text-[var(--text-muted)]">{t(description)}</p>
            </div>
            <SettingsToggle
              label={title}
              enabled={values[key]}
              onChange={(enabled) => setValues({ ...values, [key]: enabled })}
            />
          </div>
        ))}
      </div>
      <SettingsSaveButton onSave={() => onSave(values)} saving={saving} />
    </SettingsCard>
  );
}

// Staff roles only: the Customer role never appears in this section
// (Users & Roles manages panel accounts; customers live in the
// Customers module). The role itself is untouched in the database and
// in the API — this list only seeds this panel's dropdown fallbacks.
const USER_ROLE_OPTIONS = ["Super Admin", "Admin", "Manager", "Editor", "Support"];

/** Round avatar for the Users & Roles list: the shared PersonAvatar
 *  at this list's 32px size — the saved photo when the user has one,
 *  the initials disc otherwise. */
function UserAvatarTile({ user }: { user: SettingsUser }) {
  const displayName =
    [user.firstName, user.lastName].filter(Boolean).join(" ") || user.name || "Unnamed user";
  return (
    <PersonAvatar
      src={user.avatar}
      name={displayName}
      sizeClass="h-8 w-8"
      textClass="text-[11px]"
    />
  );
}

function UsersPanel({
  users,
  onDeleteUser,
  onDeleteUsers,
  onUpdateUser,
  onCreateUser,
  onResetUserTwoFactor,
}: {
  users: SettingsUser[];
  onDeleteUser: (id: string) => void;
  onDeleteUsers: (ids: string[]) => void;
  onUpdateUser: (id: string, values: UpdateUserValues) => Promise<void>;
  onCreateUser: (values: NewUserValues) => Promise<void>;
  onResetUserTwoFactor: (id: string) => void;
}) {
  const { t } = useLanguage();
  const { user: sessionUser, hasPermission } = useAdminAuth();
  const canCreateUsers =
    typeof hasPermission !== "function" || hasPermission("Users", "create");
  // Ownership rule (Ahsan): a Super Admin may edit/delete ANY account;
  // anyone else may edit/delete ONLY their own. The row actions stay
  // VISIBLE on every row and are disabled where the rule doesn't allow
  // them ("disable karo", not hide) — and role changes are
  // Super-Admin-only everywhere, including your own row. The server
  // enforces all of this too; this is the visual half.
  const isSuperAdmin = sessionUser?.role === "Super Admin";
  const sessionUserId = sessionUser?.id || sessionUser?._id || "";

  // Newest accounts first (Part 4) — this list follows the same
  // default order as every other admin table, so a just-created
  // account lands at the top instead of the end.
  const sortedUsers = useMemo(
    () =>
      [...users].sort(
        (a, b) =>
          new Date(b.createdAt ?? 0).getTime() -
          new Date(a.createdAt ?? 0).getTime(),
      ),
    [users],
  );

  // Select feature: ticked account rows. A row can only be ticked
  // where the ownership rule already allows acting on it (the box
  // renders disabled elsewhere — shown, never removed). The parent
  // runs ONE confirm + ONE Settings Lock password check for the
  // whole batch, then the existing per-user delete per account.
  const [selectedUserIds, setSelectedUserIds] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    setSelectedUserIds((prev) => {
      const live = new Set(users.map((entry) => String(entry._id)));
      const next = new Set([...prev].filter((id) => live.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [users]);
  const toggleUserSelection = (id: string) => {
    setSelectedUserIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const [showAddForm, setShowAddForm] = useState(false);
  const [form, setForm] = useState<NewUserValues>({
    firstName: "",
    lastName: "",
    email: "",
    password: "",
    confirmPassword: "",
    role: "Manager",
    isActive: true,
  });
  const [formError, setFormError] = useState("");
  const [creating, setCreating] = useState(false);

  // Backdrop dismissal (Ahsan's rule: every popup closes on an outside
  // click) — press-starts-and-ends-on-the-overlay pattern; it stays
  // disabled while a create is in flight (same as the Cancel button).
  // The CLICK carries the outside-click draft save (handleAddBackdrop
  // below); Escape keeps the plain cancel.
  const addUserBackdrop = useBackdropClose(
    () => setShowAddForm(false),
    showAddForm && !creating,
    () => void handleAddBackdropSave(),
  );
  // Scroll lock (shared popup rule) while the Add User popup is up.
  useScrollLock(showAddForm);

  // Outside-click draft save (Ahsan's rule, 2026-12-09): a dirty Add
  // User form closed from the backdrop saves the account INACTIVE
  // instead of discarding it — but only when what was typed can form
  // a valid account at all (first name, a valid email, a password of
  // 6+ matching its confirmation — the same bar submitAddForm sets).
  // A pristine form, or one that could never save, simply closes and
  // no broken half-account is ever created. The save rides the
  // ordinary gated path (the Settings Lock password prompt is part of
  // every Settings save); cancelling that prompt leaves the form open
  // and unsaved, exactly like cancelling a normal save.
  const addFormDirty =
    form.firstName !== "" ||
    form.lastName !== "" ||
    form.email !== "" ||
    form.password !== "" ||
    (form.confirmPassword || "") !== "" ||
    form.role !== "Manager" ||
    form.isActive !== true;
  const handleAddBackdropSave = async () => {
    if (!addFormDirty) {
      setShowAddForm(false);
      return;
    }
    const canFormAccount =
      Boolean(form.firstName.trim()) &&
      /^\S+@\S+\.\S+$/.test(form.email.trim()) &&
      form.password.length >= 6 &&
      form.password === (form.confirmPassword || "");
    if (!canFormAccount) {
      setShowAddForm(false);
      return;
    }
    setCreating(true);
    setFormError("");
    try {
      await onCreateUser({
        ...form,
        firstName: form.firstName.trim(),
        lastName: form.lastName.trim(),
        email: form.email.trim(),
        isActive: false,
        role: form.role,
      });
      setShowAddForm(false);
    } catch (createError) {
      // Security-check cancelled: stay open, nothing saved (the same
      // contract as the Create button). A real failure after the
      // password gate (e.g. a duplicate email): close quietly — the
      // click may have been accidental.
      if (!isSecurityCheckCancelled(createError)) {
        setShowAddForm(false);
      }
    } finally {
      setCreating(false);
    }
  };

  const openAddForm = () => {
    setForm({ firstName: "", lastName: "", email: "", password: "", confirmPassword: "", role: "Manager", isActive: true });
    setFormError("");
    setShowAddForm(true);
  };

  const submitAddForm = async () => {
    if (!form.firstName.trim()) {
      setFormError(t("A first name is required."));
      return;
    }
    if (!/^\S+@\S+\.\S+$/.test(form.email.trim())) {
      setFormError(t("Enter a valid email address."));
      return;
    }
    if (form.password.length < 6) {
      setFormError(t("Password must be at least 6 characters."));
      return;
    }
    if (form.password !== (form.confirmPassword || "")) {
      setFormError(t("The password and its confirmation do not match."));
      return;
    }
    setCreating(true);
    setFormError("");
    try {
      await onCreateUser({
        ...form,
        firstName: form.firstName.trim(),
        lastName: form.lastName.trim(),
        email: form.email.trim(),
        // This section creates STAFF accounts only (customers are
        // created in the Customers module). Role assignment stays
        // Super-Admin-only: the selector is disabled for everyone else
        // and the server refuses a staff role from them with the
        // message shown in this form.
        role: form.role,
      });
      setShowAddForm(false);
    } catch (createError) {
      // A cancelled security check is not an error — the form simply
      // stays open, unsaved. Real failures rethrow with the API's
      // message (e.g. duplicate email).
      if (!isSecurityCheckCancelled(createError)) {
        setFormError(createError instanceof Error ? sanitizeApiMessage(createError.message) : t("Unable to create the user."));
      }
    } finally {
      setCreating(false);
    }
  };

  // Role choices for every dropdown in this panel, from ONE source:
  // the roles list of the permissions payload (built-ins + custom
  // roles). Seeded with the built-ins, refreshed on mount, and kept
  // live by the Role Permissions panel below — it reports its freshly
  // loaded roles up (onRolesLoaded), so a role created there appears
  // in these dropdowns immediately, without a reload. Roles held by
  // listed users are merged in as well, so an assigned role always
  // stays selectable.
  const [knownRoles, setKnownRoles] = useState<string[]>(USER_ROLE_OPTIONS);
  useEffect(() => {
    let cancelled = false;
    settingsService
      .getPermissions()
      .then((perms) => {
        if (cancelled) return;
        if (Array.isArray(perms.roles) && perms.roles.length > 0) {
          setKnownRoles(perms.roles);
        }
      })
      .catch(() => {
        /* the built-in list stays as the fallback */
      });
    return () => {
      cancelled = true;
    };
  }, []);
  // "Customer" is filtered out of every role choice in this section —
  // the dropdowns assign STAFF roles only (see USER_ROLE_OPTIONS).
  const selectRoleOptions = Array.from(
    new Set([...knownRoles, ...users.map((user) => user.role || "")]),
  ).filter((role) => role !== "" && role !== "Customer");

  // Inline row changes (role select, status toggle) report failures as
  // a toast — the page rethrows them with the API's message, exactly
  // like the create flow surfaces errors to the Add User form.
  const inlineUpdate = (id: string, values: UpdateUserValues) => {
    void onUpdateUser(id, values).catch((updateError: unknown) => {
      // A cancelled security check saves nothing and says nothing.
      if (isSecurityCheckCancelled(updateError)) return;
      toast.error(
        updateError instanceof Error
          ? sanitizeApiMessage(updateError.message)
          : t("Unable to update user."),
      );
    });
  };

  // ── Edit User ──────────────────────────────────────────────────────
  // Same modal shape as Add User, plus the password fields (Ahsan's
  // order): Current Password → New Password → Confirm New Password.
  // The Current Password field is Super-Admin-only (owner's order,
  // 2026-12-08): other roles never see it, and when it is hidden the
  // save treats a filled New + Confirm pair as a plain admin reset —
  // the request carries the bare new password with neither companion
  // field, the backend's long-standing reset contract, so no
  // validation can demand a value from a field that isn't rendered.
  // For the Super Admin (field shown): all three blank = no password
  // change (the trio is omitted from the request entirely, exactly
  // like the old single blank field). If ANY of the three is filled,
  // ALL three are required, the confirmation must match, and the
  // backend verifies the current password against the edited
  // account's stored hash before saving anything.
  const [editingUser, setEditingUser] = useState<SettingsUser | null>(null);
  const [editForm, setEditForm] = useState<NewUserValues>({
    firstName: "",
    lastName: "",
    email: "",
    password: "",
    role: "Manager",
    isActive: true,
  });
  const [editPasswords, setEditPasswords] = useState({
    currentPassword: "",
    newPassword: "",
    confirmPassword: "",
  });
  // This account's own 2FA requirement (owner's order, 2026-12-08):
  // the toggle lives with the account's data in this form — there is
  // no store-wide switch. It does NOT ride the profile PUT (the API
  // strips it there); when it changed, the page handler applies it
  // through the dedicated endpoint inside the SAME save, with the
  // same Settings Lock password that save already verified.
  const [editTwoFactorRequired, setEditTwoFactorRequired] = useState(true);
  const [editError, setEditError] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);

  // The values the Edit User form opened with — the dirty baseline
  // for the outside-click draft save below (openEditForm fills it).
  const editSnapshotRef = useRef<{
    form: NewUserValues;
    twoFactorRequired: boolean;
  } | null>(null);
  const editFormDirty = (() => {
    const snap = editSnapshotRef.current;
    if (!editingUser || !snap) return false;
    return (
      editForm.firstName !== snap.form.firstName ||
      editForm.lastName !== snap.form.lastName ||
      editForm.email !== snap.form.email ||
      editForm.role !== snap.form.role ||
      editForm.isActive !== snap.form.isActive ||
      editPasswords.currentPassword !== "" ||
      editPasswords.newPassword !== "" ||
      editPasswords.confirmPassword !== "" ||
      editTwoFactorRequired !== snap.twoFactorRequired
    );
  })();

  // Outside-click draft save (Ahsan's rule, 2026-12-09): a dirty Edit
  // User form closed from the backdrop APPLIES its changes with the
  // account switched INACTIVE, through the same gated save as the
  // Save button (the Settings Lock prompt included). The validity bar
  // is submitEditForm's, checked silently: a form that could never
  // save just closes — the click may have been accidental. A real
  // failure after the password gate shows in the form, as a normal
  // save would; cancelling the gate leaves the form open, unsaved.
  const handleEditBackdropSave = async () => {
    if (!editingUser) return;
    if (!editFormDirty) {
      setEditingUser(null);
      return;
    }
    const { currentPassword, newPassword, confirmPassword } = editPasswords;
    const wantsPasswordChange = isSuperAdmin
      ? Boolean(currentPassword || newPassword || confirmPassword)
      : Boolean(newPassword || confirmPassword);
    const valid =
      Boolean(editForm.firstName.trim()) &&
      /^\S+@\S+\.\S+$/.test(editForm.email.trim()) &&
      (!wantsPasswordChange ||
        ((isSuperAdmin ? Boolean(currentPassword) : true) &&
          Boolean(newPassword) &&
          Boolean(confirmPassword) &&
          newPassword.length >= 6 &&
          newPassword === confirmPassword));
    if (!valid) {
      setEditingUser(null);
      return;
    }
    setSavingEdit(true);
    setEditError("");
    try {
      const requirementChanged =
        editTwoFactorRequired !== (editingUser.twoFactorRequired !== false);
      await onUpdateUser(editingUser._id, {
        firstName: editForm.firstName.trim(),
        lastName: editForm.lastName.trim(),
        email: editForm.email.trim(),
        role: editForm.role,
        isActive: false,
        ...(wantsPasswordChange
          ? isSuperAdmin
            ? { password: newPassword, currentPassword, confirmPassword }
            : { password: newPassword }
          : {}),
        ...(requirementChanged ? { twoFactorRequired: editTwoFactorRequired } : {}),
      });
      setEditingUser(null);
    } catch (updateError) {
      if (!isSecurityCheckCancelled(updateError)) {
        setEditError(
          updateError instanceof Error ? sanitizeApiMessage(updateError.message) : t("Unable to update user."),
        );
      }
    } finally {
      setSavingEdit(false);
    }
  };

  const editUserBackdrop = useBackdropClose(
    () => setEditingUser(null),
    Boolean(editingUser) && !savingEdit,
    () => void handleEditBackdropSave(),
  );
  // Scroll lock (shared popup rule) while the Edit User popup is up.
  useScrollLock(Boolean(editingUser));

  const openEditForm = (user: SettingsUser) => {
    const initialForm: NewUserValues = {
      firstName: user.firstName || "",
      lastName: user.lastName || "",
      email: user.email || "",
      password: "",
      // Listed accounts are staff; a missing role falls back to a
      // staff role, never to Customer (not offered in this section).
      role: user.role && user.role !== "Customer" ? user.role : "Manager",
      isActive: user.isActive !== false,
    };
    setEditForm(initialForm);
    setEditPasswords({ currentPassword: "", newPassword: "", confirmPassword: "" });
    // Absent flag = required (the API default for every account).
    setEditTwoFactorRequired(user.twoFactorRequired !== false);
    editSnapshotRef.current = {
      form: initialForm,
      twoFactorRequired: user.twoFactorRequired !== false,
    };
    setEditError("");
    setEditingUser(user);
  };

  const submitEditForm = async () => {
    if (!editingUser) return;
    if (!editForm.firstName.trim()) {
      setEditError(t("A first name is required."));
      return;
    }
    if (!/^\S+@\S+\.\S+$/.test(editForm.email.trim())) {
      setEditError(t("Enter a valid email address."));
      return;
    }
    // Password fields: all blank = no change. For the Super Admin
    // (Current Password shown) any one filled makes all three
    // required; the new password keeps the creation minimum and the
    // confirmation must match it (the backend re-checks both, and
    // verifies the current password, before saving anything). For
    // other roles the Current Password field is not rendered, so
    // only the New + Confirm pair engages the change and the
    // current-password requirement never applies to them.
    const { currentPassword, newPassword, confirmPassword } = editPasswords;
    const wantsPasswordChange = isSuperAdmin
      ? Boolean(currentPassword || newPassword || confirmPassword)
      : Boolean(newPassword || confirmPassword);
    if (wantsPasswordChange) {
      if (isSuperAdmin && !currentPassword) {
        setEditError(t("Enter the current password."));
        return;
      }
      if (!newPassword) {
        setEditError(t("Enter a new password."));
        return;
      }
      if (!confirmPassword) {
        setEditError(t("Confirm the new password."));
        return;
      }
      if (newPassword.length < 6) {
        setEditError(t("Password must be at least 6 characters."));
        return;
      }
      if (newPassword !== confirmPassword) {
        setEditError(t("The new password and its confirmation do not match."));
        return;
      }
    }
    setSavingEdit(true);
    setEditError("");
    try {
      // A flipped 2FA requirement rides THIS save (owner's fix,
      // 2026-12-08): the page handler applies it through the
      // dedicated endpoint with the same per-save password it
      // verifies for the profile — one Save, one password check,
      // no second dialog sequence afterwards. If that application
      // fails, the handler throws and the error shows HERE, in the
      // still-open form, instead of the change vanishing silently.
      const requirementChanged =
        editTwoFactorRequired !== (editingUser.twoFactorRequired !== false);
      await onUpdateUser(editingUser._id, {
        firstName: editForm.firstName.trim(),
        lastName: editForm.lastName.trim(),
        email: editForm.email.trim(),
        role: editForm.role,
        isActive: editForm.isActive,
        ...(wantsPasswordChange
          ? isSuperAdmin
            ? { password: newPassword, currentPassword, confirmPassword }
            : // No Current Password field for other roles: the bare
              // new password alone rides the request (the backend's
              // admin-reset contract — neither companion field is
              // sent, so its trio verification never engages).
              { password: newPassword }
          : {}),
        ...(requirementChanged ? { twoFactorRequired: editTwoFactorRequired } : {}),
      });
      setEditingUser(null);
    } catch (updateError) {
      // A cancelled security check leaves the form open and unsaved,
      // with no error shown.
      if (!isSecurityCheckCancelled(updateError)) {
        setEditError(
          updateError instanceof Error ? sanitizeApiMessage(updateError.message) : t("Unable to update user."),
        );
      }
    } finally {
      setSavingEdit(false);
    }
  };

  // ── User detail popup ──────────────────────────────────────────────
  // Clicking a row opens the User Details popup for that account:
  // display-only — the profile facts from the row itself and the
  // account's recorded work from GET /users/:id/activity (fetched
  // per open — totals plus the latest entries recorded under their
  // name). Changes happen in the Edit User form, not here.
  const [detailUser, setDetailUser] = useState<SettingsUser | null>(null);
  const [detailActivity, setDetailActivity] = useState<UserActivitySummary | null>(null);
  const [detailActivityLoading, setDetailActivityLoading] = useState(false);
  const [detailActivityFailed, setDetailActivityFailed] = useState(false);
  const detailRequestRef = useRef(0);

  const openUserDetail = (user: SettingsUser) => {
    const request = ++detailRequestRef.current;
    setDetailUser(user);
    setDetailActivity(null);
    setDetailActivityFailed(false);
    setDetailActivityLoading(true);
    settingsService
      .getUserActivity(user._id)
      .then((summary) => {
        if (detailRequestRef.current === request) setDetailActivity(summary);
      })
      .catch(() => {
        if (detailRequestRef.current === request) setDetailActivityFailed(true);
      })
      .finally(() => {
        if (detailRequestRef.current === request) setDetailActivityLoading(false);
      });
  };

  const closeUserDetail = () => {
    detailRequestRef.current += 1;
    setDetailUser(null);
  };

  const detailDisplayName = detailUser
    ? [detailUser.firstName, detailUser.lastName].filter(Boolean).join(" ") ||
      detailUser.name ||
      "Unnamed user"
    : "";

  const formatDetailDate = (value?: string | null) =>
    value ? new Date(value).toLocaleDateString() : "—";
  const formatDetailDateTime = (value?: string | null) =>
    value
      ? `${new Date(value).toLocaleDateString()} ${new Date(value).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
      : "—";

  const detailCanAct = detailUser
    ? isSuperAdmin ||
      (Boolean(sessionUserId) && String(sessionUserId) === String(detailUser._id))
    : false;

  // Detail popup actions: the popup itself is display-only (the
  // 2FA settings live in the Edit User form, the permissions in
  // the Role Permissions matrix below) — its only actions close
  // the popup first, then run the page-level edit form or the
  // delete confirm.
  const handleDetailEdit = () => {
    if (!detailUser) return;
    const user = detailUser;
    closeUserDetail();
    openEditForm(user);
  };
  const handleDetailDelete = () => {
    if (!detailUser) return;
    const id = detailUser._id;
    closeUserDetail();
    onDeleteUser(id);
  };

  // The account being edited, read live from the list (not the
  // snapshot the form opened with): after the enrolment removal
  // below runs, the page refreshes the row and the form's 2FA
  // block follows it.
  const editingLiveUser = editingUser
    ? users.find((user) => user._id === editingUser._id) || editingUser
    : null;

  return (
    <>
    <SettingsCard
      title="Users & Roles"
      description="Change a user's role or deactivate an account. Your own role and the last Super Admin are protected."
    >
      {canCreateUsers && (
        <div className="mb-4 flex justify-end">
          <Button variant="primary" icon={Plus} onClick={openAddForm}>
            {t("Add User")}
          </Button>
        </div>
      )}

      {showAddForm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-3"
          {...addUserBackdrop}
        >
          <div className="flex max-h-[calc(100dvh-1.5rem)] w-full max-w-md flex-col overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--background)] shadow-2xl">
            <div className="shrink-0 px-5 pt-5">
              <h3 className="text-base font-semibold text-[var(--text)]">{t("Add User")}</h3>
              <p className="mt-1 text-xs text-[var(--text-muted)]">
                {t("The new account can sign in to the admin panel right away (staff roles) with this email and password.")}
              </p>
            </div>

            <div className="mt-4 min-h-0 flex-1 overflow-y-auto px-5 [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-[var(--primary)]">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <SettingsInput
                label="First Name"
                autoComplete="off"
                value={form.firstName}
                onChange={(event) => setForm({ ...form, firstName: event.target.value })}
              />
              <SettingsInput
                label="Last Name"
                autoComplete="off"
                value={form.lastName}
                onChange={(event) => setForm({ ...form, lastName: event.target.value })}
              />
              <div className="sm:col-span-2">
                <SettingsInput
                  label="Email Address"
                  type="email"
                  autoComplete="off"
                  value={form.email}
                  onChange={(event) => setForm({ ...form, email: event.target.value })}
                />
              </div>
              <div className="sm:col-span-2">
                <SettingsInput
                  label="Password"
                  type="password"
                  autoComplete="new-password"
                  value={form.password}
                  onChange={(event) => setForm({ ...form, password: event.target.value })}
                />
              </div>
              <div className="sm:col-span-2">
                <SettingsInput
                  label="Confirm Password"
                  type="password"
                  autoComplete="new-password"
                  placeholder="Repeat the password"
                  value={form.confirmPassword || ""}
                  onChange={(event) => setForm({ ...form, confirmPassword: event.target.value })}
                />
              </div>
              <div>
                <span className="mb-2 block text-xs font-medium text-[var(--text-soft)]">{t("Role")}</span>
                <Select
                  aria-label={t("Role for the new user")}
                  value={form.role}
                  options={selectRoleOptions.map((role) => ({ label: t(role), value: role }))}
                  onChange={(value) => setForm({ ...form, role: value })}
                  disabled={!isSuperAdmin}
                  variant="outline"
                  fullWidth
                  triggerClassName="h-10 px-3"
                />
              </div>
              <SettingsSelect
                label="Status"
                value={form.isActive ? "active" : "inactive"}
                options={[
                  { label: t("Active"), value: "active" },
                  { label: t("Inactive"), value: "inactive" },
                ]}
                onChange={(value) => setForm({ ...form, isActive: value === "active" })}
              />
            </div>

            {formError && (
              <p className="mt-4 rounded-lg border border-red-300 bg-red-500/10 p-3 text-xs text-red-600" role="alert">
                {formError}
              </p>
            )}

            </div>

            <div className="mt-5 flex shrink-0 justify-end gap-3 px-5 pb-5">
              <Button variant="ghost" onClick={() => setShowAddForm(false)} disabled={creating}>
                {t("Cancel")}
              </Button>
              <Button variant="primary" onClick={() => void submitAddForm()} disabled={creating}>
                {creating ? t("Creating...") : t("Create User")}
              </Button>
            </div>
          </div>
        </div>
      )}

      {editingUser && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-3"
          {...editUserBackdrop}
        >
          {/* Bounded panel: the header and the Cancel/Save footer stay
              pinned and only the fields between them scroll, so the
              whole form is reachable at short viewport heights (the
              popup rule — the page behind stays locked). The Add User
              popup above uses the same structure. */}
          <div className="flex max-h-[calc(100dvh-1.5rem)] w-full max-w-md flex-col overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--background)] shadow-2xl">
            <div className="shrink-0 px-5 pt-5">
              <h3 className="text-base font-semibold text-[var(--text)]">{t("Edit User")}</h3>
              <p className="mt-1 text-xs text-[var(--text-muted)]">
                {t("Update the account's details — set a new password only when it should change.")}
              </p>
            </div>

            <div className="mt-4 min-h-0 flex-1 overflow-y-auto px-5 [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-[var(--primary)]">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <SettingsInput
                label="First Name"
                autoComplete="off"
                value={editForm.firstName}
                onChange={(event) => setEditForm({ ...editForm, firstName: event.target.value })}
              />
              <SettingsInput
                label="Last Name"
                autoComplete="off"
                value={editForm.lastName}
                onChange={(event) => setEditForm({ ...editForm, lastName: event.target.value })}
              />
              <div className="sm:col-span-2">
                <SettingsInput
                  label="Email Address"
                  type="email"
                  autoComplete="off"
                  value={editForm.email}
                  onChange={(event) => setEditForm({ ...editForm, email: event.target.value })}
                />
              </div>
              {/* Current Password — Super Admin only (owner's order,
                  2026-12-08). Other roles never see this field; their
                  password change rides the bare-password reset path
                  in submitEditForm instead. */}
              {isSuperAdmin && (
              <div className="sm:col-span-2">
                <SettingsInput
                  label="Current Password"
                  type="password"
                  // NOT "current-password": this field must hold the
                  // EDITED account's password, and a browser that
                  // helpfully fills the signed-in admin's own saved
                  // password here silently engages the password trio
                  // and refuses the whole save (the 2FA switch
                  // included) — autofill stays off across Settings.
                  autoComplete="off"
                  placeholder="Enter the current password"
                  value={editPasswords.currentPassword}
                  onChange={(event) => setEditPasswords({ ...editPasswords, currentPassword: event.target.value })}
                />
              </div>
              )}
              <div className="sm:col-span-2">
                <SettingsInput
                  label="New Password"
                  type="password"
                  autoComplete="new-password"
                  placeholder="Enter a new password"
                  value={editPasswords.newPassword}
                  onChange={(event) => setEditPasswords({ ...editPasswords, newPassword: event.target.value })}
                />
              </div>
              <div className="sm:col-span-2">
                <SettingsInput
                  label="Confirm New Password"
                  type="password"
                  autoComplete="new-password"
                  placeholder="Repeat the new password"
                  value={editPasswords.confirmPassword}
                  onChange={(event) => setEditPasswords({ ...editPasswords, confirmPassword: event.target.value })}
                />
              </div>
              <div>
                <span className="mb-2 block text-xs font-medium text-[var(--text-soft)]">{t("Role")}</span>
                <Select
                  aria-label={t("Role for the user being edited")}
                  value={editForm.role}
                  options={selectRoleOptions.map((role) => ({ label: t(role), value: role }))}
                  onChange={(value) => setEditForm({ ...editForm, role: value })}
                  disabled={!isSuperAdmin}
                  variant="outline"
                  fullWidth
                  triggerClassName="h-10 px-3"
                />
              </div>
              <SettingsSelect
                label="Status"
                value={editForm.isActive ? "active" : "inactive"}
                options={[
                  { label: t("Active"), value: "active" },
                  { label: t("Inactive"), value: "inactive" },
                ]}
                onChange={(value) => setEditForm({ ...editForm, isActive: value === "active" })}
              />
            </div>

            {/* This account's own 2FA controls (owner's order,
                2026-12-08): every staff account carries its own
                switch, set here with the account's data — there is
                no store-wide switch. Super Admin only (the API
                enforces the same); other roles see it disabled.
                The switch is the TEMPORARY off: flipping it applies
                inside this form's own save, through the dedicated
                endpoint with the same Settings Lock password.
                The DELETE lives in this block too (it used to sit
                in the User Details popup, which is display-only
                now): the page handler runs the confirm + Settings
                Lock password check, then the reset endpoint. Shown
                only where there is an enrolment to delete —
                including your own account: a Super Admin deleting
                his own setup gets one extra warning confirm there,
                because his is the lost-authenticator recovery too. */}
            <div className="mt-4 rounded-lg border border-[var(--border)] p-4">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <h4 className="text-sm font-medium text-[var(--text)]">
                    {t("Two-Factor Authentication")}
                  </h4>
                  <p className="mt-1 text-xs text-[var(--text-muted)]">
                    {editTwoFactorRequired
                      ? t("Required: this user must enter an authenticator code when signing in.")
                      : t("Temporarily off: this user signs in with their password alone. Their authenticator setup is kept — switching this back on restores the code step at once, with no new setup.")}
                    {!isSuperAdmin && <> {t("Only a Super Admin can change this.")}</>}
                  </p>
                </div>
                <span className={isSuperAdmin ? undefined : "pointer-events-none opacity-50"}>
                  <SettingsToggle
                    label="Require 2FA for this user"
                    enabled={editTwoFactorRequired}
                    onChange={setEditTwoFactorRequired}
                  />
                </span>
              </div>
              {editingLiveUser?.twoFactorEnabled && (
                <div className="mt-3.5 border-t border-[var(--border)] pt-3.5">
                  <p className="text-xs text-[var(--text-muted)]">
                    {t("Lost phone or deleted authenticator app? Delete the setup for good.")}
                  </p>
                  <Button
                    className="mt-2.5"
                    variant="secondary"
                    size="sm"
                    icon={ShieldOff}
                    disabled={!isSuperAdmin || savingEdit}
                    onClick={() => onResetUserTwoFactor(editingLiveUser._id)}
                  >
                    {t("Delete 2FA setup for this user")}
                  </Button>
                </div>
              )}
            </div>

            {editError && (
              <p className="mt-4 rounded-lg border border-red-300 bg-red-500/10 p-3 text-xs text-red-600" role="alert">
                {editError}
              </p>
            )}

            </div>

            <div className="mt-5 flex shrink-0 justify-end gap-3 px-5 pb-5">
              <Button variant="ghost" onClick={() => setEditingUser(null)} disabled={savingEdit}>
                {t("Cancel")}
              </Button>
              <Button variant="primary" onClick={() => void submitEditForm()} disabled={savingEdit}>
                {savingEdit ? t("Saving...") : t("Save Changes")}
              </Button>
            </div>
          </div>
        </div>
      )}

      {selectedUserIds.size > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
          <span className="text-xs font-semibold text-[var(--text)]">
            {selectedUserIds.size} {t("Selected")}
          </span>
          <Button
            variant="danger"
            icon={Trash2}
            onClick={() => {
              onDeleteUsers([...selectedUserIds]);
              setSelectedUserIds(new Set());
            }}
          >
            {t("Delete Selected")}
          </Button>
          <Button variant="ghost" onClick={() => setSelectedUserIds(new Set())}>
            {t("Clear Selection")}
          </Button>
        </div>
      )}

      <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
        <table className="w-full min-w-[600px] text-left text-sm">
          <thead className="bg-[var(--surface)] text-xs text-[var(--text-muted)]">
            <tr>
              <th className="px-4 py-3 text-center">
                {(() => {
                  const actionable = sortedUsers.filter(
                    (entry) =>
                      isSuperAdmin ||
                      (Boolean(sessionUserId) && String(sessionUserId) === String(entry._id)),
                  );
                  const checkedCount = actionable.filter((entry) =>
                    selectedUserIds.has(String(entry._id)),
                  ).length;
                  const allChecked =
                    actionable.length > 0 && checkedCount === actionable.length;
                  return (
                    <RowCheckbox
                      checked={allChecked}
                      indeterminate={!allChecked && checkedCount > 0}
                      ariaLabel={t("Select all users")}
                      onChange={() =>
                        setSelectedUserIds(
                          allChecked
                            ? new Set()
                            : new Set(actionable.map((entry) => String(entry._id))),
                        )
                      }
                    />
                  );
                })()}
              </th>
              <th className="px-4 py-3 whitespace-nowrap">{t("Name")}</th>
              <th className="px-4 py-3 whitespace-nowrap text-center">{t("Email")}</th>
              <th className="px-4 py-3 whitespace-nowrap text-center">{t("Role")}</th>
              <th className="px-4 py-3 whitespace-nowrap text-center">{t("Status")}</th>
              <th className="px-4 py-3 text-center whitespace-nowrap">{t("Actions")}</th>
            </tr>
          </thead>
          <tbody>
            {sortedUsers.map((user) => {
              const isOwnRow = Boolean(sessionUserId) && String(sessionUserId) === String(user._id);
              const canActOnRow = isSuperAdmin || isOwnRow;
              return (
              <tr
                key={user._id}
                className="group cursor-pointer border-t border-[var(--border)]"
                onClick={() => openUserDetail(user)}
              >
                {/* The row's own controls stop the click here — only a
                    click elsewhere on the row opens the detail popup. */}
                <td className="px-4 py-3 text-center" onClick={(event) => event.stopPropagation()}>
                  <RowCheckbox
                    checked={selectedUserIds.has(String(user._id))}
                    locked={!canActOnRow}
                    title={
                      canActOnRow
                        ? t("Select user")
                        : t("Only a Super Admin can delete another account")
                    }
                    ariaLabel={t("Select {email}").replace("{email}", user.email)}
                    onChange={() => toggleUserSelection(String(user._id))}
                  />
                </td>
                <td className="px-4 py-3 font-medium text-[var(--text)]">
                  <span className="flex items-center gap-2.5">
                    <UserAvatarTile user={user} />
                    {[user.firstName, user.lastName].filter(Boolean).join(" ") || user.name || "Unnamed user"}
                  </span>
                </td>
                <td className="px-4 py-3 text-[var(--text-soft)] text-center">{user.email}</td>
                <td className="px-4 py-3 text-center" onClick={(event) => event.stopPropagation()}>
                  {/* Role column width is FIXED at the Super Admin
                      dropdown's measured natural width (116.17px) so
                      every row's dropdown is identical instead of
                      sizing to its label (Ahsan's order); a longer
                      custom role name truncates in the trigger. */}
                  <Select
                    aria-label={t("Role for {email}").replace("{email}", user.email)}
                    value={user.role && user.role !== "Customer" ? user.role : "Manager"}
                    disabled={!isSuperAdmin}
                    onChange={(value) => inlineUpdate(user._id, { role: value })}
                    options={selectRoleOptions.map((role) => ({ label: t(role), value: role }))}
                    variant="outline"
                    size="md"
                    className="w-[116.17px]"
                    triggerFullWidth
                  />
                </td>
                <td className="px-4 py-3 text-center" onClick={(event) => event.stopPropagation()}>
                  <button
                    type="button"
                    disabled={!canActOnRow}
                    onClick={() => inlineUpdate(user._id, { isActive: user.isActive === false })}
                    className={`rounded-full px-2.5 py-1 text-[11px] font-semibold disabled:cursor-not-allowed disabled:opacity-60 ${
                      user.isActive === false
                        ? "bg-red-500/10 text-red-500"
                        : "bg-emerald-500/10 text-emerald-600"
                    }`}
                    title={!canActOnRow ? t("Only a Super Admin can delete another account") : user.isActive === false ? t("Reactivate this account") : t("Deactivate this account")}
                  >
                    {!canActOnRow && <Lock className="mr-1 inline h-3 w-3" />}
                    {user.isActive === false ? t("Inactive") : t("Active")}
                  </button>
                </td>
                <td className="px-4 py-3 text-center" onClick={(event) => event.stopPropagation()}>
                  {/* Same row-action rule as the shared resource
                      tables: always visible, muted at rest, full
                      colour on the hovered row. Edit opens the user
                      form (profile + optional password change); the
                      role/status quick edits stay inline. */}
                  <button
                    type="button"
                    aria-label={t("Edit User")}
                    title={canActOnRow ? t("Edit") : t("Only a Super Admin can delete another account")}
                    disabled={!canActOnRow}
                    onClick={() => openEditForm(user)}
                    className="rounded-md p-1.5 text-[var(--text-muted)] transition-colors duration-200 hover:bg-[var(--primary-soft)] hover:text-[var(--primary)] group-hover:text-[var(--primary)] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-[var(--text-muted)]"
                  >
                    {canActOnRow ? <Pencil size={16} /> : <Lock size={16} />}
                  </button>
                  <button
                    type="button"
                    aria-label={t("Delete {email}").replace("{email}", user.email)}
                    title={canActOnRow ? t("Delete") : t("Only a Super Admin can delete another account")}
                    disabled={!canActOnRow}
                    onClick={() => onDeleteUser(user._id)}
                    className="rounded-md p-1.5 text-[var(--text-muted)] transition-colors duration-200 hover:bg-red-500/10 hover:text-red-500 group-hover:text-red-500 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-[var(--text-muted)]"
                  >
                    {canActOnRow ? <Trash2 size={16} /> : <Lock size={16} />}
                  </button>
                </td>
              </tr>
              );
            })}
            {users.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-sm text-[var(--text-muted)]">
                  {t("No users found.")}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </SettingsCard>

    {detailUser && (
      <UserDetailPanel
        user={detailUser}
        displayName={detailDisplayName}
        activity={detailActivity}
        activityLoading={detailActivityLoading}
        activityFailed={detailActivityFailed}
        canAct={detailCanAct}
        onClose={closeUserDetail}
        onEdit={handleDetailEdit}
        onDelete={handleDetailDelete}
        formatDate={formatDetailDate}
        formatDateTime={formatDetailDateTime}
      />
    )}
    <RolePermissionsPanel onRolesLoaded={setKnownRoles} />
    </>
  );
}
const MATRIX_ACTIONS = ["view", "create", "edit", "delete", "export"] as const;

// The Export column is special (Ahsan's rule): the right exists only
// for Super Admin and Admin — the API refuses every other role before
// the matrix is even consulted. For those roles the column therefore
// renders unticked and disabled (visible, never grantable from here);
// the backend also forces any stored tick for them off.
const EXPORT_ROLES = ["Super Admin", "Admin"];

/** Circular tick — the same visual language as the media upload panel:
 *  filled orange with a white check, or a hollow ring. */
function MatrixTick({
  on,
  disabled,
  label,
  onToggle,
}: {
  on: boolean;
  disabled: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
      className={disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer"}
    >
      <span
        className={`flex h-5 w-5 items-center justify-center rounded-full border-2 transition-all ${
          on
            ? "border-[var(--primary)] bg-[var(--primary)] text-white"
            : "border-[var(--text-muted)] bg-transparent text-transparent"
        }`}
      >
        <Check size={12} strokeWidth={4} />
      </span>
    </button>
  );
}

/**
 * Role Permissions matrix editor. The matrix itself lives on the server
 * (GET/PUT /api/permissions); only a Super Admin may change it — everyone
 * else sees it read-only. Super Admin's own row is locked by design: that
 * role always has full access, whatever the matrix says, so the store
 * can never lock its top admin out.
 */
function RolePermissionsPanel({
  onRolesLoaded,
}: {
  /** The Users panel above keeps its role dropdowns on THIS panel's
   *  roles list (one shared source): every load — mount, and the
   *  reload after a role is created — reports the fresh list up, so a
   *  new custom role is selectable in the user rows and the Add/Edit
   *  User modals right away, without a page reload. */
  onRolesLoaded?: (roles: string[]) => void;
}) {
  const { t } = useLanguage();
  const [data, setData] = useState<RolePermissionsData | null>(null);
  const [matrix, setMatrix] = useState<PermissionMatrixData>({});
  const [selectedRole, setSelectedRole] = useState("Admin");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  const loadPermissions = async () => {
    const loaded = await settingsService.getPermissions();
    setData(loaded);
    setMatrix(loaded.matrix);
    if (Array.isArray(loaded.roles) && loaded.roles.length > 0) {
      onRolesLoaded?.(loaded.roles);
    }
    return loaded;
  };

  useEffect(() => {
    let cancelled = false;
    loadPermissions()
      .catch((loadError: unknown) => {
        if (!cancelled) {
          setLoadFailed(true);
          // A 401 belongs to the auth layer (session-expired notice +
          // login popup) — the load-failed note is enough from here.
          if (!isUnauthorizedError(loadError)) {
            toast.error(extractApiError(loadError));
          }
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const canEdit = Boolean(data?.canEdit);
  const roleLocked = selectedRole === "Super Admin";
  const editable = canEdit && !roleLocked;
  // Only custom roles can be deleted — built-ins never get the control.
  const isCustomSelected = Boolean(data?.customRoles?.includes(selectedRole));

  const toggleCell = (module: string, action: string) => {
    if (!editable) return;
    setMatrix((current) => ({
      ...current,
      [selectedRole]: {
        ...current[selectedRole],
        [module]: {
          ...current[selectedRole]?.[module],
          [action]: !current[selectedRole]?.[module]?.[action],
        },
      },
    }));
  };

  const saveMatrix = async () => {
    // Settings Lock: the matrix save verifies the admin's own
    // password first (the API re-verifies it for this save).
    const securityPassword = await securityCheckDialog({
      message: t("Enter your own account password to save the role permissions."),
    });
    if (!securityPassword) return;
    setSaving(true);
    try {
      const saved = await settingsService.updatePermissions(matrix, securityPassword);
      setMatrix(saved);
      toast.success(t("Role permissions saved."));
    } catch (saveError) {
      toast.error(extractApiError(saveError));
    } finally {
      setSaving(false);
    }
  };

  // ── Restore Defaults ───────────────────────────────────────────────
  // Writes the factory matrix back for the BUILT-IN roles through the
  // ordinary permissions save (one write path, same Super-Admin guard
  // on the API). Custom roles ride along untouched: the payload starts
  // from the current matrix and only the default (built-in) rows are
  // laid over it. Confirm first — the house dialog's backdrop/Escape
  // is a cancel and changes nothing.
  const restoreDefaults = async () => {
    if (!data?.defaults) return;
    const confirmed = await confirmDialog({
      title: t("Restore default permissions?"),
      message: t("Every built-in role's permissions will be reset to the factory defaults. Custom roles are not changed."),
      confirmLabel: t("Restore Defaults"),
    });
    if (!confirmed) return;
    // Settings Lock: restoring defaults is the same matrix write —
    // same per-save password verification.
    const securityPassword = await securityCheckDialog({
      message: t("Enter your own account password to restore the default permissions."),
    });
    if (!securityPassword) return;
    setRestoring(true);
    try {
      const payload: PermissionMatrixData = {
        ...matrix,
        ...JSON.parse(JSON.stringify(data.defaults)) as PermissionMatrixData,
      };
      const saved = await settingsService.updatePermissions(payload, securityPassword);
      setMatrix(saved);
      toast.success(t("Role permissions restored to defaults."));
    } catch (restoreError) {
      toast.error(extractApiError(restoreError));
    } finally {
      setRestoring(false);
    }
  };

  // ── Delete Role ────────────────────────────────────────────────────
  // Custom roles only (built-ins never show the control; the API also
  // refuses them with a 400, refuses non-Super-Admins with a 403, and
  // refuses while any user still holds the role — 400 with the count,
  // surfaced here as a toast; nobody is silently reassigned). Confirm
  // first — the house dialog's backdrop/Escape is a cancel and leaves
  // the role untouched. On success the panel reloads, which also
  // pushes the fresh roles list up to the Users panel, so the role
  // vanishes from every role dropdown in place.
  const [deletingRole, setDeletingRole] = useState(false);

  const deleteSelectedRole = async () => {
    if (!data?.customRoles.includes(selectedRole)) return;
    const confirmed = await confirmDialog({
      title: t("Delete this role?"),
      message: t("The role will be removed from the permissions matrix and from every role dropdown. This cannot be undone."),
      confirmLabel: t("Delete Role"),
      variant: "danger",
    });
    if (!confirmed) return;
    // Settings Lock: the role deletion verifies the admin's own
    // password after the danger confirmation.
    const securityPassword = await securityCheckDialog({
      message: t("Enter your own account password to delete this role."),
      confirmLabel: t("Verify & Delete"),
    });
    if (!securityPassword) return;
    setDeletingRole(true);
    try {
      await settingsService.deleteRole(selectedRole, securityPassword);
      setSelectedRole("Admin");
      await loadPermissions();
      toast.success(t("Role deleted."));
    } catch (deleteError) {
      toast.error(extractApiError(deleteError));
    } finally {
      setDeletingRole(false);
    }
  };

  // ── Add Role ───────────────────────────────────────────────────────
  // Super Admin only: the API enforces it (403) and this panel only
  // renders the affordance when `canEdit` says the session is a Super
  // Admin. The same validation runs here first so mistakes are caught
  // in place, mirroring the Add User form's pattern.
  const [showAddRole, setShowAddRole] = useState(false);
  const [roleName, setRoleName] = useState("");
  const [roleError, setRoleError] = useState("");
  const [creatingRole, setCreatingRole] = useState(false);

  const addRoleBackdrop = useBackdropClose(
    () => setShowAddRole(false),
    showAddRole && !creatingRole,
  );
  // Scroll lock (shared popup rule) while the Add Role popup is up.
  useScrollLock(showAddRole);

  const openAddRole = () => {
    setRoleName("");
    setRoleError("");
    setShowAddRole(true);
  };

  const submitAddRole = async () => {
    const name = roleName.trim();
    if (!name) {
      setRoleError(t("A role name is required."));
      return;
    }
    if (name.length < 2 || name.length > 30) {
      setRoleError(t("Role name must be between 2 and 30 characters."));
      return;
    }
    if ((data?.roles || []).some((role) => role.toLowerCase() === name.toLowerCase())) {
      setRoleError(t("A role with this name already exists."));
      return;
    }
    // Settings Lock: creating a role is a Settings save — verify
    // first; a cancel leaves the form open with no error.
    const securityPassword = await securityCheckDialog({
      message: t("Enter your own account password to create this role."),
    });
    if (!securityPassword) return;
    setCreatingRole(true);
    setRoleError("");
    try {
      const created = await settingsService.createRole(name, securityPassword);
      await loadPermissions();
      setSelectedRole(created.role);
      setShowAddRole(false);
      toast.success(t("Role created."));
    } catch (createError) {
      setRoleError(extractApiError(createError));
    } finally {
      setCreatingRole(false);
    }
  };

  return (
    <div className="mt-3">
      <SettingsCard
        title="Role Permissions"
        description="Control what each role can see and do in the admin panel. Changes apply to new sessions right away."
      >
        {loading ? (
          <p className="text-sm text-[var(--text-muted)]">{t("Loading permissions…")}</p>
        ) : loadFailed && !data ? (
          <p className="rounded-lg border border-red-300 bg-red-500/10 p-3 text-xs text-red-600" role="alert">
            {t("Role permissions could not be loaded.")}
          </p>
        ) : data ? (
          <>
            {/* Role selector — a plain tab row: clicking a chip picks
                the role the matrix below edits. Deleting a role is
                the single Delete Role button under the matrix (custom
                roles only); built-ins carry no lock badges here —
                the API still refuses to delete or rename them. The
                Customer chip is NOT shown: this section manages staff
                roles only — the Customer role and its matrix row stay
                in the data (and in the API) untouched. */}
            <div className="mb-4 flex flex-wrap items-center gap-2">
              {data.roles.filter((role) => role !== "Customer").map((role) => (
                <button
                  key={role}
                  type="button"
                  onClick={() => {
                    setSelectedRole(role);
                  }}
                  className={`flex items-center gap-1 rounded-full border px-3 py-1.5 text-xs transition-all ${
                    selectedRole === role
                      ? "border-[var(--primary)] bg-[var(--primary)] font-semibold text-white"
                      : "border-[var(--border)] bg-[var(--surface)] text-[var(--text-soft)]"
                  }`}
                >
                  {t(role)}
                  {selectedRole === role && <Check size={11} strokeWidth={3.5} />}
                </button>
              ))}
              {canEdit && (
                <button
                  type="button"
                  onClick={openAddRole}
                  className="flex items-center gap-1 rounded-full border border-dashed border-[var(--border)] bg-transparent px-3 py-1.5 text-xs text-[var(--text-soft)] transition-all hover:border-[var(--primary)] hover:text-[var(--primary)]"
                >
                  <Plus size={11} strokeWidth={3} />
                  {t("Add Role")}
                </button>
              )}
            </div>

            {roleLocked ? (
              <p className="mb-4 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 text-xs text-[var(--text-soft)]">
                {t("Super Admin always has full access to everything — this row can't be changed, so the store's top admin can never be locked out.")}
              </p>
            ) : !canEdit ? (
              <p className="mb-4 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 text-xs text-[var(--text-soft)]">
                {t("Only a Super Admin can change role permissions. You're viewing them read-only.")}
              </p>
            ) : !EXPORT_ROLES.includes(selectedRole) ? (
              <p className="mb-4 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 text-xs text-[var(--text-soft)]">
                {t("Data export is available to Super Admin and Admin only, so the Export column is off for this role.")}
              </p>
            ) : null}

            <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
              <table className="w-full min-w-[600px] text-left text-sm">
                <thead className="bg-[var(--surface)] text-xs text-[var(--text-muted)]">
                  <tr>
                    <th className="px-4 py-3">{t("Module")}</th>
                    {MATRIX_ACTIONS.map((action) => (
                      <th key={action} className="px-4 py-3 text-center capitalize">
                        {t(action)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.modules.map((module) => (
                    <tr key={module} className="border-t border-[var(--border)]">
                      <td className="px-4 py-2.5 font-medium text-[var(--text)]">
                        {t(module)}
                      </td>
                      {MATRIX_ACTIONS.map((action) => {
                        const supported = (
                          data.moduleActions[module] || []
                        ).includes(action);
                        // Export cells for roles outside EXPORT_ROLES are
                        // display-only: always shown unticked and never
                        // toggleable (see the EXPORT_ROLES note above).
                        const exportLocked =
                          action === "export" &&
                          !EXPORT_ROLES.includes(selectedRole);
                        const on = exportLocked
                          ? false
                          : Boolean(matrix[selectedRole]?.[module]?.[action]);
                        return (
                          <td key={action} className="px-4 py-2.5 text-center">
                            {supported ? (
                              <MatrixTick
                                on={on}
                                disabled={!editable || exportLocked}
                                label={t("{role} can {action} {module}").replace("{role}", t(selectedRole)).replace("{action}", t(action)).replace("{module}", t(module))}
                                onToggle={() => toggleCell(module, action)}
                              />
                            ) : (
                              <span className="text-[var(--text-muted)]">—</span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {canEdit && (
              <div className="mt-4 flex items-center justify-end gap-3">
                {isCustomSelected && (
                  <Button
                    variant="danger"
                    icon={Trash2}
                    className="mr-auto"
                    onClick={() => void deleteSelectedRole()}
                    disabled={saving || restoring || deletingRole}
                  >
                    {deletingRole ? t("Deleting...") : t("Delete Role")}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  icon={RotateCcw}
                  onClick={() => void restoreDefaults()}
                  disabled={saving || restoring || deletingRole}
                >
                  {restoring ? t("Saving...") : t("Restore Defaults")}
                </Button>
                <Button
                  variant="primary"
                  onClick={() => void saveMatrix()}
                  disabled={saving || restoring || deletingRole}
                >
                  {saving ? t("Saving...") : t("Save Permissions")}
                </Button>
              </div>
            )}

            {showAddRole && (
              <div
                className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-3"
                {...addRoleBackdrop}
              >
                <div className="w-full max-w-sm rounded-xl border border-[var(--border)] bg-[var(--background)] p-5 shadow-2xl">
                  <h3 className="text-base font-semibold text-[var(--text)]">{t("Add Role")}</h3>
                  <p className="mt-1 text-xs text-[var(--text-muted)]">
                    {t("A new role starts with no permissions — tick what it may do in the matrix, then save.")}
                  </p>

                  <div className="mt-4">
                    <SettingsInput
                      label="Role Name"
                      autoComplete="off"
                      value={roleName}
                      onChange={(event) => setRoleName(event.target.value)}
                    />
                  </div>

                  {roleError && (
                    <p className="mt-4 rounded-lg border border-red-300 bg-red-500/10 p-3 text-xs text-red-600" role="alert">
                      {roleError}
                    </p>
                  )}

                  <div className="mt-5 flex justify-end gap-3">
                    <Button variant="ghost" onClick={() => setShowAddRole(false)} disabled={creatingRole}>
                      {t("Cancel")}
                    </Button>
                    <Button variant="primary" onClick={() => void submitAddRole()} disabled={creatingRole}>
                      {creatingRole ? t("Creating...") : t("Create Role")}
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </>
        ) : null}
      </SettingsCard>
    </div>
  );
}

/**
 * Two-factor authentication (TOTP) management for the signed-in account.
 * Enrolment is a two-step handshake with the API: setup issues a secret +
 * QR (not yet active), and only a valid code from the authenticator app
 * turns it on — so 2FA can never be enabled by accident or by a hijacked
 * session alone. Disabling likewise requires a current code.
 */
function SecurityPanel() {
  const { t } = useLanguage();
  const { pendingRecoveryCodes, clearPendingRecoveryCodes } = useAdminAuth();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [setupData, setSetupData] = useState<{ secret: string; qrCode: string } | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  // Recovery codes (GAP B): how many unused codes remain, the fresh
  // set shown exactly once after an enrolment / regeneration, and
  // the regenerate form's own fields.
  const [remainingCodes, setRemainingCodes] = useState<number | null>(null);
  const [freshCodes, setFreshCodes] = useState<string[] | null>(null);
  const [regenPassword, setRegenPassword] = useState("");
  const [regenCode, setRegenCode] = useState("");
  const [regenBusy, setRegenBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    apiClient
      .get("/auth/2fa/status")
      .then((res) => {
        if (!cancelled) {
          setEnabled(Boolean(res.data?.enabled));
          if (typeof res.data?.recoveryCodesRemaining === "number") {
            setRemainingCodes(res.data.recoveryCodesRemaining);
          }
        }
      })
      .catch((statusError) => {
        if (!cancelled) {
          setLoadFailed(true);
          // A 401 belongs to the auth layer (session-expired notice +
          // login popup) — no second toast from here.
          if (!isUnauthorizedError(statusError)) {
            toast.error(extractApiError(statusError));
          }
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const startSetup = async () => {
    setBusy(true);
    try {
      const res = await apiClient.post("/auth/2fa/setup", {});
      setSetupData({ secret: res.data.secret, qrCode: res.data.qrCode });
      setCode("");
    } catch (setupError) {
      toast.error(extractApiError(setupError));
    } finally {
      setBusy(false);
    }
  };

  const confirmEnable = async () => {
    setBusy(true);
    try {
      const res = await apiClient.post("/auth/2fa/enable", { code: code.trim() });
      setEnabled(true);
      setSetupData(null);
      setCode("");
      // The enrolment response carries the one-time recovery codes
      // (GAP B) — show them once, below, for saving.
      if (Array.isArray(res.data?.recoveryCodes) && res.data.recoveryCodes.length > 0) {
        setFreshCodes(res.data.recoveryCodes as string[]);
        setRemainingCodes(res.data.recoveryCodes.length);
      }
      toast.success(t("Two-factor authentication is now on. Your next sign-in will ask for a code."));
    } catch (enableError) {
      toast.error(extractApiError(enableError));
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    setBusy(true);
    try {
      await apiClient.post("/auth/2fa/disable", { code: code.trim() });
      setEnabled(false);
      setCode("");
      setRemainingCodes(null);
      setFreshCodes(null);
      toast.success(t("Two-factor authentication has been turned off."));
    } catch (disableError) {
      toast.error(extractApiError(disableError));
    } finally {
      setBusy(false);
    }
  };

  // Regenerating replaces the whole set: every old code dies, the
  // new plain set is shown exactly once (this panel, right here).
  const regenerateCodes = async () => {
    setRegenBusy(true);
    try {
      const res = await apiClient.post("/auth/2fa/recovery-codes", {
        password: regenPassword,
        code: regenCode.trim(),
      });
      if (Array.isArray(res.data?.recoveryCodes)) {
        setFreshCodes(res.data.recoveryCodes as string[]);
        setRemainingCodes(res.data.recoveryCodes.length);
      }
      setRegenPassword("");
      setRegenCode("");
      toast.success(t("New recovery codes generated — save them now, they are shown only once."));
    } catch (regenError) {
      toast.error(extractApiError(regenError));
    } finally {
      setRegenBusy(false);
    }
  };

  const copySecret = async () => {
    if (!setupData) return;
    try {
      await navigator.clipboard.writeText(setupData.secret);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard unavailable — the secret is visible to copy manually */
    }
  };

  const codeInput = (id: string) => (
    <SettingsInput
      label="Authenticator Code"
      inputMode="numeric"
      autoComplete="one-time-code"
      maxLength={6}
      placeholder="123456"
      value={code}
      onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))}
      id={id}
    />
  );

  return (
    <SettingsCard title="Security" description="Authentication controls for your account">
      <div className="rounded-lg border border-[var(--border)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-[var(--primary)]" />
            <div>
              <h3 className="text-sm font-medium text-[var(--text)]">{t("Two-Factor Authentication (2FA)")}</h3>
              <p className="mt-1 max-w-xl text-xs text-[var(--text-muted)]">
                {t("Adds a 6-digit code from an authenticator app (Google Authenticator, Microsoft Authenticator, Authy…) on top of your password when signing in to this panel.")}
              </p>
            </div>
          </div>
          {enabled !== null && (
            <span
              className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                enabled ? "bg-emerald-500/10 text-emerald-600" : "bg-[var(--surface)] text-[var(--text-muted)]"
              }`}
            >
              {enabled ? t("Enabled") : t("Off")}
            </span>
          )}
        </div>

        {enabled === null && !loadFailed && (
          <p className="mt-4 text-sm text-[var(--text-muted)]">{t("Checking your two-factor status…")}</p>
        )}

        {enabled === false && !setupData && (
          <div className="mt-4">
            <Button variant="primary" onClick={() => void startSetup()} disabled={busy}>
              {busy ? t("Preparing...") : t("Enable Two-Factor Authentication")}
            </Button>
          </div>
        )}

        {enabled === false && setupData && (
          <div className="mt-5 space-y-4 border-t border-[var(--border)] pt-5">
            <ol className="list-decimal space-y-1 pl-5 text-xs text-[var(--text-muted)]">
              <li>{t("Open your authenticator app and scan this QR code (or enter the secret manually).")}</li>
              <li>{t("Type the 6-digit code the app shows to confirm and switch 2FA on.")}</li>
            </ol>
            <div className="flex flex-wrap items-start gap-5">
              {/* Server-generated QR for the otpauth:// enrolment URL. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={setupData.qrCode}
                alt={t("Two-factor enrolment QR code")}
                loading="lazy"
                decoding="async"
                width={160}
                height={160}
                className="rounded-lg border border-[var(--border)] bg-white p-1"
              />
              <div className="min-w-56 flex-1">
                <span className="mb-2 block text-xs font-medium text-[var(--text-soft)]">
                  {t("Manual Secret Key")}
                </span>
                <div className="flex items-center gap-2">
                  <code className="flex-1 break-all rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-mono text-xs text-[var(--text)]">
                    {setupData.secret}
                  </code>
                  <Button variant="outline" size="sm" icon={Copy} onClick={() => void copySecret()}>
                    {copied ? t("Copied") : t("Copy")}
                  </Button>
                </div>
                <div className="mt-4 max-w-xs">
                  {codeInput("two-factor-enable-code")}
                </div>
                <div className="mt-4 flex gap-3">
                  <Button
                    variant="primary"
                    onClick={() => void confirmEnable()}
                    disabled={busy || code.length !== 6}
                  >
                    {busy ? t("Confirming...") : t("Confirm & Enable")}
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setSetupData(null);
                      setCode("");
                    }}
                    disabled={busy}
                  >
                    {t("Cancel")}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )}

        {enabled === true && (
          <div className="mt-5 border-t border-[var(--border)] pt-5">
            <p className="text-xs text-[var(--text-muted)]">
              {t("To turn 2FA off, enter a current code from your authenticator app.")}
            </p>
            <div className="mt-3 max-w-xs">{codeInput("two-factor-disable-code")}</div>
            <div className="mt-4">
              <Button variant="danger" onClick={() => void disable()} disabled={busy || code.length !== 6}>
                {busy ? t("Turning off...") : t("Disable Two-Factor Authentication")}
              </Button>
            </div>

            <div className="mt-6 border-t border-[var(--border)] pt-5">
              <div className="flex items-start gap-3">
                <KeyRound className="mt-0.5 h-5 w-5 shrink-0 text-[var(--primary)]" />
                <div>
                  <h4 className="text-sm font-medium text-[var(--text)]">{t("Recovery Codes")}</h4>
                  <p className="mt-1 max-w-xl text-xs text-[var(--text-muted)]">
                    {t("If you lose your phone, a recovery code signs you in instead of the authenticator code. Each code works once.")}
                    {remainingCodes !== null && (
                      <> {t("Unused codes remaining:")} <strong className="text-[var(--text)]">{remainingCodes}</strong></>
                    )}
                  </p>
                </div>
              </div>

              {(freshCodes ?? pendingRecoveryCodes) && (
                <div className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/10 p-4">
                  <p className="text-xs font-medium text-[var(--text)]">
                    {t("Save these recovery codes now — they are shown only once and cannot be viewed again.")}
                  </p>
                  <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
                    {(freshCodes ?? pendingRecoveryCodes ?? []).map((recoveryCode: string) => (
                      <code
                        key={recoveryCode}
                        className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-center font-mono text-xs text-[var(--text)]"
                      >
                        {recoveryCode}
                      </code>
                    ))}
                  </div>
                  <div className="mt-3">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setFreshCodes(null);
                        clearPendingRecoveryCodes();
                      }}
                    >
                      {t("I have saved these codes")}
                    </Button>
                  </div>
                </div>
              )}

              <div className="mt-4 grid max-w-xl gap-3 sm:grid-cols-2">
                <SettingsInput
                  label="Your Password"
                  type="password"
                  autoComplete="current-password"
                  value={regenPassword}
                  onChange={(event) => setRegenPassword(event.target.value)}
                  id="two-factor-regen-password"
                />
                <SettingsInput
                  label="Authenticator Code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="123456"
                  value={regenCode}
                  onChange={(event) => setRegenCode(event.target.value.replace(/\D/g, ""))}
                  id="two-factor-regen-code"
                />
              </div>
              <div className="mt-3">
                <Button
                  variant="outline"
                  onClick={() => void regenerateCodes()}
                  disabled={regenBusy || !regenPassword || regenCode.length !== 6}
                >
                  {regenBusy ? t("Generating...") : t("Generate New Recovery Codes")}
                </Button>
                <p className="mt-2 text-[11px] text-[var(--text-muted)]">
                  {t("Generating a new set makes every old code stop working.")}
                </p>
              </div>
            </div>
          </div>
        )}
      </div>
    </SettingsCard>
  );
}

// ── API / Integrations — catalogue-driven services ───────────────────
// The panel is built on the service catalogue (services/serviceCatalogue
// on the admin, config/services on the backend): pick a Service, then a
// Sub-Service, and the form renders exactly that provider's credential
// fields — every provider has its own set. CUSTOM is the escape hatch:
// an admin-typed base URL, endpoints, and free key-value pairs.
//
// A service is USED only when it is both configured (every field saved)
// and switched ON with its Active toggle — the backend gate
// (config/services/index.js) enforces that for the runner, the media
// path and JWT signing; this panel only edits the stored state.
//
// SECURITY: the settings API never returns a full credential value —
// the backend masks EVERY value server-side (stars + the last 4
// characters) before the response leaves the server, so the full
// value never travels over the wire. The form therefore DISPLAYS the
// masked string it received; on save the backend recognises the mask
// of the stored value and keeps the stored value, while a genuinely
// new typed value replaces it.

const slugifyTitle = (title: string): string =>
  title
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

const MASKED_VALUES_NOTE =
  "Saved values are shown masked — stars plus the last 4 characters only. Leave a field unchanged to keep its saved value; type a new value to replace it.";

interface CustomPairState {
  key: string;
  value: string;
  secret: boolean;
  configured: boolean;
  isActive: boolean;
}

interface ServiceEntryState {
  usageType: string;
  subService: string;
  serviceSlug: string;
  title: string;
  baseUrl: string;
  authType: AuthType;
  authApiKey: string;
  authApiKeyConfigured: boolean;
  authHeaderKey: string;
  authUsername: string;
  authPassword: string;
  authPasswordConfigured: boolean;
  fields: Record<string, string>;
  configuredSecrets: Record<string, boolean>;
  customFields: CustomPairState[];
  endpoints: DynamicEndpoint[];
  isConnected: boolean;
  /** True once the entry exists server-side (loaded or saved) — the
   *  remove button only calls the API for persisted entries. */
  persisted: boolean;
  /** The slug the entry is stored under. A persisted entry's slug is
   *  its identity: it never changes (title edits do NOT regenerate
   *  it), so a per-entry save always updates THAT entry and can never
   *  fork a duplicate under a fresh slug. */
  persistedSlug: string;
  /** Stable client-side identity for the card's open/closed state —
   *  assigned once when the card is created and preserved across
   *  saves, so collapsing never jumps between cards. */
  uiId: string;
  /** Canonical JSON of the entry's comparable state as last loaded
   *  from / saved to the server. The save-guard popup keys off the
   *  form differing from this snapshot. Empty for unsaved entries. */
  savedJson: string;
  /** The entry's full state as last loaded/saved — "Make new one"
   *  reverts the original card's form to this once its edits have
   *  been moved into the clone. Null for unsaved entries. */
  savedState: ServiceEntryState | null;
  /** A pre-listed built-in card (Payment Methods): the card stands
   *  for a catalogue definition that has no stored entry yet. It is
   *  a permanent fixture of the list — while unsaved it offers no
   *  Delete (there is nothing stored to remove); saving it creates
   *  the stored entry, after which it behaves like any other card. */
  builtIn?: boolean;
}

let uiIdCounter = 0;
const nextUiId = (): string => `svc-new-${++uiIdCounter}`;

/** The comparable projection of an entry for the save-guard dirty
 *  check: everything the form can change EXCEPT the Active toggle
 *  (the toggle has its own behaviour and never triggers the popup)
 *  and bookkeeping fields. Credential fields hold their displayed
 *  (masked) strings — an untouched field therefore compares EQUAL to
 *  its snapshot, while any typed change differs. */
const comparableEntryJson = (entry: ServiceEntryState): string =>
  JSON.stringify({
    title: entry.title,
    usageType: entry.usageType,
    subService: entry.subService,
    serviceSlug: entry.serviceSlug,
    baseUrl: entry.baseUrl,
    authType: entry.authType,
    authApiKey: entry.authApiKey,
    authHeaderKey: entry.authHeaderKey,
    authUsername: entry.authUsername,
    authPassword: entry.authPassword,
    fields: Object.fromEntries(
      Object.entries(entry.fields).sort(([a], [b]) => a.localeCompare(b)),
    ),
    customFields: entry.customFields.map((pair) => ({
      key: pair.key,
      value: pair.value,
      secret: pair.secret,
      isActive: pair.isActive,
    })),
    endpoints: entry.endpoints.map((endpoint) => ({
      name: endpoint.name,
      path: endpoint.path,
      method: endpoint.method,
    })),
  });

/** True when a SAVED entry's form differs from its last-saved state. */
const entryIsDirty = (entry: ServiceEntryState): boolean =>
  entry.persisted && entry.savedJson !== "" && comparableEntryJson(entry) !== entry.savedJson;

const entryCategory = (entry: ServiceEntryState): string => {
  const def = subServiceById(entry.subService);
  if (def) {
    // A "custom" sub-service exists in several categories (the Custom
    // category itself, plus Payment and Shipping, where it sits last
    // in the list). Its category is whatever the entry itself stores —
    // a custom payment gateway belongs to PAYMENT, not to CUSTOM.
    if (def.id === "custom" && SERVICE_CATALOGUE.some((category) => category.id === entry.usageType)) {
      return entry.usageType;
    }
    for (const category of SERVICE_CATALOGUE) {
      if (category.subServices.some((sub) => sub.id === def.id)) return category.id;
    }
  }
  if (SERVICE_CATALOGUE.some((category) => category.id === entry.usageType)) return entry.usageType;
  return "CUSTOM";
};

/** A preset entry counts as configured when every field of its
 *  definition holds a value — typed now or already stored (masked). */
const entryConfigured = (entry: ServiceEntryState): boolean => {
  const def = subServiceById(entry.subService);
  if (def && def.id !== "custom") {
    return def.fields
      .filter((field) => field.required)
      .every((field) => (entry.fields[field.key] ?? "") !== "" || entry.configuredSecrets[field.key]);
  }
  return entry.baseUrl.trim() !== "";
};

const entryFromApi = (item: Record<string, unknown>): ServiceEntryState => {
  const auth = (item.authCredentials as Record<string, unknown>) || {};
  const rawFields = (item.fields as Record<string, unknown>) || {};
  const fields: Record<string, string> = {};
  // Every value the API returns is already masked server-side (stars +
  // last 4). The form displays that masked string verbatim — there is
  // no unmasking anywhere on the client. "configured" simply records
  // that a value is stored for the slot.
  const configuredSecrets: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(rawFields)) {
    fields[key] = String(value ?? "");
    if (fields[key] !== "") configuredSecrets[key] = true;
  }
  const apiKeyRaw = String(auth.apiKey ?? "");
  const passwordRaw = String(auth.password ?? "");
  const entry: ServiceEntryState = {
    usageType: String(item.usageType ?? "API"),
    subService: String(item.subService ?? ""),
    serviceSlug: String(item.serviceSlug ?? ""),
    title: String(item.title ?? ""),
    baseUrl: String(item.baseUrl ?? ""),
    authType: (item.authType as AuthType) || "NONE",
    authApiKey: apiKeyRaw,
    authApiKeyConfigured: apiKeyRaw !== "",
    authHeaderKey: String(auth.headerKey ?? "Authorization"),
    authUsername: String(auth.username ?? ""),
    authPassword: passwordRaw,
    authPasswordConfigured: passwordRaw !== "",
    fields,
    configuredSecrets,
    customFields: Array.isArray(item.customFields)
      ? (item.customFields as Array<Record<string, unknown>>).map((pair) => ({
          key: String(pair.key ?? ""),
          value: String(pair.value ?? ""),
          secret: Boolean(pair.secret),
          configured: String(pair.value ?? "") !== "",
          isActive: pair.isActive !== false,
        }))
      : [],
    endpoints: Array.isArray(item.endpoints)
      ? (item.endpoints as DynamicEndpoint[])
      : [{ name: "default", path: "/", method: "POST" }],
    isConnected: item.isConnected === true,
    persisted: true,
    persistedSlug: String(item.serviceSlug ?? ""),
    uiId: `svc-${String(item.serviceSlug ?? "")}`,
    savedJson: "",
    savedState: null,
  };
  // A stored entry that is ON but unconfigured (saved before the
  // toggle rule, or its credentials were cleared) displays OFF —
  // the toggle may only read ON for a configured service. The
  // backend forces the same on the next save.
  entry.isConnected = entry.isConnected && entryConfigured(entry);
  // The freshly loaded state IS the last-saved state — snapshot it so
  // the save-guard dirty check compares later edits against exactly
  // what the server holds.
  entry.savedJson = comparableEntryJson(entry);
  entry.savedState = { ...entry, savedState: null };
  return entry;
};

const entryToApi = (entry: ServiceEntryState): Record<string, unknown> => {
  const def = subServiceById(entry.subService);
  const isPreset = Boolean(def && def.id !== "custom");
  const fields: Record<string, string> = {};
  if (def && isPreset) {
    for (const field of def.fields) fields[field.key] = entry.fields[field.key] ?? "";
  }
  return {
    // Presets take their category from the definition; a "custom"
    // sub-service takes it from the entry itself (its tab) — so a
    // custom gateway saved from the Payment tab stores PAYMENT, and
    // one from the API tab's Custom category stores CUSTOM.
    usageType: isPreset || entry.subService === "custom" ? entryCategory(entry) : entry.usageType,
    subService: entry.subService,
    serviceSlug: entry.serviceSlug,
    title: entry.title,
    baseUrl: isPreset ? "" : entry.baseUrl,
    authType: isPreset ? "NONE" : entry.authType,
    authCredentials: {
      apiKey: entry.authApiKey,
      headerKey: entry.authHeaderKey,
      username: entry.authUsername,
      ["password"]: entry.authPassword,
    },
    fields,
    customFields: isPreset
      ? []
      : entry.customFields.map((pair) => ({ key: pair.key, value: pair.value, secret: pair.secret, isActive: pair.isActive })),
    endpoints: isPreset
      ? (def?.endpoints ?? []).map((endpoint) => ({ ...endpoint }))
      : entry.endpoints,
    webhooks: [],
    isConnected: entry.isConnected,
  };
};

/** The unsaved entry state for a pre-listed built-in card: the same
 *  blank state "Add New Service" builds (same defaults-from-definition
 *  rule as changeService), pre-set to the definition itself — title
 *  and slug are the definition's, so the card reads exactly like the
 *  seeded built-ins on the API / Integrations list (Cloudinary, Store
 *  Session (JWT)). Nothing exists server-side for it: the card's own
 *  Save creates the stored entry through the normal per-entry save,
 *  and until then the backend gate (which reads only stored entries
 *  with credentials) can never offer it at checkout, whatever its
 *  Active toggle says. */
const builtInEntryState = (category: ServiceCategoryDef, sub: SubServiceDef): ServiceEntryState => {
  const fields: Record<string, string> = {};
  for (const field of sub.fields) {
    if (field.default) fields[field.key] = field.default;
  }
  return {
    usageType: category.id,
    subService: sub.id,
    serviceSlug: sub.id,
    title: sub.name,
    baseUrl: "",
    authType: "NONE",
    authApiKey: "",
    authApiKeyConfigured: false,
    authHeaderKey: "Authorization",
    authUsername: "",
    authPassword: "",
    authPasswordConfigured: false,
    fields,
    configuredSecrets: {},
    customFields: [],
    endpoints: [{ name: "default", path: "/", method: "POST" }],
    // Unsaved + unconfigured: the Active toggle starts OFF — it can
    // only turn ON once the service is configured (toggleActive).
    isConnected: false,
    persisted: false,
    persistedSlug: "",
    uiId: nextUiId(),
    savedJson: "",
    savedState: null,
    builtIn: true,
  };
};

/**
 * The service builder — ONE component behind three tabs, all reading
 * and writing the same integrations store through the same gate:
 * API / Integrations (every category except Payment + Shipping),
 * Payment Methods (Payment only) and Shipping (Shipping only).
 *
 * Every entry is managed on its OWN card: its own Save button (a
 * per-entry API write that touches only that entry), its own Test
 * button (saves the entry, then runs it through the backend runner),
 * its own Active toggle and its own remove. ALL feedback — validation
 * problems, save results, test results — goes through the Toast
 * system; this panel renders NO inline alert/banner bars.
 */
/**
 * The Stripe entry's webhook address — read-only. Stripe delivers
 * payment confirmations to this URL; the owner copies it into their
 * Stripe dashboard (Developers → Webhooks) once, and from then on a
 * completed Stripe payment marks its order Paid automatically. The
 * address is derived from the same API base the panel already talks
 * to, so it always points at this store's own backend.
 */
function StripeWebhookUrl() {
  const { t } = useLanguage();
  const [copied, setCopied] = useState(false);
  const base = String(apiClient.defaults.baseURL ?? "").replace(/\/+$/, "");
  const webhookUrl = `${base}/payments/webhook/stripe`;
  const copyUrl = async () => {
    try {
      await navigator.clipboard.writeText(webhookUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard unavailable — the address is visible to copy manually */
    }
  };
  return (
    <div>
      <span className="mb-2 block text-xs font-medium text-[var(--text-soft)]">
        {t("Webhook URL")}
      </span>
      <div className="flex items-center gap-2">
        <code className="flex-1 break-all rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-mono text-xs text-[var(--text)]">
          {webhookUrl}
        </code>
        <Button variant="outline" size="sm" icon={Copy} onClick={() => void copyUrl()}>
          {copied ? t("Copied") : t("Copy")}
        </Button>
      </div>
      <p className="mt-2 text-xs text-[var(--text-muted)]">
        {t("Add this address in your Stripe dashboard under Developers → Webhooks. When a customer pays, Stripe tells this address and the order is marked Paid automatically.")}
      </p>
    </div>
  );
}

function ServiceBuilderPanel({
  data,
  categoryIds,
  title,
  description,
  onSync,
  prelistBuiltIns,
}: {
  data?: Array<Record<string, unknown>>;
  categoryIds: string[];
  title: string;
  description: string;
  onSync: (integrations: Array<Record<string, unknown>>) => void;
  /** Payment Methods (owner's order): list every built-in gateway of
   *  the tab's categories as a card from the start — the way the API /
   *  Integrations list simply shows its services — instead of an
   *  empty panel that waits for "Add New Service". */
  prelistBuiltIns?: boolean;
}) {
  const { t } = useLanguage();
  const allowedCategories = SERVICE_CATALOGUE.filter((category) => categoryIds.includes(category.id));
  // A tab bound to exactly ONE category (Payment Methods, Shipping):
  // the category comes from the tab, so the entry form shows no
  // Service selector — only Sub-Service.
  const fixedCategory = categoryIds.length === 1 ? allowedCategories[0] : undefined;
  const [entries, setEntries] = useState<ServiceEntryState[]>(() => {
    const stored = (data ?? []).map(entryFromApi);
    if (!prelistBuiltIns) return stored;
    // One pre-listed card per built-in definition that has no stored
    // entry yet (matched by sub-service within this tab's categories).
    // A gateway that IS stored keeps its stored entry's card, exactly
    // as before; "custom" is never pre-listed — it stays the
    // Add-New-Service escape hatch for gateways beyond the built-ins.
    const present = new Set(
      stored
        .filter((entry) => categoryIds.includes(entryCategory(entry)))
        .map((entry) => entry.subService),
    );
    const prelisted: ServiceEntryState[] = [];
    for (const category of allowedCategories) {
      for (const sub of category.subServices) {
        if (sub.id === "custom" || present.has(sub.id)) continue;
        prelisted.push(builtInEntryState(category, sub));
      }
    }
    return [...stored, ...prelisted];
  });
  const [busy, setBusy] = useState<Record<number, "save" | "test" | "delete">>({});
  // Collapsible cards: saved entries start CLOSED (a single header
  // bar); only cards whose uiId is in this set render their form.
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(new Set());
  const toggleOpen = (uiId: string) =>
    setOpenIds((current) => {
      const next = new Set(current);
      if (next.has(uiId)) next.delete(uiId);
      else next.add(uiId);
      return next;
    });
  const visible = entries
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => categoryIds.includes(entryCategory(entry)));

  // Singleton sub-services (definition.singleton — e.g. Store Session
  // (JWT)) may exist exactly ONCE: the system reads exactly one entry
  // for them, so once any other card uses one, it is no longer offered
  // as a choice anywhere (picker, defaults, or the save-guard clone).
  const singletonTakenByOther = (subId: string, exceptIndex: number): boolean => {
    if (!subServiceById(subId)?.singleton) return false;
    return entries.some((entry, idx) => idx !== exceptIndex && entry.subService === subId);
  };
  const firstAvailableSub = (
    category: NonNullable<ReturnType<typeof categoryById>>,
    exceptIndex: number,
  ) => category.subServices.find((sub) => !singletonTakenByOther(sub.id, exceptIndex)) ?? category.subServices[0];

  const updateEntry = (index: number, patch: Partial<ServiceEntryState>) =>
    setEntries((current) => current.map((item, itemIndex) => (itemIndex === index ? { ...item, ...patch } : item)));

  const updateField = (index: number, key: string, value: string) =>
    updateEntry(index, { fields: { ...entries[index].fields, [key]: value } });

  /** The Active toggle (Ahsan's rule): ON only for a configured
   *  service. Turning an unconfigured card ON is refused with a
   *  toast and the toggle stays OFF — no state change at all.
   *  Turning OFF is always allowed. The backend enforces the same
   *  rule on save, so a stored entry can never be ON unconfigured. */
  const toggleActive = (index: number, next: boolean) => {
    const item = entries[index];
    if (next && !entryConfigured(item)) {
      const name = subServiceById(item.subService)?.name || item.title || "this";
      toast.error(`Configure this ${name} service`);
      return;
    }
    updateEntry(index, { isConnected: next });
  };

  const changeService = (index: number, categoryId: string) => {
    const category = categoryById(categoryId);
    const firstSub = category ? firstAvailableSub(category, index) : undefined;
    if (!firstSub) return;
    const fields: Record<string, string> = {};
    for (const field of firstSub.fields) {
      if (field.default) fields[field.key] = field.default;
    }
    updateEntry(index, {
      usageType: categoryId,
      subService: firstSub.id,
      fields,
      configuredSecrets: {},
      endpoints: [{ name: "default", path: "/", method: "POST" }],
      // A different service is unconfigured until its own fields
      // are filled — its toggle starts OFF.
      isConnected: false,
    });
  };

  const changeSubService = (index: number, subId: string) => {
    const def = subServiceById(subId);
    if (!def) return;
    const fields: Record<string, string> = {};
    for (const field of def.fields) {
      if (field.default) fields[field.key] = field.default;
    }
    updateEntry(index, { subService: subId, fields, configuredSecrets: {}, isConnected: false });
  };

  const addEndpoint = (index: number) => {
    const updated = [...entries];
    updated[index] = {
      ...updated[index],
      endpoints: [...updated[index].endpoints, { name: "", path: "/", method: "POST" }],
    };
    setEntries(updated);
  };

  const updateEndpoint = (index: number, endpointIndex: number, patch: Partial<DynamicEndpoint>) => {
    const updated = [...entries];
    const endpoints = [...updated[index].endpoints];
    endpoints[endpointIndex] = { ...endpoints[endpointIndex], ...patch };
    updated[index] = { ...updated[index], endpoints };
    setEntries(updated);
  };

  const removeEndpoint = (index: number, endpointIndex: number) => {
    const updated = [...entries];
    updated[index] = {
      ...updated[index],
      endpoints: updated[index].endpoints.filter((_, idx) => idx !== endpointIndex),
    };
    setEntries(updated);
  };

  const addPair = (index: number) =>
    updateEntry(index, {
      customFields: [...entries[index].customFields, { key: "", value: "", secret: false, configured: false, isActive: true }],
    });

  const updatePair = (index: number, pairIndex: number, patch: Partial<CustomPairState>) => {
    const customFields = [...entries[index].customFields];
    customFields[pairIndex] = { ...customFields[pairIndex], ...patch };
    updateEntry(index, { customFields });
  };

  const removePair = (index: number, pairIndex: number) =>
    updateEntry(index, {
      customFields: entries[index].customFields.filter((_, idx) => idx !== pairIndex),
    });

  /** One entry's problems, worded for a toast (never an inline bar). */
  const validateEntry = (item: ServiceEntryState): string => {
    const label = item.title || t("This service");
    if (!item.title.trim()) return t("A service title is required before saving.");
    if (!item.serviceSlug.trim()) return t("{label}: a unique service slug is required.").replace("{label}", label);
    if (entries.some((other) => other !== item && other.serviceSlug.trim() === item.serviceSlug.trim())) {
      return t("{label}: the slug \"{slug}\" is already used by another service — slugs must be unique.").replace("{label}", label).replace("{slug}", item.serviceSlug);
    }
    const def = subServiceById(item.subService);
    if (def?.singleton && entries.some((other) => other !== item && other.subService === item.subService)) {
      return t("{label}: {name} is a single-configuration service — only one entry can exist.").replace("{label}", label).replace("{name}", def.name);
    }
    const isPreset = Boolean(def && def.id !== "custom");
    // Plan/limit fields are optional information, never a save
    // requirement — an entry may save unconfigured (toggle OFF).
    if (!isPreset) {
      if (!item.baseUrl.trim()) return t("{label}: a base API URL is required for custom services.").replace("{label}", label);
      for (const endpoint of item.endpoints) {
        if (!endpoint.name.trim()) return t("{label}: every endpoint needs an action name.").replace("{label}", label);
        if (!endpoint.path.trim()) return t("{label}: every endpoint needs a path.").replace("{label}", label);
      }
      for (const pair of item.customFields) {
        if (!pair.key.trim() && pair.value.trim()) return t("{label}: every key-value pair needs a key.").replace("{label}", label);
      }
    }
    return "";
  };

  const saveEntry = async (index: number): Promise<boolean> => {
    const item = entries[index];
    const problem = validateEntry(item);
    if (problem) {
      toast.error(problem);
      return false;
    }
    // Settings Lock: every entry save verifies the admin's own
    // password for that save. (Test is not a save — it runs the
    // form's unsaved values and asks for nothing.)
    const securityPassword = await securityCheckDialog({
      message: t("Enter your own account password to save this service."),
    });
    if (!securityPassword) return false;
    setBusy((current) => ({ ...current, [index]: "save" }));
    try {
      const result = await settingsService.saveIntegration(
        entryToApi(item),
        item.persisted ? item.persistedSlug : undefined,
        securityPassword,
      );
      if (result.integration) {
        const saved = entryFromApi(result.integration);
        // The card keeps its client identity (and open/closed state)
        // across the save — only its data is refreshed.
        saved.uiId = item.uiId;
        setEntries((current) => current.map((entry, idx) => (idx === index ? saved : entry)));
      } else {
        updateEntry(index, {
          persisted: true,
          persistedSlug: item.serviceSlug,
          savedJson: comparableEntryJson(item),
          savedState: { ...item, savedState: null },
        });
      }
      onSync(result.integrations);
      toast.success(t("{title} saved.").replace("{title}", item.title));
      return true;
    } catch (saveError) {
      toast.error(extractApiError(saveError));
      return false;
    } finally {
      setBusy((current) => {
        const next = { ...current };
        delete next[index];
        return next;
      });
    }
  };

  /** "Make new one" from the save-guard popup: a NEW entry is created
   *  from the form's CURRENT state (the saved data plus the pending
   *  edits); the original entry is not written at all. The clone goes
   *  through the normal create path under a fresh unique slug, and
   *  the payload names the source via `cloneFromSlug` so the backend
   *  resolves the clone's masked values against the SOURCE's stored
   *  values — the clone is stored with the real credentials and the
   *  original stays byte-identical. */
  const makeNewEntry = async (index: number): Promise<boolean> => {
    const item = entries[index];
    const usedSlugs = new Set(entries.map((entry) => entry.serviceSlug.trim()));
    let suffix = 2;
    let cloneSlug = `${item.persistedSlug}-${suffix}`;
    while (usedSlugs.has(cloneSlug)) {
      suffix += 1;
      cloneSlug = `${item.persistedSlug}-${suffix}`;
    }
    const clone: ServiceEntryState = {
      ...item,
      serviceSlug: cloneSlug,
      persisted: false,
      persistedSlug: "",
      uiId: nextUiId(),
      savedJson: "",
      savedState: null,
    };
    const problem = validateEntry(clone);
    if (problem) {
      toast.error(problem);
      return false;
    }
    // Settings Lock: the clone is a save like any other — same
    // per-save password verification.
    const securityPassword = await securityCheckDialog({
      message: t("Enter your own account password to save this service."),
    });
    if (!securityPassword) return false;
    setBusy((current) => ({ ...current, [index]: "save" }));
    try {
      const payload = { ...entryToApi(clone), cloneFromSlug: item.persistedSlug };
      const result = await settingsService.saveIntegration(payload, undefined, securityPassword);
      if (result.integration) {
        const savedClone = entryFromApi(result.integration);
        savedClone.uiId = clone.uiId;
        setEntries((current) => {
          // The edits now live in the clone — the original card's
          // form reverts to its last-saved state (its saved data was
          // never written), keeping its uiId and open state.
          const reverted = current.map((entry, idx) =>
            idx === index && entry.savedState
              ? { ...entry.savedState, uiId: entry.uiId, savedState: entry.savedState }
              : entry,
          );
          return [...reverted, savedClone];
        });
        // The clone opens; the original keeps its own open state.
        setOpenIds((current) => new Set(current).add(clone.uiId));
      }
      onSync(result.integrations);
      toast.success(t("{title} saved.").replace("{title}", clone.title));
      return true;
    } catch (saveError) {
      toast.error(extractApiError(saveError));
      return false;
    } finally {
      setBusy((current) => {
        const next = { ...current };
        delete next[index];
        return next;
      });
    }
  };

  /** The Save button's guard (Ahsan's order): saving a CHANGED entry
   *  that is already configured first asks — Cancel (keep editing,
   *  nothing saved), "Change this one" (save onto this entry), or
   *  "Make new one" (clone the form into a new entry). An unchanged
   *  saved entry and a brand-new entry save directly, no popup. The
   *  Test button and the Active toggle never pass through here. */
  const handleSaveClick = async (index: number) => {
    const item = entries[index];
    if (!entryIsDirty(item)) {
      await saveEntry(index);
      return;
    }
    const problem = validateEntry(item);
    if (problem) {
      toast.error(problem);
      return;
    }
    // Singleton sub-services (e.g. Store Session (JWT)) can never be
    // cloned — a second entry could never be used — so the guard asks
    // only "Change this one" vs Cancel, with no "Make new one".
    if (subServiceById(item.subService)?.singleton) {
      const confirmed = await confirmDialog({
        title: t("Already configured"),
        message: t("{title} is already configured. This service can only have one configuration — changing this one replaces the saved configuration everywhere it is used.").replace("{title}", item.title),
        confirmLabel: t("Change this one"),
        cancelLabel: t("Cancel"),
      });
      if (confirmed) await saveEntry(index);
      return;
    }
    const choice = await choiceDialog({
      title: t("Already configured"),
      message: t("{title} is already configured. It's better to create a new one — changing this one replaces the saved configuration everywhere it is used.").replace("{title}", item.title),
      confirmLabel: t("Change this one"),
      altLabel: t("Make new one"),
      cancelLabel: t("Cancel"),
    });
    if (choice === "confirm") await saveEntry(index);
    else if (choice === "alt") await makeNewEntry(index);
  };

  // Test runs the form's CURRENT (unsaved) values through the
  // backend runner — Test never saves: the form values travel with
  // the request and the runner merges them over the stored entry.
  // Where the provider's API reports its plan, the result carries
  // plan details and the entry's EMPTY plan fields fill from them
  // (form state only — values the admin already typed are kept).
  // The outcome is a toast.
  const testEntry = async (index: number) => {
    const item = entries[index];
    const def = subServiceById(item.subService);
    const isPreset = Boolean(def && def.id !== "custom");
    const endpointName = isPreset ? (def?.endpoints[0]?.name ?? "config") : item.endpoints[0]?.name;
    if (!endpointName) {
      toast.error(t("{title}: add an endpoint before testing.").replace("{title}", item.title || t("This service")));
      return;
    }
    setBusy((current) => ({ ...current, [index]: "test" }));
    try {
      const result = isPreset
        ? await settingsService.executeIntegration(item.serviceSlug, endpointName, {}, {}, {
            values: item.fields,
            subService: item.subService,
          })
        : await settingsService.executeIntegration(item.serviceSlug, endpointName, {}, {}, {
            entry: entryToApi(item) as unknown as Record<string, unknown>,
          });
      // Toast rule (Ahsan's order): a toast carries ONLY the main
      // point — provider name + status. The runner's raw result
      // object never reaches the toast string; it is used here only
      // for the plan-fill below.
      toast.success(t("{title}: connection works").replace("{title}", item.title));
      if (result.planDetails && def) {
        let filledAny = false;
        const nextFields = { ...item.fields };
        for (const field of def.fields) {
          if (!field.plan) continue;
          const value = result.planDetails[field.key];
          if (value && !(nextFields[field.key] ?? "").trim()) {
            nextFields[field.key] = value;
            filledAny = true;
          }
        }
        if (filledAny) {
          updateEntry(index, { fields: nextFields });
          toast.success(t("{title}: plan details filled in").replace("{title}", item.title));
        }
      }
    } catch {
      // Status-only rule (Ahsan's order): a failed test shows ONE
      // simple line — never the provider's reason, the runner's
      // detail, or a raw error body.
      toast.error(t("{title}: connection failed").replace("{title}", item.title || t("This service")));
    } finally {
      setBusy((current) => {
        const next = { ...current };
        delete next[index];
        return next;
      });
    }
  };

  const removeEntry = async (index: number) => {
    const item = entries[index];
    if (!item.persisted) {
      setEntries((current) => current.filter((_, idx) => idx !== index));
      return;
    }
    const confirmed = await confirmDialog({
      title: t("Remove {title}?").replace("{title}", item.title || t("this service")),
      message: t("It will move to Deleted Items in Settings and can be restored."),
      confirmLabel: t("Remove"),
      variant: "danger",
    });
    if (!confirmed) return;
    // Settings Lock: removing a saved entry is a Settings save —
    // verify after the danger confirmation.
    const securityPassword = await securityCheckDialog({
      message: t("Enter your own account password to remove this service."),
      confirmLabel: t("Verify & Remove"),
    });
    if (!securityPassword) return;
    setBusy((current) => ({ ...current, [index]: "delete" }));
    try {
      const result = await settingsService.deleteIntegration(item.serviceSlug, securityPassword);
      setEntries((current) => current.filter((_, idx) => idx !== index));
      onSync(result.integrations);
      toast.success(t("{title} removed.").replace("{title}", item.title));
    } catch (removeError) {
      toast.error(extractApiError(removeError));
    } finally {
      setBusy((current) => {
        const next = { ...current };
        delete next[index];
        return next;
      });
    }
  };

  const addEntry = () => {
    const base: ServiceEntryState = {
      usageType: "CUSTOM",
      subService: "custom",
      serviceSlug: "",
      title: "",
      baseUrl: "",
      authType: "NONE",
      authApiKey: "",
      authApiKeyConfigured: false,
      authHeaderKey: "Authorization",
      authUsername: "",
      authPassword: "",
      authPasswordConfigured: false,
      fields: {},
      configuredSecrets: {},
      customFields: [],
      endpoints: [{ name: "default", path: "/", method: "POST" }],
      // A new service starts OFF until it is configured (and saved
      // in that state) — see toggleActive.
      isConnected: false,
      persisted: false,
      persistedSlug: "",
      uiId: nextUiId(),
      savedJson: "",
      savedState: null,
    };
    let fresh = base;
    if (!categoryIds.includes("CUSTOM") && allowedCategories.length > 0) {
      const firstCategory = allowedCategories[0];
      const firstSub = firstAvailableSub(firstCategory, -1);
      const fields: Record<string, string> = {};
      if (firstSub) {
        for (const field of firstSub.fields) {
          if (field.default) fields[field.key] = field.default;
        }
      }
      fresh = {
        ...base,
        usageType: firstCategory.id,
        subService: firstSub?.id ?? "custom",
        fields,
      };
    }
    setEntries([...entries, fresh]);
    // A newly added (unsaved) card starts OPEN.
    setOpenIds((current) => new Set(current).add(fresh.uiId));
  };

  return (
    <SettingsCard title={t(title)} description={description}>
      <div className="space-y-6">
        {visible.map(({ entry: item, index }) => {
          const def = subServiceById(item.subService);
          const isPreset = Boolean(def && def.id !== "custom");
          const category = entryCategory(item);
          const categoryDef = categoryById(category);
          const configured = entryConfigured(item);
          const entryBusy = busy[index];
          const isOpen = openIds.has(item.uiId);
          return (
            <div key={index} className={`rounded-xl border border-[var(--border)] bg-[var(--surface)]/30 ${isOpen ? "p-5 space-y-4" : "px-5 py-4"}`}>
              <div className={`flex items-center justify-between ${isOpen ? "border-b border-[var(--border)] pb-3" : ""}`}>
                <div className="flex items-center gap-2">
                  <ServiceIcon subService={item.subService} className="h-4 w-4 shrink-0 text-[var(--primary)]" />
                  <span className="font-semibold text-sm text-[var(--text)]">
                    {item.title || t("New Service")}
                  </span>
                  <span className="ml-2 rounded-md bg-[var(--primary-light)]/20 px-2 py-0.5 text-xs text-[var(--primary)] border border-[var(--primary)]/30 font-medium">
                    {def ? def.name : item.usageType}
                  </span>
                  <span
                    className={`rounded-md px-2 py-0.5 text-xs border font-medium ${
                      configured
                        ? "bg-green-500/10 text-green-700 border-green-500/40"
                        : "bg-[var(--surface)] text-[var(--text-muted)] border-[var(--border)]"
                    }`}
                  >
                    {configured ? t("Configured") : t("Not configured")}
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-xs text-[var(--text-muted)]">{t("Active")}</span>
                  <SettingsToggle
                    label="Active"
                    enabled={item.isConnected}
                    onChange={(isConnected) => toggleActive(index, isConnected)}
                  />
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={isOpen ? ChevronUp : ChevronDown}
                    title={isOpen ? t("Collapse") : t("Expand")}
                    aria-label={isOpen ? t("Collapse") : t("Expand")}
                    aria-expanded={isOpen}
                    onClick={() => toggleOpen(item.uiId)}
                  />
                </div>
              </div>

              {isOpen && (
              <>

              {/* Title / (Service) / Slug / Sub-Service. In the
                  single-category tabs (Payment Methods, Shipping) the
                  category is fixed by the tab itself, so there is NO
                  Service dropdown — the form goes Title → Slug →
                  Sub-Service (Ahsan's order). The API / Integrations
                  tab spans categories and keeps both selectors. The
                  saved entry still stores the tab's category: it is
                  derived from the chosen sub-service's definition. */}
              <div className={`grid grid-cols-1 gap-4 ${fixedCategory ? "md:grid-cols-3" : "md:grid-cols-4"}`}>
                <SettingsInput
                  label="Service Title"
                  placeholder="e.g. My Cloudinary Storage"
                  value={item.title}
                  onChange={(e) => {
                    const title = e.target.value;
                    const slugEdited =
                      item.serviceSlug.trim() !== "" &&
                      item.serviceSlug !== slugifyTitle(item.title);
                    updateEntry(index, {
                      title,
                      // The slug auto-derives from the title only
                      // while the entry is NEW. Once saved, the slug
                      // is the entry's identity and never regenerates
                      // — a rename updates the same entry.
                      ...(slugEdited || item.persisted ? {} : { serviceSlug: slugifyTitle(title) }),
                    });
                  }}
                />
                {!fixedCategory && (
                  <SettingsSelect
                    label="Service"
                    value={category}
                    options={allowedCategories.map((c) => ({ label: t(c.label), value: c.id }))}
                    onChange={(value) => changeService(index, value)}
                  />
                )}
                <SettingsInput
                  label="Service Slug (Unique)"
                  placeholder="e.g. my-service"
                  value={item.serviceSlug}
                  disabled={item.persisted}
                  title={item.persisted ? t("The slug is this service's identity — it is set when the service is first saved and does not change.") : undefined}
                  onChange={(e) => updateEntry(index, { serviceSlug: e.target.value })}
                />
                <SettingsSelect
                  label="Sub-Service"
                  value={item.subService || "custom"}
                  options={(categoryDef?.subServices ?? [])
                    .filter((sub) => sub.id === item.subService || !singletonTakenByOther(sub.id, index))
                    .map((sub) => ({ label: sub.name, value: sub.id }))}
                  onChange={(value) => changeSubService(index, value)}
                />
              </div>

              <p className="text-xs text-[var(--text-muted)]">{t(MASKED_VALUES_NOTE)}</p>

              {isPreset && def ? (
                <>
                  <p className="text-xs text-[var(--text-muted)]">
                    {def.hasFixedBase
                      ? t("Calls go to {name}'s fixed API address with exactly these saved credentials — there is no URL to type, so this service can only ever talk to {name}.").replaceAll("{name}", def.name)
                      : t("{name} has no HTTP API base of its own — these saved values are what the store uses for it.").replace("{name}", def.name)}
                  </p>
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-3 bg-[var(--background)] p-3 rounded-lg border border-[var(--border)]">
                    {def.fields.map((field) =>
                      field.type === "select" ? (
                        <SettingsSelect
                          key={field.key}
                          label={field.label}
                          value={item.fields[field.key] ?? field.default ?? ""}
                          options={(() => {
                            // A saved entry's value arrives MASKED from
                            // the API (stars + last 4), which matches no
                            // option — surface the mask itself as the
                            // current selection so it displays instead
                            // of a blank; picking a real option replaces
                            // it, leaving it submits the mask and the
                            // backend keeps the stored value.
                            const opts = field.options ?? [];
                            const current = item.fields[field.key] ?? field.default ?? "";
                            const base = opts.map((option) => ({ label: t(option), value: option }));
                            return current && !opts.includes(current)
                              ? [{ label: current, value: current }, ...base]
                              : base;
                          })()}
                          onChange={(value) => updateField(index, field.key, value)}
                        />
                      ) : (
                        <SettingsInput
                          key={field.key}
                          label={field.label}
                          // Always a text input: credential values are
                          // displayed MASKED (stars + last 4), and a
                          // number input cannot render the mask.
                          type={field.secret ? "password" : "text"}
                          inputMode={field.type === "number" ? "numeric" : undefined}
                          value={item.fields[field.key] ?? ""}
                          placeholder={field.placeholder}
                          autoComplete={field.secret ? "new-password" : "off"}
                          onChange={(e) => updateField(index, field.key, e.target.value)}
                        />
                      ),
                    )}
                  </div>
                  {item.subService === "stripe" && <StripeWebhookUrl />}
                </>
              ) : (
                <>
                  {/* Custom / generic connector: admin-typed base URL,
                      generic auth, endpoints and key-value pairs. */}
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <SettingsInput
                      label="Base API URL"
                      placeholder="https://api.example.com"
                      value={item.baseUrl}
                      onChange={(e) => updateEntry(index, { baseUrl: e.target.value })}
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-4 md:grid-cols-3 bg-[var(--background)] p-3 rounded-lg border border-[var(--border)]">
                    <SettingsSelect
                      label="Auth Type"
                      value={item.authType}
                      options={["NONE", "API_KEY", "BEARER_TOKEN", "BASIC", "CUSTOM_HEADER"]}
                      onChange={(authType) => updateEntry(index, { authType: authType as AuthType })}
                    />
                    {item.authType === "API_KEY" && (
                      <>
                        <SettingsInput
                          label="Header Name"
                          placeholder="X-API-Key"
                          value={item.authHeaderKey}
                          onChange={(e) => updateEntry(index, { authHeaderKey: e.target.value })}
                        />
                        <SettingsInput
                          label="API Key"
                          type="password"
                          value={item.authApiKey}
                          placeholder="Paste the API key — shown masked after saving"
                          onChange={(e) => updateEntry(index, { authApiKey: e.target.value })}
                        />
                      </>
                    )}
                    {item.authType === "BEARER_TOKEN" && (
                      <SettingsInput
                        label="Bearer Token"
                        type="password"
                        value={item.authApiKey}
                        placeholder="Paste the token — shown masked after saving"
                        onChange={(e) => updateEntry(index, { authApiKey: e.target.value })}
                      />
                    )}
                    {item.authType === "BASIC" && (
                      <>
                        <SettingsInput
                          label="Username"
                          placeholder="e.g. mail@yourdomain.com"
                          value={item.authUsername}
                          onChange={(e) => updateEntry(index, { authUsername: e.target.value })}
                        />
                        <SettingsInput
                          label="Password"
                          type="password"
                          value={item.authPassword}
                          placeholder="Paste the password — shown masked after saving"
                          onChange={(e) => updateEntry(index, { authPassword: e.target.value })}
                        />
                      </>
                    )}
                    {item.authType === "CUSTOM_HEADER" && (
                      <>
                        <SettingsInput
                          label="Header Name"
                          placeholder="X-Custom-Auth"
                          value={item.authHeaderKey}
                          onChange={(e) => updateEntry(index, { authHeaderKey: e.target.value })}
                        />
                        <SettingsInput
                          label="Header Value"
                          type="password"
                          value={item.authApiKey}
                          placeholder="Paste the header value — shown masked after saving"
                          onChange={(e) => updateEntry(index, { authApiKey: e.target.value })}
                        />
                      </>
                    )}
                  </div>

                  {/* Key-value pairs — the Custom service's own fields.
                      Each pair has a Secret TOGGLE (its value is then
                      masked on read) and its own ON/OFF toggle: an
                      OFF pair stays saved but is never used. */}
                  <div className="pt-2">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-semibold text-[var(--text-soft)] flex items-center gap-1">
                        <KeyRound className="h-3.5 w-3.5" /> {t("Key-Value Pairs")}
                      </span>
                      <Button variant="outline" size="sm" icon={Plus} onClick={() => addPair(index)}>
                        {t("Add Pair")}
                      </Button>
                    </div>
                    {item.customFields.length === 0 && (
                      <p className="text-xs text-[var(--text-muted)]">
                        {t("No key-value pairs yet — add the fields this service needs. Toggle a pair Secret to keep its value masked, and OFF to keep it saved but unused.")}
                      </p>
                    )}
                    <div className="space-y-2">
                      {item.customFields.map((pair, pairIdx) => (
                        <div key={pairIdx} className="grid grid-cols-1 md:grid-cols-[1fr_1fr_auto_auto_auto] gap-2 items-end bg-[var(--background)] p-3 rounded-md border border-[var(--border)]">
                          <SettingsInput
                            label="Key"
                            placeholder="Key (e.g. region)"
                            value={pair.key}
                            onChange={(e) => updatePair(index, pairIdx, { key: e.target.value })}
                          />
                          <SettingsInput
                            label="Value"
                            type={pair.secret ? "password" : "text"}
                            value={pair.value}
                            placeholder="Value (e.g. eu)"
                            onChange={(e) => updatePair(index, pairIdx, { value: e.target.value })}
                          />
                          <div className="flex flex-col items-center gap-1 pb-1">
                            <span className="text-[10px] font-medium text-[var(--text-muted)]">{t("Secret")}</span>
                            <SettingsToggle
                              label={t("Pair {name} secret").replace("{name}", String(pair.key || pairIdx))}
                              enabled={pair.secret}
                              onChange={(secret) => updatePair(index, pairIdx, { secret })}
                            />
                          </div>
                          <div className="flex flex-col items-center gap-1 pb-1">
                            <span className="text-[10px] font-medium text-[var(--text-muted)]">{t("On")}</span>
                            <SettingsToggle
                              label={t("Pair {name} active").replace("{name}", String(pair.key || pairIdx))}
                              enabled={pair.isActive}
                              onChange={(isActive) => updatePair(index, pairIdx, { isActive })}
                            />
                          </div>
                          <div className="flex justify-end pb-1">
                            <Button variant="danger" size="sm" icon={Trash2} onClick={() => removePair(index, pairIdx)} />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Endpoints */}
                  <div className="pt-2">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-semibold text-[var(--text-soft)] flex items-center gap-1">
                        <Code2 className="h-3.5 w-3.5" /> {t("Service Endpoints")}
                      </span>
                      <Button variant="outline" size="sm" icon={Plus} onClick={() => addEndpoint(index)}>
                        {t("Add Endpoint")}
                      </Button>
                    </div>
                    <div className="space-y-2">
                      {item.endpoints.map((ep, epIdx) => (
                        <div key={epIdx} className="grid grid-cols-1 md:grid-cols-4 gap-2 items-end bg-[var(--background)] p-3 rounded-md border border-[var(--border)]">
                          <SettingsInput
                            label="Action Name"
                            placeholder="e.g. upload / send_sms"
                            value={ep.name}
                            onChange={(e) => updateEndpoint(index, epIdx, { name: e.target.value })}
                          />
                          <SettingsInput
                            label="Path"
                            placeholder="/v1/send"
                            value={ep.path}
                            onChange={(e) => updateEndpoint(index, epIdx, { path: e.target.value })}
                          />
                          <SettingsSelect
                            label="HTTP Method"
                            value={ep.method}
                            options={["GET", "POST", "PUT", "DELETE", "PATCH"]}
                            onChange={(method) => updateEndpoint(index, epIdx, { method: method as HttpMethod })}
                          />
                          <div className="flex justify-end gap-2 pb-1">
                            <Button variant="danger" size="sm" icon={Trash2} onClick={() => removeEndpoint(index, epIdx)} />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {/* Per-entry actions: Delete on the LEFT of the row
                  (it moved out of the header — the header now carries
                  the open/close chevron instead), THIS entry's own
                  Test + Save on the right. */}
              <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] pt-4">
                {/* A pre-listed built-in that was never saved has no
                    stored entry to remove — the card is a fixture of
                    the list, so it offers no Delete until it is saved
                    (the empty span keeps the row's layout). */}
                {item.builtIn && !item.persisted ? (
                  <span />
                ) : (
                  <Button
                    variant="danger"
                    size="sm"
                    icon={Trash2}
                    title={t("Remove service")}
                    aria-label={t("Remove service")}
                    disabled={entryBusy === "delete"}
                    onClick={() => void removeEntry(index)}
                  >
                    {t("Delete")}
                  </Button>
                )}
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    onClick={() => void testEntry(index)}
                    disabled={entryBusy !== undefined}
                    icon={entryBusy === "test" ? LoaderCircle : Play}
                  >
                    {entryBusy === "test" ? t("Testing…") : t("Test")}
                  </Button>
                  <Button
                    onClick={() => void handleSaveClick(index)}
                    disabled={entryBusy !== undefined}
                    icon={entryBusy === "save" ? LoaderCircle : Save}
                  >
                    {entryBusy === "save" ? t("Saving...") : t("Save")}
                  </Button>
                </div>
              </div>
              </>
              )}
            </div>
          );
        })}

        {visible.length === 0 && (
          <p className="text-sm text-[var(--text-muted)]">{t("No services configured yet — add the first one below.")}</p>
        )}

        <Button variant="outline" icon={Plus} onClick={addEntry}>
          {t("Add New Service")}
        </Button>
      </div>
    </SettingsCard>
  );
}

function AppearancePanel({ data, saving, onSave }: SectionPanelProps<ObjectData>) {
  const { t } = useLanguage();
  const formFromData = () => ({
    theme: String(data?.theme ?? "Light"),
    compactSidebar: Boolean(data?.compactSidebar),
    showBreadcrumbs: data?.showBreadcrumbs !== false,
    enableAnimations: data?.enableAnimations !== false,
  });
  const [form, setForm] = useState(formFromData);
  // Resync to the stored document after a save (see GeneralPanel).
  useEffect(() => {
    setForm(formFromData());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const setBoolean = (
    key: "compactSidebar" | "showBreadcrumbs" | "enableAnimations",
    value: boolean,
  ) => setForm({ ...form, [key]: value });

  const handleSave = () => {
    // The theme palette is NOT part of this form: the picker below
    // persists it through its own Apply → Keep flow, and the backend
    // merge leaves the stored palette untouched by this save.
    onSave(form);
  };

  return (
    <SettingsCard title="Appearance" description="Customize saved dashboard preferences">
      <SettingsSelect
        label="Theme"
        value={form.theme}
        options={["Light", "Dark", "System"]}
        onChange={(theme) => setForm({ ...form, theme })}
      />
      <div className="mt-5">
        <ThemePalettePicker data={data} />
      </div>
      <div className="mt-5 space-y-3">
        {(
          [
            ["compactSidebar", "Compact Sidebar", "Use a smaller navigation sidebar"],
            ["showBreadcrumbs", "Show Page Breadcrumbs", "Display breadcrumbs at the top of pages"],
            ["enableAnimations", "Animations", "Enable interface animations"],
          ] as const
        ).map(([key, title, description]) => (
          <div key={key} className="flex items-center justify-between gap-4 rounded-lg border border-[var(--border)] p-4">
            <div>
              <h3 className="text-sm font-medium text-[var(--text)]">{t(title)}</h3>
              <p className="mt-1 text-xs text-[var(--text-muted)]">{t(description)}</p>
            </div>
            <SettingsToggle
              label={title}
              enabled={form[key]}
              onChange={(enabled) => setBoolean(key, enabled)}
            />
          </div>
        ))}
      </div>
      <SettingsSaveButton onSave={handleSave} saving={saving} />
    </SettingsCard>
  );
}
// ── Deleted Items ───────────────────────────────────────────────────
// The home of every soft delete in the admin (Ahsan's order): records
// deleted from any module — and removed integration entries — wait
// here with who deleted them and when (store timezone). Restore
// sends a record back exactly as it was; Delete Permanently is the
// real removal. Both actions are Settings writes, so each runs the
// Settings Lock security check after its confirmation, and the API
// additionally requires the item's own module Delete permission —
// the buttons below only mirror that gate for display.
const DELETED_MODULE_OPTIONS = [
  { value: "all", label: "All Modules" },
  { value: "products", label: "Products" },
  { value: "orders", label: "Orders" },
  { value: "customers", label: "Customers" },
  { value: "users", label: "Users" },
  { value: "categories", label: "Categories" },
  { value: "brands", label: "Brands" },
  { value: "coupons", label: "Coupons" },
  { value: "media", label: "Media" },
  { value: "reviews", label: "Reviews" },
  { value: "integrations", label: "Integrations" },
];

const DELETED_MODULE_PERMISSIONS: Record<string, string> = {
  products: "Products",
  orders: "Orders",
  customers: "Customers",
  users: "Users",
  categories: "Categories",
  brands: "Brands",
  coupons: "Coupons",
  media: "Media",
  reviews: "Reviews",
  integrations: "Settings",
};

function DeletedItemsPanel({ timeZone }: { timeZone?: string }) {
  const { t } = useLanguage();
  const { hasPermission } = useAdminAuth();
  const [items, setItems] = useState<DeletedItem[]>([]);
  const [moduleFilter, setModuleFilter] = useState("all");
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  // By-Date filter (Ahsan's order — the same pattern as every list
  // page): presets in a dropdown (All Dates · Last 7/30/90 Days ·
  // Custom), Custom opens the shared DateRangePicker. The range
  // tests each item's DELETED-AT day with day boundaries in the
  // STORE timezone — the same days the rows display below
  // (formatDeletedAt renders in the store timezone too). The module
  // filter narrows the fetch; the date range filters the fetched
  // list on top, so the two combine.
  const [datePreset, setDatePreset] = useState<string>("all");
  const [dateRange, setDateRange] = useState<DateRange | null>(null);
  const [datePickerOpen, setDatePickerOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadFailed(false);
    settingsService
      .getDeletedItems(moduleFilter === "all" ? undefined : moduleFilter)
      .then((data) => {
        if (!cancelled) setItems(data);
      })
      .catch((loadError: unknown) => {
        if (cancelled) return;
        // A refused fetch is NOT an empty trash: mark the load failed
        // so the empty state below can never render for it. The locked
        // refusal stays silent (the page is switching to the lock
        // screen — the api layer broadcast it) and a 401 stays silent
        // (the auth layer owns the session-expired path).
        setLoadFailed(true);
        if (!isSettingsLockedError(loadError) && !isUnauthorizedError(loadError)) {
          toast.error(extractApiError(loadError));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [moduleFilter]);

  const formatDeletedAt = (value: string) => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "—";
    try {
      return new Intl.DateTimeFormat("en-GB", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        ...(timeZone ? { timeZone } : {}),
      }).format(date);
    } catch {
      return date.toLocaleString();
    }
  };

  // The calendar day (yyyy-mm-dd) a moment falls on IN THE STORE
  // TIMEZONE — Intl does the zone math; without a configured zone
  // (or an unknown one) it falls back to the picker's own local day.
  const isoDayInStoreTz = (d: Date): string => {
    if (!timeZone) return toIsoDay(d);
    try {
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).formatToParts(d);
      const part = (type: string) =>
        parts.find((p) => p.type === type)?.value || "";
      const year = part("year");
      const month = part("month");
      const day = part("day");
      if (year && month && day) return `${year}-${month}-${day}`;
    } catch {
      // Unknown zone name — fall through to the local day.
    }
    return toIsoDay(d);
  };

  // "Last N Days" = today − (N−1) days through today, inclusive, in
  // store-timezone days — the same window the list pages apply.
  const presetRange = (days: number): DateRange => {
    const to = isoDayInStoreTz(new Date());
    const fromDate = fromIsoDay(to) ?? new Date();
    fromDate.setDate(fromDate.getDate() - (days - 1));
    return { from: toIsoDay(fromDate), to };
  };

  // Mirrors FilterBar exactly: a preset applies at once, "All Dates"
  // clears the range, "Custom" never switches by itself — it opens
  // the shared DateRangePicker and only its Apply commits.
  const handleDatePresetChange = (value: string) => {
    if (value === "custom") {
      setDatePickerOpen(true);
      return;
    }
    if (value === "all") {
      setDatePreset("all");
      setDateRange(null);
      return;
    }
    setDatePreset(value);
    setDateRange(presetRange(Number(value)));
  };

  // The date range applied on top of the fetched (module-filtered)
  // list: an item stays when its deleted-at day, in the store
  // timezone, falls inside [from, to] inclusive. An item with no
  // readable date cannot be inside a range, so it drops out while a
  // range is applied — the same rule as the list pages.
  const visibleItems = dateRange
    ? items.filter((item) => {
        const deleted = new Date(item.deletedAt);
        if (Number.isNaN(deleted.getTime())) return false;
        const day = isoDayInStoreTz(deleted);
        return day >= dateRange.from && day <= dateRange.to;
      })
    : items;

  const filtersActive = moduleFilter !== "all" || dateRange !== null;

  const canActOn = (item: DeletedItem) =>
    typeof hasPermission !== "function" ||
    hasPermission(DELETED_MODULE_PERMISSIONS[item.module] || "", "delete");

  const dropRow = (item: DeletedItem) =>
    setItems((current) =>
      current.filter((row) => !(row.module === item.module && row.id === item.id)),
    );

  const restore = async (item: DeletedItem) => {
    const confirmed = await confirmDialog({
      title: t("Restore this item?"),
      message: t("{name} will return to {module} exactly as it was.")
        .replace("{name}", item.name)
        .replace("{module}", t(item.moduleLabel)),
      confirmLabel: t("Restore"),
    });
    if (!confirmed) return;
    // Settings Lock: restoring is a Settings write — the caller's own
    // password is verified for this action, like every Settings save.
    const securityPassword = await securityCheckDialog({
      message: t("Enter your own account password to restore this item."),
      confirmLabel: t("Verify & Restore"),
    });
    if (!securityPassword) return;
    setBusyId(item.id);
    try {
      await settingsService.restoreDeletedItem(item.module, item.id, securityPassword);
      dropRow(item);
      toast.success(t("Item restored."));
    } catch (restoreError) {
      toast.error(extractApiError(restoreError));
    } finally {
      setBusyId(null);
    }
  };

  const permanentlyDelete = async (item: DeletedItem) => {
    const confirmed = await confirmDialog({
      title: t("Delete permanently?"),
      message: t("{name} will be removed forever. This cannot be undone.").replace(
        "{name}",
        item.name,
      ),
      confirmLabel: t("Delete Permanently"),
      variant: "danger",
    });
    if (!confirmed) return;
    // Settings Lock: the permanent delete is a Settings write too —
    // no verified password, nothing is removed (the API answers 403).
    const securityPassword = await securityCheckDialog({
      message: t("Enter your own account password to permanently delete this item."),
      confirmLabel: t("Verify & Delete"),
    });
    if (!securityPassword) return;
    setBusyId(item.id);
    try {
      await settingsService.permanentlyDeleteItem(item.module, item.id, securityPassword);
      dropRow(item);
      toast.success(t("Item deleted permanently."));
    } catch (deleteError) {
      toast.error(extractApiError(deleteError));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <SettingsCard
      title={t("Deleted Items")}
      description="Deleted records from every module wait here. Restore one to bring it back exactly as it was, or delete it permanently."
      headerActions={
        <>
          {/* By-Date filter — the list pages' control in the same
              dress: presets apply at once, Custom opens the shared
              DateRangePicker, and the trigger shows the applied
              custom range in the short format while one is active. */}
          <div className="w-52 max-w-full">
            <Select
              value={datePreset}
              options={[
                { label: t("All Dates"), value: "all" },
                { label: t("Last 7 Days"), value: "7" },
                { label: t("Last 30 Days"), value: "30" },
                { label: t("Last 90 Days"), value: "90" },
                { label: t("Custom"), value: "custom" },
              ]}
              onChange={handleDatePresetChange}
              aria-label={t("Filter by date")}
              fullWidth
              triggerFullWidth
              menuWide
              triggerLabel={
                datePreset === "custom" && dateRange
                  ? `${formatRangeDayShort(dateRange.from)} – ${formatRangeDayShort(dateRange.to)}`
                  : undefined
              }
            />
          </div>
          <div className="w-56 max-w-full">
            <Select
              value={moduleFilter}
              options={DELETED_MODULE_OPTIONS.map((option) => ({
                ...option,
                label: t(option.label),
              }))}
              onChange={setModuleFilter}
              aria-label={t("Filter by module")}
              fullWidth
              triggerFullWidth
            />
          </div>
        </>
      }
    >
      {loading ? (
        <div className="flex items-center justify-center gap-2 py-10 text-[var(--text-muted)]">
          <LoaderCircle size={18} className="animate-spin" />
          <span>{t("Loading...")}</span>
        </div>
      ) : loadFailed ? (
        <p className="rounded-lg border border-red-300 bg-red-500/10 p-3 text-xs text-red-600" role="alert">
          {t("Deleted items could not be loaded.")}
        </p>
      ) : visibleItems.length === 0 ? (
        filtersActive ? (
          // Filters are on and nothing matches: the list pages'
          // filtered-empty state — the plain "No deleted items"
          // below is reserved for a truly empty trash.
          <div className="flex flex-col items-center gap-2 py-10 text-center">
            <Trash2 size={28} className="text-[var(--text-muted)]" />
            <p className="font-medium text-[var(--text)]">{t("No records found")}</p>
            <p className="max-w-md text-sm text-[var(--text-muted)]">
              {t("No deleted items match the selected filters.")}
            </p>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 py-10 text-center">
            <Trash2 size={28} className="text-[var(--text-muted)]" />
            <p className="font-medium text-[var(--text)]">{t("No deleted items")}</p>
            <p className="max-w-md text-sm text-[var(--text-muted)]">
              {t("Records deleted from any module will appear here, ready to restore.")}
            </p>
          </div>
        )
      ) : (
        <div className="divide-y divide-[var(--border)]">
          {visibleItems.map((item) => (
            <div
              key={`${item.module}:${item.id}`}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3"
            >
              <div className="min-w-0 flex-1 basis-56">
                <div className="flex items-center gap-2.5 min-w-0">
                  {item.avatar !== undefined && (
                    // A deleted person record (customer / staff)
                    // carries its own disc beside its name.
                    <PersonAvatar
                      src={item.avatar}
                      name={item.name}
                      sizeClass="h-8 w-8"
                    />
                  )}
                  <div className="min-w-0">
                    <p className="truncate font-medium text-[var(--text)]">{item.name}</p>
                    <p className="text-xs text-[var(--text-muted)]">
                      {t(item.moduleLabel)}
                      {item.code ? ` · #${item.code}` : ""}
                    </p>
                  </div>
                </div>
              </div>
              <div className="text-xs leading-5 text-[var(--text-muted)]">
                <p className="flex items-center gap-1.5">
                  <span>{t("Deleted by")}</span>
                  {item.deletedBy && (item.deletedBy.name || item.deletedBy.email) ? (
                    <PersonAvatar
                      src={item.deletedBy.avatar}
                      name={item.deletedBy.name || item.deletedBy.email || ""}
                      sizeClass="h-5 w-5"
                      textClass="text-[8px]"
                    />
                  ) : null}
                  <span className="text-[var(--text)]">
                    {item.deletedBy?.name || item.deletedBy?.email || "—"}
                  </span>
                </p>
                <p>{formatDeletedAt(item.deletedAt)}</p>
              </div>
              {canActOn(item) ? (
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={RotateCcw}
                    disabled={busyId === item.id}
                    onClick={() => void restore(item)}
                  >
                    {t("Restore")}
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    icon={Trash2}
                    disabled={busyId === item.id}
                    onClick={() => void permanentlyDelete(item)}
                  >
                    {t("Delete Permanently")}
                  </Button>
                </div>
              ) : null}
            </div>
          ))}
        </div>
      )}

      <DateRangePicker
        open={datePickerOpen}
        value={dateRange}
        onApply={(range) => {
          // Applying in the picker commits a CUSTOM range: the
          // dropdown selection switches to "custom" and the trigger
          // shows the range itself (see triggerLabel above).
          setDateRange(range);
          setDatePreset("custom");
          setDatePickerOpen(false);
        }}
        onClose={() => setDatePickerOpen(false)}
      />
    </SettingsCard>
  );
}
