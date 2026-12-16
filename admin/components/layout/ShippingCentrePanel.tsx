"use client";

import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, LoaderCircle, MapPin, Package, Plus, Route, Save, Trash2, Truck } from "lucide-react";
import Button from "@/components/ui/Button";
import { toast } from "@/components/ui/Toast";
import {
  SettingsInput,
  SettingsSaveButton,
  SettingsSectionTitle,
  SettingsToggle,
} from "./SettingsControls";
import { useLanguage } from "@/services/i18n";
import type {
  CourierProfile,
  DeliveryOption,
  DeliveryZone,
  ShippingMethod,
  ShippingSettings,
} from "@/services/settingsService";

/**
 * Settings → Shipping — the store's ONE shipping management centre.
 * Three sides, one save (the page's per-save security check covers
 * the whole section, like every Settings save):
 *   1. Methods & Rates        — what shipping costs and when it is free
 *   2. Delivery Options & Areas — how orders reach customers, and the
 *      areas with their own charge
 *   3. Couriers & Automation  — the courier profiles (tracking link
 *      templates + optional API credentials for live tracking and
 *      auto-booking, masked like every credential in Settings, plus
 *      each courier's pickup details and auto-booking toggle), the
 *      one default courier, and the automation toggles.
 * Presentation (Ahsan's order): the API / Integrations list idiom —
 * every side is a collapsible section bar and every row inside is a
 * SLIM one-line bar (icon + name + chips, Active toggle and chevron
 * on the right) that expands in place to reveal its fields. Nothing
 * the old full cards showed is gone — it all lives inside the
 * expanded rows and sections.
 * The order flow prices and assigns through the SAME data on the
 * server (the shared shipping calculator), so what is set here is
 * exactly what orders do.
 */

interface MethodRow {
  id: string;
  name: string;
  charge: string;
  freeAbove: string;
  estimatedDays: string;
  isActive: boolean;
}

interface OptionRow {
  id: string;
  name: string;
  chargeAdjustment: string;
  isPickup: boolean;
  isActive: boolean;
  isBuiltIn: boolean;
}

interface ZoneRow {
  id: string;
  name: string;
  citiesText: string;
  chargeOverride: string;
  isActive: boolean;
}

interface CourierRow {
  id: string;
  name: string;
  trackingUrlTemplate: string;
  apiBaseUrl: string;
  apiKey: string;
  apiUsername: string;
  apiPassword: string;
  autoBooking: boolean;
  pickupName: string;
  pickupPhone: string;
  pickupAddress: string;
  pickupCity: string;
  isActive: boolean;
  isBuiltIn: boolean;
}

/**
 * Har company ke apne options: each built-in courier shows ONLY the
 * credential fields its own API actually takes, and counts as
 * Configured only when every one of those required slots is filled
 * (saved secrets come back masked — stars + last 4 — so a non-empty
 * field means a real value is stored). PostEx / Call Courier call
 * their credential an API Token; it rides the apiKey slot. A custom
 * courier shows every field and counts as configured with any one
 * credential filled. The backend normalizer enforces the same map,
 * so an unconfigured courier can never be stored active.
 */
type CourierCredentialKey = "apiKey" | "apiUsername" | "apiPassword";

interface CourierCredentialField {
  key: CourierCredentialKey;
  label: string;
  placeholder?: string;
  secret?: boolean;
}

const API_KEY_FIELD: CourierCredentialField = {
  key: "apiKey",
  label: "API Key",
  placeholder: "Paste the API key — hidden after saving",
  secret: true,
};
const API_TOKEN_FIELD: CourierCredentialField = {
  key: "apiKey",
  label: "API Token",
  placeholder: "Paste the API token — hidden after saving",
  secret: true,
};
const API_USERNAME_FIELD: CourierCredentialField = { key: "apiUsername", label: "API Username" };
const API_PASSWORD_FIELD: CourierCredentialField = {
  key: "apiPassword",
  label: "API Password",
  placeholder: "Paste the API password — hidden after saving",
  secret: true,
};

const COURIER_CREDENTIAL_FIELDS: Record<string, CourierCredentialField[]> = {
  tcs: [API_USERNAME_FIELD, API_PASSWORD_FIELD],
  leopards: [API_KEY_FIELD, API_PASSWORD_FIELD],
  postex: [API_TOKEN_FIELD],
  "call-courier": [API_TOKEN_FIELD],
  trax: [API_KEY_FIELD],
};

const CUSTOM_COURIER_CREDENTIAL_FIELDS: CourierCredentialField[] = [
  API_KEY_FIELD,
  API_USERNAME_FIELD,
  API_PASSWORD_FIELD,
];

const courierCredentialFields = (id: string): CourierCredentialField[] =>
  COURIER_CREDENTIAL_FIELDS[id] || CUSTOM_COURIER_CREDENTIAL_FIELDS;

const courierConfigured = (row: {
  id: string;
  apiKey?: string;
  apiUsername?: string;
  apiPassword?: string;
}): boolean => {
  const required = COURIER_CREDENTIAL_FIELDS[row.id];
  const filled = (key: CourierCredentialKey) => Boolean(String(row[key] || "").trim());
  return required
    ? required.every((field) => filled(field.key))
    : CUSTOM_COURIER_CREDENTIAL_FIELDS.some((field) => filled(field.key));
};

interface CentreState {
  methods: MethodRow[];
  defaultMethodId: string;
  options: OptionRow[];
  zones: ZoneRow[];
  defaultOptionId: string;
  couriers: CourierRow[];
  defaultCourierId: string;
  autoAssignCourier: boolean;
  codPaidOnDelivery: boolean;
}

const numberText = (value: number | null | undefined): string =>
  value === null || value === undefined ? "" : String(value);

const fromData = (data?: ShippingSettings): CentreState => ({
  methods: (data?.methods || []).map((method) => ({
    id: method.id,
    name: method.name || "",
    charge: numberText(method.charge ?? 0),
    freeAbove: numberText(method.freeAbove),
    estimatedDays: method.estimatedDays || "",
    isActive: method.isActive !== false,
  })),
  defaultMethodId: data?.defaultMethodId || "",
  options: (data?.deliveryOptions || []).map((option) => ({
    id: option.id,
    name: option.name || "",
    chargeAdjustment: numberText(option.chargeAdjustment ?? 0),
    isPickup: Boolean(option.isPickup),
    isActive: option.isActive !== false,
    isBuiltIn: Boolean(option.isBuiltIn),
  })),
  zones: (data?.deliveryZones || []).map((zone) => ({
    id: zone.id,
    name: zone.name || "",
    citiesText: (zone.cities || []).join(", "),
    chargeOverride: numberText(zone.chargeOverride),
    isActive: zone.isActive !== false,
  })),
  defaultOptionId: data?.defaultDeliveryOptionId || "",
  couriers: (data?.couriers || []).map((courier) => ({
    id: courier.id,
    name: courier.name || "",
    trackingUrlTemplate: courier.trackingUrlTemplate || "",
    apiBaseUrl: courier.apiBaseUrl || "",
    apiKey: courier.apiKey || "",
    apiUsername: courier.apiUsername || "",
    apiPassword: courier.apiPassword || "",
    autoBooking: courier.autoBooking !== false,
    pickupName: courier.pickupName || "",
    pickupPhone: courier.pickupPhone || "",
    pickupAddress: courier.pickupAddress || "",
    pickupCity: courier.pickupCity || "",
    // Active only when configured — a stored active flag on an
    // unconfigured courier (older saves) reads as OFF here.
    isActive: courier.isActive !== false && courierConfigured(courier),
    isBuiltIn: Boolean(courier.isBuiltIn),
  })),
  defaultCourierId: data?.defaultCourierId || "",
  autoAssignCourier: data?.autoAssignCourier !== false,
  codPaidOnDelivery: data?.codPaidOnDelivery !== false,
});

const parseAmount = (text: string): number => {
  const numeric = Number(text);
  return Number.isFinite(numeric) ? numeric : 0;
};

const parseOptionalAmount = (text: string): number | null => {
  if (text.trim() === "") return null;
  const numeric = Number(text);
  return Number.isFinite(numeric) ? numeric : null;
};

const toPayload = (state: CentreState): ShippingSettings => ({
  methods: state.methods.map(
    (row): ShippingMethod => ({
      id: row.id,
      name: row.name.trim(),
      charge: Math.max(0, parseAmount(row.charge)),
      freeAbove: parseOptionalAmount(row.freeAbove),
      estimatedDays: row.estimatedDays.trim(),
      isActive: row.isActive,
    }),
  ),
  defaultMethodId: state.defaultMethodId,
  deliveryOptions: state.options.map(
    (row): DeliveryOption => ({
      id: row.id,
      name: row.name.trim(),
      chargeAdjustment: parseAmount(row.chargeAdjustment),
      isPickup: row.isPickup,
      isActive: row.isActive,
      isBuiltIn: row.isBuiltIn,
    }),
  ),
  deliveryZones: state.zones.map(
    (row): DeliveryZone => ({
      id: row.id,
      name: row.name.trim(),
      cities: row.citiesText
        .split(",")
        .map((city) => city.trim())
        .filter(Boolean),
      chargeOverride: parseOptionalAmount(row.chargeOverride),
      isActive: row.isActive,
    }),
  ),
  defaultDeliveryOptionId: state.defaultOptionId,
  couriers: state.couriers.map(
    (row): CourierProfile => ({
      id: row.id,
      name: row.name.trim(),
      trackingUrlTemplate: row.trackingUrlTemplate.trim(),
      apiBaseUrl: row.apiBaseUrl.trim(),
      apiKey: row.apiKey,
      apiUsername: row.apiUsername,
      apiPassword: row.apiPassword,
      autoBooking: row.autoBooking,
      pickupName: row.pickupName.trim(),
      pickupPhone: row.pickupPhone.trim(),
      pickupAddress: row.pickupAddress.trim(),
      pickupCity: row.pickupCity.trim(),
      isActive: row.isActive && courierConfigured(row),
      isBuiltIn: row.isBuiltIn,
    }),
  ),
  defaultCourierId: state.defaultCourierId,
  autoAssignCourier: state.autoAssignCourier,
  codPaidOnDelivery: state.codPaidOnDelivery,
});

const newId = (prefix: string) =>
  `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/**
 * A collapsible SECTION bar — the slim counterpart of the old full
 * SettingsCard: a one-line header (title + chevron) that expands in
 * place. The card's description moves inside, above the content, so
 * nothing the card showed is lost.
 */
function SectionBar({
  title,
  description,
  open,
  onToggle,
  children,
}: {
  title: string;
  description: string;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  const { t } = useLanguage();
  return (
    <section
      className={`rounded-xl border border-[var(--border)] bg-[var(--background)] ${open ? "p-5" : "px-5 py-4"}`}
    >
      <div className={`flex items-center justify-between ${open ? "border-b border-[var(--border)] pb-3" : ""}`}>
        <h2 className="text-base font-semibold text-[var(--text)]">{t(title)}</h2>
        <Button
          variant="ghost"
          size="sm"
          icon={open ? ChevronUp : ChevronDown}
          title={open ? t("Collapse") : t("Expand")}
          aria-label={open ? t("Collapse") : t("Expand")}
          aria-expanded={open}
          onClick={onToggle}
        />
      </div>
      {open && (
        <div className="pt-4">
          <p className="mb-4 text-xs text-[var(--text-muted)]">{t(description)}</p>
          {children}
        </div>
      )}
    </section>
  );
}

/**
 * One SLIM list row — the API / Integrations service-row idiom, byte
 * for byte in structure: a one-line bar (icon + name + chips on the
 * left, Active toggle + chevron on the right) that expands in place
 * to reveal the row's fields.
 */
function SlimRow({
  icon,
  name,
  chips,
  isActive,
  onToggleActive,
  open,
  onToggleOpen,
  children,
}: {
  icon: React.ReactNode;
  name: string;
  chips?: React.ReactNode;
  isActive: boolean;
  onToggleActive: (enabled: boolean) => void;
  open: boolean;
  onToggleOpen: () => void;
  children: React.ReactNode;
}) {
  const { t } = useLanguage();
  return (
    <div
      className={`rounded-xl border border-[var(--border)] bg-[var(--surface)]/30 ${open ? "p-5 space-y-4" : "px-5 py-4"}`}
    >
      <div className={`flex items-center justify-between ${open ? "border-b border-[var(--border)] pb-3" : ""}`}>
        <div className="flex min-w-0 items-center gap-2">
          {icon}
          <span className="truncate font-semibold text-sm text-[var(--text)]">{name}</span>
          {chips}
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <span className="text-xs text-[var(--text-muted)]">{t("Active")}</span>
          <SettingsToggle label="Active" enabled={isActive} onChange={onToggleActive} />
          <Button
            variant="ghost"
            size="sm"
            icon={open ? ChevronUp : ChevronDown}
            title={open ? t("Collapse") : t("Expand")}
            aria-label={open ? t("Collapse") : t("Expand")}
            aria-expanded={open}
            onClick={onToggleOpen}
          />
        </div>
      </div>
      {open && children}
    </div>
  );
}

/** The primary-tinted chip (Built-in / type), as on the service rows. */
function AccentChip({ children }: { children: React.ReactNode }) {
  return (
    <span className="rounded-md bg-[var(--primary-light)]/20 px-2 py-0.5 text-xs text-[var(--primary)] border border-[var(--primary)]/30 font-medium">
      {children}
    </span>
  );
}

/** The muted chip (Default / Pickup), as on the service rows. */
function MutedChip({ children }: { children: React.ReactNode }) {
  return (
    <span className="rounded-md bg-[var(--surface)] px-2 py-0.5 text-xs text-[var(--text-muted)] border border-[var(--border)] font-medium">
      {children}
    </span>
  );
}

function DefaultButton({
  isDefault,
  onSet,
}: {
  isDefault: boolean;
  onSet: () => void;
}) {
  const { t } = useLanguage();
  if (isDefault) {
    return (
      <span className="inline-flex items-center rounded-full bg-[var(--primary-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--primary-dark)]">
        {t("Default")}
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={onSet}
      className="cursor-pointer rounded-full border border-[var(--border)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-muted)] transition-colors hover:border-[var(--primary)] hover:text-[var(--primary)]"
    >
      {t("Set as Default")}
    </button>
  );
}

/** Expanded-row footer: Delete on the LEFT, the row's own action on the right. */
function RowFooter({
  onRemove,
  children,
}: {
  onRemove: () => void;
  children?: React.ReactNode;
}) {
  const { t } = useLanguage();
  return (
    <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] pt-4">
      <Button variant="danger" size="sm" icon={Trash2} onClick={onRemove}>
        {t("Delete")}
      </Button>
      {children}
    </div>
  );
}

export default function ShippingCentrePanel({
  data,
  saving,
  onSave,
}: {
  data?: ShippingSettings;
  saving: boolean;
  onSave: (value: ShippingSettings) => void;
}) {
  const { t } = useLanguage();
  const [state, setState] = useState<CentreState>(() => fromData(data));

  // A save returns the stored document (secrets masked) — resync to
  // it so the panel shows exactly what is stored, masks included.
  useEffect(() => {
    setState(fromData(data));
  }, [data]);

  const patch = (partial: Partial<CentreState>) =>
    setState((current) => ({ ...current, ...partial }));

  // Collapse state, the integrations-list way: sections and rows
  // start as slim bars; only what the admin opens renders its form.
  // Defaults: Methods & Rates (the pricing the owner edits most) and
  // Couriers & Automation (its automation toggles stay visible on
  // load) start open; Delivery Options & Areas starts closed. A
  // newly added row starts open, like a new service card.
  const [openSections, setOpenSections] = useState<ReadonlySet<string>>(
    () => new Set(["methods", "couriers"]),
  );
  const toggleSection = (key: string) =>
    setOpenSections((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const [openRows, setOpenRows] = useState<ReadonlySet<string>>(new Set());
  const rowKey = (kind: string, id: string) => `${kind}:${id}`;
  const toggleRow = (kind: string, id: string) =>
    setOpenRows((current) => {
      const next = new Set(current);
      const key = rowKey(kind, id);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const openRow = (kind: string, id: string) =>
    setOpenRows((current) => new Set(current).add(rowKey(kind, id)));

  type RowKey = "methods" | "options" | "zones" | "couriers";

  const updateRow = (key: RowKey, id: string, change: Record<string, unknown>) =>
    setState(
      (current) =>
        ({
          ...current,
          [key]: (current[key] as unknown as Array<Record<string, unknown>>).map((row) =>
            row.id === id ? { ...row, ...change } : row,
          ),
        }) as CentreState,
    );

  const removeRow = (key: RowKey, id: string) =>
    setState(
      (current) =>
        ({
          ...current,
          [key]: (current[key] as unknown as Array<Record<string, unknown>>).filter(
            (row) => row.id !== id,
          ),
        }) as CentreState,
    );

  // A courier's Active toggle turns ON only once its own required
  // credentials are filled; trying earlier keeps it OFF and says why.
  const toggleCourierActive = (row: CourierRow, enabled: boolean) => {
    if (enabled && !courierConfigured(row)) {
      toast.error(`Configure this ${row.name.trim() || "New Courier"} service`);
      return;
    }
    updateRow("couriers", row.id, { isActive: enabled });
  };

  // Clearing a required credential un-configures the courier, so its
  // Active toggle drops OFF with it — never ON without credentials.
  const updateCourierCredential = (row: CourierRow, key: CourierCredentialKey, value: string) => {
    const next = { ...row, [key]: value };
    updateRow("couriers", row.id, {
      [key]: value,
      ...(courierConfigured(next) ? {} : { isActive: false }),
    });
  };

  return (
    <>
      {/* ── Side 1: Methods & Rates ─────────────────────────────── */}
      <SectionBar
        title="Methods & Rates"
        description="Shipping methods customers can choose, what each one charges, and when shipping becomes free."
        open={openSections.has("methods")}
        onToggle={() => toggleSection("methods")}
      >
        <div className="space-y-3">
          {state.methods.length === 0 && (
            <p className="rounded-lg bg-[var(--surface)] px-3 py-2.5 text-xs text-[var(--text-muted)]">
              {t("No shipping methods yet — orders carry no shipping charge until you add one.")}
            </p>
          )}
          {state.methods.map((row) => (
            <SlimRow
              key={row.id}
              icon={<Route className="h-4 w-4 shrink-0 text-[var(--primary)]" />}
              name={row.name || t("New Method")}
              chips={state.defaultMethodId === row.id ? <MutedChip>{t("Default")}</MutedChip> : undefined}
              isActive={row.isActive}
              onToggleActive={(enabled) => updateRow("methods", row.id, { isActive: enabled })}
              open={openRows.has(rowKey("methods", row.id))}
              onToggleOpen={() => toggleRow("methods", row.id)}
            >
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <SettingsInput
                  label="Method Name"
                  value={row.name}
                  onChange={(event) => updateRow("methods", row.id, { name: event.target.value })}
                  placeholder="e.g. Standard"
                />
                <SettingsInput
                  label="Charge"
                  type="number"
                  min={0}
                  value={row.charge}
                  onChange={(event) => updateRow("methods", row.id, { charge: event.target.value })}
                />
                <SettingsInput
                  label="Free Above (optional)"
                  type="number"
                  min={0}
                  value={row.freeAbove}
                  onChange={(event) => updateRow("methods", row.id, { freeAbove: event.target.value })}
                  placeholder="Never free"
                />
                <SettingsInput
                  label="Estimated Days"
                  value={row.estimatedDays}
                  onChange={(event) => updateRow("methods", row.id, { estimatedDays: event.target.value })}
                  placeholder="e.g. 2-3 days"
                />
              </div>
              <RowFooter
                onRemove={() => {
                  removeRow("methods", row.id);
                  if (state.defaultMethodId === row.id) patch({ defaultMethodId: "" });
                }}
              >
                <DefaultButton
                  isDefault={state.defaultMethodId === row.id}
                  onSet={() => patch({ defaultMethodId: row.id })}
                />
              </RowFooter>
            </SlimRow>
          ))}
        </div>
        <div className="mt-4">
          <Button
            variant="secondary"
            size="sm"
            icon={Plus}
            onClick={() => {
              const row: MethodRow = {
                id: newId("method"),
                name: "",
                charge: "",
                freeAbove: "",
                estimatedDays: "",
                isActive: true,
              };
              patch({ methods: [...state.methods, row] });
              openRow("methods", row.id);
            }}
          >
            {t("Add Method")}
          </Button>
        </div>
      </SectionBar>

      {/* ── Side 2: Delivery Options & Areas ────────────────────── */}
      <SectionBar
        title="Delivery Options & Areas"
        description="How orders reach customers — delivery options with their own charge adjustments, and the areas that carry their own delivery charge."
        open={openSections.has("options")}
        onToggle={() => toggleSection("options")}
      >
        <SettingsSectionTitle title="Delivery Options" />
        <div className="mt-3 space-y-3">
          {state.options.map((row) => (
            <SlimRow
              key={row.id}
              icon={<Package className="h-4 w-4 shrink-0 text-[var(--primary)]" />}
              name={row.name || t("New Option")}
              chips={
                <>
                  {row.isBuiltIn && <AccentChip>{t("Built-in")}</AccentChip>}
                  {row.isPickup && <MutedChip>{t("Pickup")}</MutedChip>}
                  {state.defaultOptionId === row.id && <MutedChip>{t("Default")}</MutedChip>}
                </>
              }
              isActive={row.isActive}
              onToggleActive={(enabled) => updateRow("options", row.id, { isActive: enabled })}
              open={openRows.has(rowKey("options", row.id))}
              onToggleOpen={() => toggleRow("options", row.id)}
            >
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <SettingsInput
                  label="Option Name"
                  value={row.name}
                  onChange={(event) => updateRow("options", row.id, { name: event.target.value })}
                  placeholder="e.g. Home Delivery"
                />
                <SettingsInput
                  label="Charge Adjustment"
                  type="number"
                  value={row.chargeAdjustment}
                  onChange={(event) => updateRow("options", row.id, { chargeAdjustment: event.target.value })}
                />
              </div>
              <div className="flex flex-wrap items-center gap-4">
                <span className="inline-flex items-center gap-2">
                  <span className="text-xs font-medium text-[var(--text-soft)]">{t("Pickup")}</span>
                  <SettingsToggle
                    label="Pickup"
                    enabled={row.isPickup}
                    onChange={(enabled) => updateRow("options", row.id, { isPickup: enabled })}
                  />
                </span>
              </div>
              {row.isPickup && (
                <p className="text-[11px] text-[var(--text-muted)]">
                  {t("Pickup orders never pay a shipping charge.")}
                </p>
              )}
              <RowFooter
                onRemove={() => {
                  removeRow("options", row.id);
                  if (state.defaultOptionId === row.id) patch({ defaultOptionId: "" });
                }}
              >
                <DefaultButton
                  isDefault={state.defaultOptionId === row.id}
                  onSet={() => patch({ defaultOptionId: row.id })}
                />
              </RowFooter>
            </SlimRow>
          ))}
        </div>
        <div className="mt-4">
          <Button
            variant="secondary"
            size="sm"
            icon={Plus}
            onClick={() => {
              const row: OptionRow = {
                id: newId("option"),
                name: "",
                chargeAdjustment: "",
                isPickup: false,
                isActive: true,
                isBuiltIn: false,
              };
              patch({ options: [...state.options, row] });
              openRow("options", row.id);
            }}
          >
            {t("Add Option")}
          </Button>
        </div>

        <div className="mt-8">
          <SettingsSectionTitle title="Delivery Areas" />
          <div className="mt-3 space-y-3">
            {state.zones.map((row) => (
              <SlimRow
                key={row.id}
                icon={<MapPin className="h-4 w-4 shrink-0 text-[var(--primary)]" />}
                name={row.name || t("New Area")}
                isActive={row.isActive}
                onToggleActive={(enabled) => updateRow("zones", row.id, { isActive: enabled })}
                open={openRows.has(rowKey("zones", row.id))}
                onToggleOpen={() => toggleRow("zones", row.id)}
              >
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  <SettingsInput
                    label="Area Name"
                    value={row.name}
                    onChange={(event) => updateRow("zones", row.id, { name: event.target.value })}
                    placeholder="e.g. Punjab Cities"
                  />
                  <SettingsInput
                    label="Cities (comma separated)"
                    value={row.citiesText}
                    onChange={(event) => updateRow("zones", row.id, { citiesText: event.target.value })}
                    placeholder="e.g. Lahore, Multan"
                  />
                  <SettingsInput
                    label="Charge Override (optional)"
                    type="number"
                    min={0}
                    value={row.chargeOverride}
                    onChange={(event) => updateRow("zones", row.id, { chargeOverride: event.target.value })}
                    placeholder="Method charge"
                  />
                </div>
                <RowFooter onRemove={() => removeRow("zones", row.id)} />
              </SlimRow>
            ))}
          </div>
          <div className="mt-4">
            <Button
              variant="secondary"
              size="sm"
              icon={Plus}
              onClick={() => {
                const row: ZoneRow = {
                  id: newId("zone"),
                  name: "",
                  citiesText: "",
                  chargeOverride: "",
                  isActive: true,
                };
                patch({ zones: [...state.zones, row] });
                openRow("zones", row.id);
              }}
            >
              {t("Add Area")}
            </Button>
          </div>
        </div>
      </SectionBar>

      {/* ── Side 3: Couriers & Automation ───────────────────────── */}
      <SectionBar
        title="Couriers & Automation"
        description="The couriers that carry your parcels, their tracking links and API connections, and the automation that keeps orders moving."
        open={openSections.has("couriers")}
        onToggle={() => toggleSection("couriers")}
      >
        <div className="space-y-4">
          <div className="flex items-start justify-between gap-4 rounded-lg bg-[var(--surface)] px-3 py-2.5">
            <div>
              <p className="text-sm font-medium text-[var(--text)]">{t("Auto-assign default courier")}</p>
              <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                {t("When an order is confirmed, the default courier is assigned to it automatically.")}
              </p>
            </div>
            <SettingsToggle
              label="Auto-assign default courier"
              enabled={state.autoAssignCourier}
              onChange={(enabled) => patch({ autoAssignCourier: enabled })}
            />
          </div>
          <div className="flex items-start justify-between gap-4 rounded-lg bg-[var(--surface)] px-3 py-2.5">
            <div>
              <p className="text-sm font-medium text-[var(--text)]">{t("Mark COD as Paid on delivery")}</p>
              <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                {t("When a cash-on-delivery order is delivered, its payment is marked Paid automatically.")}
              </p>
            </div>
            <SettingsToggle
              label="Mark COD as Paid on delivery"
              enabled={state.codPaidOnDelivery}
              onChange={(enabled) => patch({ codPaidOnDelivery: enabled })}
            />
          </div>
        </div>

        <div className="mt-6 space-y-3">
          {state.couriers.map((row) => {
            const configured = courierConfigured(row);
            return (
              <SlimRow
                key={row.id}
                icon={<Truck className="h-4 w-4 shrink-0 text-[var(--primary)]" />}
                name={row.name || t("New Courier")}
                chips={
                  <>
                    {row.isBuiltIn && <AccentChip>{t("Built-in")}</AccentChip>}
                    <span
                      className={`rounded-md px-2 py-0.5 text-xs border font-medium ${
                        configured
                          ? "bg-green-500/10 text-green-700 border-green-500/40"
                          : "bg-[var(--surface)] text-[var(--text-muted)] border-[var(--border)]"
                      }`}
                    >
                      {configured ? t("Configured") : t("Not configured")}
                    </span>
                    {state.defaultCourierId === row.id && <MutedChip>{t("Default")}</MutedChip>}
                  </>
                }
                isActive={row.isActive}
                onToggleActive={(enabled) => toggleCourierActive(row, enabled)}
                open={openRows.has(rowKey("couriers", row.id))}
                onToggleOpen={() => toggleRow("couriers", row.id)}
              >
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <SettingsInput
                    label="Courier Name"
                    value={row.name}
                    onChange={(event) => updateRow("couriers", row.id, { name: event.target.value })}
                    placeholder="e.g. TCS"
                  />
                  <SettingsInput
                    label="API Base URL (optional)"
                    value={row.apiBaseUrl}
                    onChange={(event) => updateRow("couriers", row.id, { apiBaseUrl: event.target.value })}
                    placeholder="For live tracking sync"
                  />
                  <div className="sm:col-span-2">
                    <SettingsInput
                      label="Tracking URL Template"
                      value={row.trackingUrlTemplate}
                      onChange={(event) => updateRow("couriers", row.id, { trackingUrlTemplate: event.target.value })}
                      placeholder="Use {tracking} where the tracking number goes."
                    />
                  </div>
                  {courierCredentialFields(row.id).map((field) => (
                    <SettingsInput
                      key={field.key}
                      label={field.label}
                      type={field.secret ? "password" : undefined}
                      value={row[field.key]}
                      onChange={(event) =>
                        updateCourierCredential(row, field.key, event.target.value)
                      }
                      placeholder={field.placeholder}
                    />
                  ))}
                  <SettingsInput
                    label="Pickup Name"
                    value={row.pickupName}
                    onChange={(event) => updateRow("couriers", row.id, { pickupName: event.target.value })}
                    placeholder="Who the courier collects from"
                  />
                  <SettingsInput
                    label="Pickup Phone"
                    value={row.pickupPhone}
                    onChange={(event) => updateRow("couriers", row.id, { pickupPhone: event.target.value })}
                  />
                  <div className="sm:col-span-2">
                    <SettingsInput
                      label="Pickup Address"
                      value={row.pickupAddress}
                      onChange={(event) => updateRow("couriers", row.id, { pickupAddress: event.target.value })}
                      placeholder="Where the courier collects this store's parcels"
                    />
                  </div>
                  <SettingsInput
                    label="Pickup City"
                    value={row.pickupCity}
                    onChange={(event) => updateRow("couriers", row.id, { pickupCity: event.target.value })}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-4">
                  <span className="inline-flex items-center gap-2">
                    <span className="text-xs font-medium text-[var(--text-soft)]">{t("Auto-book on confirm")}</span>
                    <SettingsToggle
                      label="Auto-book on confirm"
                      enabled={row.autoBooking}
                      onChange={(enabled) => updateRow("couriers", row.id, { autoBooking: enabled })}
                    />
                  </span>
                  <DefaultButton
                    isDefault={state.defaultCourierId === row.id}
                    onSet={() => patch({ defaultCourierId: row.id })}
                  />
                </div>
                {row.autoBooking && (
                  <p className="text-[11px] text-[var(--text-muted)]">
                    {t("When an order with this courier is confirmed, the shipment is booked through its API automatically and the tracking number is saved to the order. Needs the API credentials above.")}
                  </p>
                )}

                {/* Per-courier actions, the service-row idiom: Delete
                    on the LEFT of the row, this courier's own Save on
                    the right. The Save writes through the SAME section
                    save as the button below (identical payload, same
                    per-save security check) — only its placement is
                    per-row, like a service's own Save. */}
                <RowFooter
                  onRemove={() => {
                    removeRow("couriers", row.id);
                    if (state.defaultCourierId === row.id) patch({ defaultCourierId: "" });
                  }}
                >
                  <Button
                    onClick={() => onSave(toPayload(state))}
                    disabled={saving}
                    icon={saving ? LoaderCircle : Save}
                  >
                    {saving ? t("Saving...") : t("Save")}
                  </Button>
                </RowFooter>
              </SlimRow>
            );
          })}
        </div>
        <div className="mt-4">
          <Button
            variant="outline"
            icon={Plus}
            onClick={() => {
              const row: CourierRow = {
                id: newId("courier"),
                name: "",
                trackingUrlTemplate: "",
                apiBaseUrl: "",
                apiKey: "",
                apiUsername: "",
                apiPassword: "",
                autoBooking: true,
                pickupName: "",
                pickupPhone: "",
                pickupAddress: "",
                pickupCity: "",
                // OFF until configured — the toggle refuses to turn
                // ON before its credentials are filled.
                isActive: false,
                isBuiltIn: false,
              };
              patch({ couriers: [...state.couriers, row] });
              // A newly added courier starts OPEN, like a new
              // service card.
              openRow("couriers", row.id);
            }}
          >
            {t("Add Courier")}
          </Button>
        </div>

        <SettingsSaveButton saving={saving} onSave={() => onSave(toPayload(state))} />
      </SectionBar>
    </>
  );
}
