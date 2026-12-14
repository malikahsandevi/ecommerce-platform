import type { AxiosResponse } from "axios";
import { apiClient } from "./api";

// Mirrors the backend's section allowlist exactly. The old bespoke
// "paymentMethods" section is gone — payment gateways are services
// now, managed as integrations entries from the Payment Methods tab.
// "shipping" is the Shipping CENTRE (methods & rates, delivery
// options & areas, couriers & automation) — a settings section of
// its own, distinct from the SHIPPING-category credential entries
// the same tab's services builder manages.
export type SettingsSection =
  | "general"
  | "storeInfo"
  | "notifications"
  | "integrations"
  | "appearance"
  | "shipping"
  | "pageManagement";

/** One courier profile (Settings → Shipping → Couriers). The API
 *  credential fields arrive masked (stars + last 4) and are saved
 *  under the same mask-keep rule as every credential: sending the
 *  mask back keeps the stored secret. */
export interface CourierProfile {
  id: string;
  name: string;
  trackingUrlTemplate?: string;
  apiBaseUrl?: string;
  apiKey?: string;
  apiUsername?: string;
  apiPassword?: string;
  /** Book shipments through the API on order confirm (default on). */
  autoBooking?: boolean;
  /** Pickup details sent with every booking. */
  pickupName?: string;
  pickupPhone?: string;
  pickupAddress?: string;
  pickupCity?: string;
  isActive?: boolean;
  isBuiltIn?: boolean;
}

/** One shipping method (Settings → Shipping → Methods & Rates). */
export interface ShippingMethod {
  id: string;
  name: string;
  charge: number;
  /** Free when the order subtotal reaches this; null = never free. */
  freeAbove?: number | null;
  estimatedDays?: string;
  isActive?: boolean;
}

/** One delivery option (Settings → Shipping → Delivery). */
export interface DeliveryOption {
  id: string;
  name: string;
  chargeAdjustment?: number;
  /** Pickup options never charge shipping. */
  isPickup?: boolean;
  isActive?: boolean;
  isBuiltIn?: boolean;
}

/** One delivery area/zone (Settings → Shipping → Delivery). */
export interface DeliveryZone {
  id: string;
  name: string;
  cities: string[];
  /** This area's own shipping charge; null = the method's charge. */
  chargeOverride?: number | null;
  isActive?: boolean;
}

/** The Shipping centre section of the settings document, as the API
 *  serves it: the EFFECTIVE lists (built-in couriers / delivery
 *  options included until the store saves its own). */
export interface ShippingSettings {
  methods?: ShippingMethod[];
  defaultMethodId?: string;
  deliveryOptions?: DeliveryOption[];
  deliveryZones?: DeliveryZone[];
  defaultDeliveryOptionId?: string;
  couriers?: CourierProfile[];
  defaultCourierId?: string;
  autoAssignCourier?: boolean;
  codPaidOnDelivery?: boolean;
}

export interface SettingsDocument {
  _id?: string;
  general?: Record<string, unknown>;
  storeInfo?: Record<string, unknown>;
  notifications?: Record<string, unknown>;
  integrations?: Array<Record<string, unknown>>;
  appearance?: Record<string, unknown>;
  shipping?: ShippingSettings;
  pageManagement?: Record<string, unknown>;
}

export interface SettingsUser {
  _id: string;
  /** Short public code (6 chars) the API stamps on every account. */
  code?: string;
  firstName?: string;
  lastName?: string;
  name?: string;
  username?: string;
  email: string;
  phone?: string;
  avatar?: string;
  role?: string;
  isActive?: boolean;
  createdAt?: string;
  /** Panel 2FA state (staff accounts) — drives the Delete 2FA setup actions. */
  twoFactorEnabled?: boolean;
  /** This account's own 2FA requirement (staff accounts) — when false,
   *  this account alone signs in with its password. Absent = required
   *  (the API default). Drives the Edit User toggle + detail panel. */
  twoFactorRequired?: boolean;
}

/** One entry of a user's recorded activity (GET /users/:id/activity). */
export interface UserActivityEntry {
  type: string;
  description: string;
  module: string;
  createdAt: string;
}

/** A user's work summary for the detail popup: totals over the entries
 *  recorded under their name (actor-attributed entries only — older or
 *  system entries without a recorded actor are not counted). */
export interface UserActivitySummary {
  totalActions: number;
  actionsLast30Days: number;
  lastLoginAt: string | null;
  lastActivityAt: string | null;
  recent: UserActivityEntry[];
}

/** One row of Settings → Deleted Items: a soft-deleted record
 *  waiting for a restore or a permanent delete. Display metadata
 *  only — the API never sends the record's own data here. */
export interface DeletedItem {
  module: string;
  moduleLabel: string;
  id: string;
  name: string;
  code?: string | null;
  /** Person records only (customers / staff): the record's own
   *  avatar, so the row shows their disc beside their name. Absent
   *  for every other module. */
  avatar?: string | null;
  deletedAt: string;
  deletedBy?: {
    name?: string | null;
    email?: string | null;
    avatar?: string | null;
  } | null;
}

/** The role → module → action permission matrix (GET /permissions). */
export type PermissionMatrixData = Record<
  string,
  Record<string, Record<string, boolean>>
>;

export interface RolePermissionsData {
  modules: string[];
  moduleActions: Record<string, string[]>;
  /** Built-in roles plus every custom role created from the panel. */
  roles: string[];
  customRoles: string[];
  /** The factory permission matrix — Restore Defaults writes these
   *  values back for the built-in roles through updatePermissions. */
  defaults: PermissionMatrixData;
  matrix: PermissionMatrixData;
  canEdit: boolean;
}

/** Fields the Users & Roles edit form may send. A password change is
 *  a trio: `password` (the new one) travels with `currentPassword` and
 *  `confirmPassword`, and the backend verifies the current password
 *  against the edited account's stored hash plus the confirmation
 *  before anything is saved. When no change is wanted, all three are
 *  omitted entirely — blank means "keep the current password". */
export interface UpdateUserValues {
  firstName?: string;
  lastName?: string;
  email?: string;
  password?: string;
  currentPassword?: string;
  confirmPassword?: string;
  role?: string;
  isActive?: boolean;
  /** The Edit User form's per-account 2FA requirement toggle. It
   *  does NOT ride the profile PUT (the API strips it there by
   *  design): the page applies it through the dedicated endpoint
   *  with the SAME per-save security password, inside the same save,
   *  so one Save Changes + one password check covers both. */
  twoFactorRequired?: boolean;
}

export const settingsService = {
  async getSettings(): Promise<SettingsDocument> {
    const { data } = await apiClient.get<SettingsDocument>("/settings");
    return data;
  },

  /** Settings Lock (Ahsan's order): EVERY save inside Settings
   *  verifies the admin's own password for that save. The panels
   *  collect it through the SecurityCheck modal and pass it here; it
   *  rides in the request body as `securityPassword` (or the
   *  X-Settings-Password header on DELETEs), the API verifies it
   *  against the caller's hash and strips it before anything is
   *  written — a missing/wrong password earns a 403 and nothing is
   *  saved. The value is never stored by this layer. */
  /** Save several sections in ONE request (one password check) —
   *  Page Management writes pageManagement + general profile fields
   *  together. The backend accepts multiple sections per body. */
  async updateSections(
    sections: Partial<Record<SettingsSection, unknown>>,
    securityPassword?: string,
  ): Promise<SettingsDocument> {
    const { data } = await apiClient.put<SettingsDocument>("/settings", {
      ...sections,
      ...(securityPassword ? { securityPassword } : {}),
    });
    return data;
  },

  async updateSection(
    section: SettingsSection,
    values: unknown,
    securityPassword?: string,
  ): Promise<SettingsDocument> {
    const { data } = await apiClient.put<SettingsDocument>("/settings", {
      [section]: values,
      ...(securityPassword ? { securityPassword } : {}),
    });
    return data;
  },

  /** The universal appearance write (PUT /settings/appearance): the
   *  TopBar theme toggle and the palette Keep path write the
   *  appearance section from anywhere in the admin — deliberately NOT
   *  password-gated, because a theme choice is the panel's universal
   *  rendering state. The Settings → Appearance panel's own Save does
   *  NOT come through here: it uses the gated updateSection above,
   *  like every other panel save. */
  async updateAppearance(values: Record<string, unknown>): Promise<SettingsDocument> {
    const { data } = await apiClient.put<SettingsDocument>("/settings/appearance", {
      appearance: values,
    });
    return data;
  },

  /** Per-entry save for ONE service entry (PUT
   *  /settings/integrations/:slug) — every entry in the service
   *  builder has its OWN Save button, and saving it writes exactly
   *  that entry server-side; the rest of the array is untouched.
   *  Returns the saved entry (secrets masked) and the full masked
   *  integrations array. */
  async saveIntegration(
    entry: Record<string, unknown>,
    slugOverride?: string,
    securityPassword?: string,
  ): Promise<{ integration: Record<string, unknown> | null; integrations: Array<Record<string, unknown>> }> {
    // The URL slug is the entry's STORED identity (a persisted entry
    // keeps its slug even if its title was renamed).
    const slug = encodeURIComponent(String(slugOverride ?? entry.serviceSlug ?? ""));
    const { data } = await apiClient.put(`/settings/integrations/${slug}`, {
      ...entry,
      ...(securityPassword ? { securityPassword } : {}),
    });
    return data;
  },

  /** Per-entry remove (DELETE /settings/integrations/:slug). A
   *  Settings save, so the per-save security password rides along —
   *  in the header, since a DELETE carries no reliable body. */
  async deleteIntegration(
    serviceSlug: string,
    securityPassword?: string,
  ): Promise<{ integrations: Array<Record<string, unknown>> }> {
    const { data } = await apiClient.delete(
      `/settings/integrations/${encodeURIComponent(serviceSlug)}`,
      {
        headers: securityPassword
          ? { "X-Settings-Password": securityPassword }
          : undefined,
      },
    );
    return data;
  },

  /** The account list behind GET /users. `scope` is the caller's
   *  presentation scoping (the API's default response is unchanged):
   *  Settings → Users & Roles passes "staff" — that section manages
   *  panel accounts only, customers live in the Customers module. */
  async getUsers(scope?: "staff" | "customers"): Promise<SettingsUser[]> {
    const { data } = await apiClient.get<SettingsUser[]>("/users", {
      params: scope ? { scope } : undefined,
    });
    return data;
  },

  /** One account's recorded work for the Users & Roles detail popup. */
  async getUserActivity(id: string): Promise<UserActivitySummary> {
    const { data } = await apiClient.get<UserActivitySummary>(`/users/${id}/activity`);
    return data;
  },

  async deleteUser(id: string, securityPassword?: string): Promise<void> {
    await apiClient.delete(`/users/${id}`, {
      headers: securityPassword
        ? { "X-Settings-Password": securityPassword }
        : undefined,
    });
  },

  /** Deletes a staff account's two-factor setup (Super Admin only —
   *  the API answers 403 otherwise). A Settings save, so the per-save
   *  security password rides in the body like the other user writes;
   *  the API verifies and strips it before anything changes. The
   *  wipe is permanent: if 2FA is required for the account, it sets
   *  up fresh at its next sign-in. */
  async resetUserTwoFactor(id: string, securityPassword?: string): Promise<SettingsUser> {
    const { data } = await apiClient.post<SettingsUser>(`/users/${id}/reset-2fa`, {
      ...(securityPassword ? { securityPassword } : {}),
    });
    return data;
  },

  /** Sets a staff account's own two-factor REQUIREMENT on/off (Super
   *  Admin only — the API answers 403 otherwise). The flag lives with
   *  the account's data; there is no store-wide switch. A Settings
   *  save, so the per-save security password rides in the body like
   *  the other user writes. Applies at the account's next sign-in;
   *  the enrolment itself is untouched (clearing it is the reset). */
  async setUserTwoFactorRequired(
    id: string,
    required: boolean,
    securityPassword?: string,
  ): Promise<SettingsUser> {
    const { data } = await apiClient.post<SettingsUser>(`/users/${id}/two-factor-required`, {
      required,
      ...(securityPassword ? { securityPassword } : {}),
    });
    return data;
  },

  /** Creates an account from Settings → Users & Roles ("Add User").
   *  The API derives the username from the email and answers with a
   *  clean message when the email is already taken. */
  async createUser(values: {
    firstName: string;
    lastName: string;
    email: string;
    password: string;
    /** The Add User form's confirmation — the API rejects a mismatch
     *  with a 400 and creates nothing. */
    confirmPassword?: string;
    role: string;
    isActive: boolean;
  }, securityPassword?: string): Promise<SettingsUser> {
    const { data } = await apiClient.post<SettingsUser>("/users", {
      ...values,
      ...(securityPassword ? { securityPassword } : {}),
    });
    return data;
  },

  /** Profile / role / active-status / password changes for the Users
   *  & Roles panel. The backend refuses self-demotion, self-deactivation
   *  and removing the last active Super Admin — those errors surface to
   *  the page. A password change rides as a trio (`password` +
   *  `currentPassword` + `confirmPassword`): the backend verifies the
   *  current password and the confirmation before replacing the hash;
   *  omitting all three leaves the password untouched. */
  async updateUser(
    id: string,
    values: UpdateUserValues,
    securityPassword?: string,
  ): Promise<SettingsUser> {
    const { data } = await apiClient.put<SettingsUser>(`/users/${id}`, {
      ...values,
      ...(securityPassword ? { securityPassword } : {}),
    });
    return data;
  },

  /** Creates a custom role (Super Admin only — the API answers 403 for
   *  anyone else). The new role starts with no permissions at all. */
  async createRole(name: string, securityPassword?: string): Promise<{ role: string; roles: string[]; customRoles: string[] }> {
    const { data } = await apiClient.post<{ role: string; roles: string[]; customRoles: string[] }>(
      "/permissions/roles",
      { name, ...(securityPassword ? { securityPassword } : {}) },
    );
    return data;
  },

  /** Deletes a custom role (Super Admin only — the API answers 403 for
   *  anyone else, 400 for a built-in role, and 400 with the assignment
   *  count while any user still holds the role). */
  async deleteRole(name: string, securityPassword?: string): Promise<{ role: string; roles: string[]; customRoles: string[] }> {
    const { data } = await apiClient.delete<{ role: string; roles: string[]; customRoles: string[] }>(
      `/permissions/roles/${encodeURIComponent(name)}`,
      {
        headers: securityPassword
          ? { "X-Settings-Password": securityPassword }
          : undefined,
      },
    );
    return data;
  },

  /** Settings → Deleted Items: every soft-deleted record across all
   *  modules (optionally narrowed to one module segment). The read
   *  sits behind the Settings Lock entry proof like every full
   *  Settings read — the shell's stored unlock rides along through
   *  the API client. */
  async getDeletedItems(module?: string): Promise<DeletedItem[]> {
    const { data } = await apiClient.get<DeletedItem[]>("/trash", {
      params: module ? { module } : undefined,
    });
    return data;
  },

  /** Restores one Deleted Items record to its module, exactly as it
   *  was. A Settings write, so the per-save security password rides
   *  in the body and is verified server-side for this action only. */
  async restoreDeletedItem(
    module: string,
    id: string,
    securityPassword?: string,
  ): Promise<void> {
    await apiClient.post(`/trash/${module}/${id}/restore`, {
      ...(securityPassword ? { securityPassword } : {}),
    });
  },

  /** Permanently deletes one Deleted Items record — the real
   *  removal (for media, the Cloudinary file is destroyed too). A
   *  Settings write: the security password rides in the header, as
   *  on every other DELETE. */
  async permanentlyDeleteItem(
    module: string,
    id: string,
    securityPassword?: string,
  ): Promise<void> {
    await apiClient.delete(`/trash/${module}/${id}`, {
      headers: securityPassword
        ? { "X-Settings-Password": securityPassword }
        : undefined,
    });
  },

  /** The full permission matrix + editor vocabulary. Any staff member
   *  may read it; `canEdit` is true only for Super Admin. */
  async getPermissions(): Promise<RolePermissionsData> {
    const { data } = await apiClient.get<RolePermissionsData>("/permissions");
    return data;
  },

  /** Runs one integration endpoint through the backend runner
   *  (POST /settings/execute). Test runs the form's UNSAVED values:
   *  pass `extra.values` (preset entries) or `extra.entry` (custom
   *  entries) and the runner merges them over the stored entry —
   *  nothing is persisted either way. Resolves with the provider's
   *  response data plus, where the provider's API reports its plan,
   *  `planDetails` for the entry's auto-fillable plan fields; a
   *  provider failure rejects with the API's error message. */
  async executeIntegration(
    serviceSlug: string,
    endpointName: string,
    payload: Record<string, unknown> = {},
    queryParams: Record<string, unknown> = {},
    extra?: {
      values?: Record<string, string>;
      subService?: string;
      entry?: Record<string, unknown>;
    },
  ): Promise<{ success: boolean; data: unknown; planDetails?: Record<string, string> }> {
    const { data } = await apiClient.post<{
      success: boolean;
      data: unknown;
      planDetails?: Record<string, string>;
    }>("/settings/execute", { serviceSlug, endpointName, payload, queryParams, ...extra });
    return data;
  },

  /** Replaces the matrix (Super Admin only — the API answers 403 for
   *  anyone else). Returns the stored matrix as merged with defaults. */
  async updatePermissions(matrix: PermissionMatrixData, securityPassword?: string): Promise<PermissionMatrixData> {
    const { data } = await apiClient.put<{ matrix: PermissionMatrixData }>(
      "/permissions",
      { matrix, ...(securityPassword ? { securityPassword } : {}) },
    );
    return data.matrix;
  },

  /** Backup & Recovery — create (Super Admin only, Settings Lock
   *  per-save password check): the API builds the whole-store backup
   *  file on the fly and streams it as a download. Resolves with the
   *  raw response so the panel can read the server's filename from
   *  Content-Disposition, exactly like the Data Export download. A
   *  refused check answers 403 JSON, which arrives here as a Blob —
   *  the panel reads it back to show the API's own message. */
  async createBackup(securityPassword: string): Promise<AxiosResponse<Blob>> {
    return apiClient.post<Blob>(
      "/settings/backup",
      { securityPassword },
      { responseType: "blob" },
    );
  },

  /** Backup & Recovery — restore (Super Admin only, Settings Lock
   *  per-save password check): uploads a parsed backup file; the API
   *  validates it fully before writing anything, replaces the backed-up
   *  data, and answers with the per-collection restored counts. */
  async restoreBackup(
    backup: unknown,
    securityPassword: string,
  ): Promise<{ counts: BackupRestoreCounts; notInBackup?: string[] }> {
    const { data } = await apiClient.post<{
      counts: BackupRestoreCounts;
      notInBackup?: string[];
    }>("/settings/backup/restore", { backup, securityPassword });
    return data;
  },

  /** Backup & Recovery — the pre-restore safety copy (GAP C): the
   *  API saves the store's current state server-side immediately
   *  before every restore; this downloads the newest one as a backup
   *  file (restoring it undoes that restore). Same gates as creating
   *  a backup — Super Admin + per-save password, which rides the
   *  x-settings-password header because this is a GET. Resolves with
   *  the raw response, like createBackup. */
  async downloadSafetyBackup(securityPassword: string): Promise<AxiosResponse<Blob>> {
    return apiClient.get<Blob>("/settings/backup/safety", {
      headers: { "x-settings-password": securityPassword },
      responseType: "blob",
    });
  },

  /** Automatic backups — the schedule state for the Backup panel:
   *  enabled/frequency, whether a cron secret is set (never the
   *  value), the last actual run, the next expected run, and the
   *  stored automatic snapshots' metadata. Behind the Settings entry
   *  lock like every full Settings read. */
  async getBackupSchedule(): Promise<BackupScheduleState> {
    const { data } = await apiClient.get<BackupScheduleState>("/settings/backup/schedule");
    return data;
  },

  /** Automatic backups — save the schedule (Settings save: per-save
   *  password check, Super Admin only). Returns the fresh state. */
  async updateBackupSchedule(
    enabled: boolean,
    frequency: "daily" | "weekly",
    securityPassword: string,
  ): Promise<BackupScheduleState> {
    const { data } = await apiClient.put<BackupScheduleState>("/settings/backup/schedule", {
      enabled,
      frequency,
      securityPassword,
    });
    return data;
  },

  /** Automatic backups — generate/rotate the cron secret. The value
   *  comes back in THIS response only; it is never readable again. */
  async generateCronSecret(securityPassword: string): Promise<{ secret: string }> {
    const { data } = await apiClient.post<{ secret: string }>("/settings/backup/cron-secret", {
      securityPassword,
    });
    return data;
  },

  /** Automatic backups — download one stored automatic snapshot as a
   *  backup file (restoring it uses the normal restore flow). Same
   *  gates as the safety copy, so the password rides the header. */
  async downloadAutoBackup(id: string, securityPassword: string): Promise<AxiosResponse<Blob>> {
    return apiClient.get<Blob>(`/settings/backup/auto/${id}`, {
      headers: { "x-settings-password": securityPassword },
      responseType: "blob",
    });
  },

  /** Unpaid-order expiry (Phase 13) — the Settings → Payment Methods
   *  control state: enabled/window plus the last actual sweep. Behind
   *  the Settings entry lock like every full Settings read. */
  async getOrderExpiry(): Promise<OrderExpiryState> {
    const { data } = await apiClient.get<OrderExpiryState>("/settings/order-expiry");
    return data;
  },

  /** Unpaid-order expiry — save the control (Settings save: per-save
   *  password check, Super Admin only). Returns the fresh state. */
  async updateOrderExpiry(
    enabled: boolean,
    hours: number,
    securityPassword: string,
  ): Promise<OrderExpiryState> {
    const { data } = await apiClient.put<OrderExpiryState>("/settings/order-expiry", {
      enabled,
      hours,
      securityPassword,
    });
    return data;
  },

};

/** Unpaid-order expiry state served by GET /settings/order-expiry. */
export interface OrderExpiryState {
  enabled: boolean;
  hours: number;
  lastRun: {
    at: string;
    status: string;
    message: string;
    cancelled: number;
    skipped: number;
  } | null;
}

/** Automatic-backup schedule state served by GET /settings/backup/schedule. */
export interface BackupScheduleState {
  enabled: boolean;
  frequency: "daily" | "weekly";
  hasCronSecret: boolean;
  envCronSecretAccepted: boolean;
  lastRun: { at: string; status: string; message: string } | null;
  nextRunAt: string | null;
  retention: number;
  snapshots: Array<{
    id: string;
    createdAt: string;
    sizeBytes: number;
    offsite: { stored: boolean; error?: string; at?: string } | null;
  }>;
}

/** Per-collection record counts from a backup file (its summary) and
 *  from a restore (what was actually written). */
export interface BackupRestoreCounts {
  settings: number;
  rolePermissions: number;
  products: number;
  categories: number;
  brands: number;
  coupons: number;
  orders: number;
  users: number;
  usersRecreated?: number;
  usersKept?: number;
  reviews: number;
  media: number;
  returns?: number;
  activityLog?: number;
  credentials?: number;
  backupSnapshots?: number;
}
