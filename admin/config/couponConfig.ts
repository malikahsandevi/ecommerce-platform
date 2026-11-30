import { SelectOption, FormField } from "@/components/models/FormModal";
import { Download, Plus, RefreshCcwDot } from "lucide-react";
import { formatMoney, getCurrencySymbol } from "@/services/currency";

export interface Coupon {
  _id?: string;
  id: number;
  /** Generated 6-char public ID — distinct from `code`, the redeem code. */
  publicId?: string;
  code: string;
  type: "percentage" | "fixed_amount" | "free_shipping" | string;
  value: number | string;
  discountType?: "percentage" | "fixed" | "free_shipping" | string;
  discountValue?: number | string;
  minPurchaseAmount?: number;
  /** Phase 7: minimum order amount — null/blank = no minimum,
   *  measured on the eligible lines' subtotal. Canonical name;
   *  minPurchaseAmount is its legacy mirror. */
  minOrderAmount?: number | null;
  /** Phase 7: only a signed-in customer's very first order. */
  firstOrderOnly?: boolean;
  maxDiscountAmount?: number;
  /** null = no limit (shown "--"); 0 = the coupon can never be used. */
  usageLimit?: number | null;
  /** Same semantics as usageLimit, counted per customer. */
  perCustomerLimit?: number | null;
  /** Scoping: populated records from the API, or plain ids. Empty = no restriction. */
  applicableProducts?: Array<string | { _id: string; name?: string }>;
  applicableCategories?: Array<string | { _id: string; name?: string }>;
  applicableUsers?: Array<
    string | { _id: string; name?: string; firstName?: string; lastName?: string; email?: string }
  >;
  usedCount: number;
  startDate: string;
  endDate: string;
  validFrom?: string;
  validUntil?: string;
  isActive?: boolean;
  /** Distribution: listed as a public offer on the storefront. */
  showOnStorefront?: boolean;
  /** Distribution: THE welcome coupon (only one — setting this
   *  unsets it on every other coupon, enforced server-side). */
  isWelcome?: boolean;
  status: "active" | "expired" | "disabled" | string;
  description?: string;
  createdAt?: string;
}

const getDiscountType = (coupon: Coupon) =>
  coupon.discountType || (coupon.type === "fixed_amount" ? "fixed" : coupon.type);

const getDiscountValue = (coupon: Coupon): number => {
  const value = coupon.discountValue ?? coupon.value ?? 0;
  const numericValue = typeof value === "number" ? value : Number(value);
  return Number.isFinite(numericValue) ? numericValue : 0;
};

/** Display name of one scoping entry — populated record or bare id. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const scopeEntryName = (entry: any): string => {
  if (!entry) return "";
  if (typeof entry === "string") return entry;
  return (
    entry.name ||
    [entry.firstName, entry.lastName].filter(Boolean).join(" ") ||
    entry.email ||
    String(entry._id || "")
  );
};

/** "Name, Name" for a scoping list, or the all-of-them label when empty. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const scopeListLabel = (list: any, allLabel: string): string => {
  const entries = Array.isArray(list) ? list : [];
  if (!entries.length) return allLabel;
  return entries.map(scopeEntryName).filter(Boolean).join(", ");
};

/** Ids of a scoping list, whether it arrives populated or as bare ids. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const scopeIds = (list: any): string[] =>
  (Array.isArray(list) ? list : [])
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .map((entry: any) =>
      typeof entry === "string" ? entry : String(entry?._id || "")
    )
    .filter(Boolean);

const COUPON_DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Coupon expiry — the ONE rule, shared with the server resolver
 * (backend/utils/coupon.js) and resourceRegistry's adaptRow: a
 * date-only validUntil (stored at exactly UTC midnight — what the
 * form's date input saves) covers that whole day and expires at its
 * END; a validUntil carrying a time compares exactly. Without this,
 * a coupon set to end today showed "expired" from the first minute
 * of its last day while the server still honoured it.
 */
export const couponExpired = (validUntil?: string | null, now = new Date()): boolean => {
  if (!validUntil) return false;
  const end = new Date(validUntil).getTime();
  if (Number.isNaN(end)) return false;
  const dateOnly = end % COUPON_DAY_MS === 0;
  return now.getTime() > (dateOnly ? end + COUPON_DAY_MS - 1 : end);
};

const getCouponStatus = (coupon: Coupon) => {
  if (coupon.status) return coupon.status;
  if (coupon.isActive === false) return "disabled";
  return couponExpired(coupon.validUntil) ? "expired" : "active";
};

export const couponConfig = {
  routeTitle: "Coupons",

  // Static header-strip label (the old first tab's wording). Display
  // only — status filtering lives in the FilterBar dropdown.
  allLabel: "All Coupons",

  // Action Buttons
  buttons: [
    {
      id: "export",
      label: "Export Coupons",
      icon: Download,
      variant: "secondary" as const,
      show: true,
      disabled: false,
    },
    {
      id: "new-item",
      label: "Add Coupon",
      icon: Plus,
      variant: "primary" as const,
      show: true,
      disabled: false,
    },
    {
      id: "refresh",
      label: "Refresh Data",
      icon: RefreshCcwDot,
      variant: "primary" as const,
      show: true,
      disabled: false,
    },
  ],

  // Search Fields
  searchFields: ["code", "publicId", "discountType", "description"],

  // Table Column Labels
  columnHeaders: {
    code: "Code",
    type: "Type",
    value: "Value",
    usage: "Usage",
    status: "Status",
  },

  // Sortable header columns (Part 4) — values come from the RAW row
  // (Value sorts by the numeric discount, not the formatted cell).
  sortableColumns: {
    value: { get: (coupon: Coupon) => getDiscountValue(coupon), type: "number" },
    status: { get: (coupon: Coupon) => getCouponStatus(coupon), type: "string" },
  },

  // Map Data for CreateTable Component
  mapTableData: (coupon: Coupon) => ({
    id: coupon._id || String(coupon.id),
    _id: coupon._id,
    publicId: coupon.publicId,
    code: coupon.code,
    type: getDiscountType(coupon) === "free_shipping"
      ? "Free Shipping"
      : getDiscountType(coupon) === "percentage" ? "Percentage (%)" : `Fixed Amount (${getCurrencySymbol()})`,
    value: getDiscountType(coupon) === "free_shipping"
      ? "Free shipping"
      : getDiscountType(coupon) === "percentage"
        ? `${getDiscountValue(coupon)}%`
        : formatMoney(getDiscountValue(coupon), 2),
    usage: `${coupon.usedCount} / ${coupon.usageLimit ?? "--"}`,
    status: getCouponStatus(coupon),
  }),

  // Map Data for DetailPanel Component
  mapDetailData: (coupon: Coupon) => ({
    id: coupon._id || String(coupon.id),
    publicId: coupon.publicId,
    title: `Code: ${coupon.code}`,
    status: getCouponStatus(coupon),
    shortDescription: coupon.description || (getDiscountType(coupon) === "free_shipping"
      ? "Discount: Free shipping"
      : `Discount: ${getDiscountType(coupon) === "percentage" ? `${getDiscountValue(coupon)}%` : formatMoney(getDiscountValue(coupon), 2)}`),
    attributes: {
      "Coupon Code": coupon.code,
      "Discount Type": getDiscountType(coupon)?.toUpperCase() || "N/A",
      "Discount Value": getDiscountType(coupon) === "free_shipping" ? "Free shipping" : getDiscountType(coupon) === "percentage" ? `${getDiscountValue(coupon)}%` : formatMoney(getDiscountValue(coupon), 2),
      "Min Order Amount": (coupon.minOrderAmount ?? coupon.minPurchaseAmount) ? formatMoney((coupon.minOrderAmount ?? coupon.minPurchaseAmount) as number, 2) : "None",
      "First Order Only": coupon.firstOrderOnly ? "Yes" : "No",
      "Max Discount": coupon.maxDiscountAmount ? formatMoney(coupon.maxDiscountAmount, 2) : "N/A",
      "Usage Limit": `${coupon.usedCount} / ${coupon.usageLimit ?? "--"}`,
      // No hyphen: the DetailPanel inserts a space before capitals in
      // attribute keys, which would split "Per-Customer" apart.
      "Per Customer Limit": coupon.perCustomerLimit ?? "--",
      "Applies To Products": scopeListLabel(coupon.applicableProducts, "All products"),
      "Applies To Categories": scopeListLabel(coupon.applicableCategories, "All categories"),
      "Applies To Customers": scopeListLabel(coupon.applicableUsers, "All customers"),
      "Start Date": (coupon.validFrom || coupon.startDate) ? new Date(coupon.validFrom || coupon.startDate).toLocaleDateString() : "N/A",
      "End Date": (coupon.validUntil || coupon.endDate) ? new Date(coupon.validUntil || coupon.endDate).toLocaleDateString() : "N/A",
      "Show on Storefront": coupon.showOnStorefront ? "Yes" : "No",
      "Welcome Coupon": coupon.isWelcome ? "Yes" : "No",
    },
    description: coupon.description || "",
  }),

  // Map Data for FormModal (Add/Edit Mode)
  mapFormData: (coupon?: Coupon) => {
    if (!coupon) {
      return {
        code: "",
        discountType: "percentage",
        discountValue: 10,
        // Blank = no minimum (stored null); 0 would also mean none,
        // so a new coupon starts blank like the usage limits.
        minOrderAmount: "",
        firstOrderOnly: false,
        maxDiscountAmount: 0,
        // Blank = no limit (stored null, shown "--"); 0 would make
        // the coupon unusable, so a new coupon starts unlimited.
        usageLimit: "",
        perCustomerLimit: "",
        applicableProducts: [],
        applicableCategories: [],
        applicableUsers: [],
        validFrom: new Date().toISOString().split("T")[0],
        validUntil: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().split("T")[0],
        isActive: true,
        showOnStorefront: false,
        isWelcome: false,
        description: "",
      };
    }

    return {
      _id: coupon._id,
      id: coupon.id,
      code: coupon.code || "",
      discountType: coupon.discountType || (coupon.type === "fixed_amount" ? "fixed" : coupon.type) || "percentage",
      discountValue: coupon.discountValue ?? coupon.value ?? 0,
      // null (no minimum) edits as blank; a stored amount stays.
      minOrderAmount: coupon.minOrderAmount ?? coupon.minPurchaseAmount ?? "",
      firstOrderOnly: coupon.firstOrderOnly ?? false,
      maxDiscountAmount: coupon.maxDiscountAmount || 0,
      // null (no limit) edits as blank; a stored 0 stays 0 (dead).
      usageLimit: coupon.usageLimit ?? "",
      perCustomerLimit: coupon.perCustomerLimit ?? "",
      applicableProducts: scopeIds(coupon.applicableProducts),
      applicableCategories: scopeIds(coupon.applicableCategories),
      applicableUsers: scopeIds(coupon.applicableUsers),
      validFrom: coupon.validFrom || coupon.startDate || "",
      validUntil: coupon.validUntil || coupon.endDate || "",
      isActive: coupon.isActive ?? coupon.status !== "disabled",
      showOnStorefront: coupon.showOnStorefront ?? false,
      isWelcome: coupon.isWelcome ?? false,
      description: coupon.description || "",
    };
  },

  // Table Filters — derived status (active/expired/disabled) + discount type.
  filters: [
    {
      id: "status",
      placeholder: "All Statuses",
      options: [
        { label: "All Statuses", value: "all" },
        { label: "Active", value: "active" },
        { label: "Expired", value: "expired" },
        { label: "Disabled", value: "disabled" },
      ],
    },
    {
      id: "discountType",
      placeholder: "Discount Type",
      options: [
        { label: "All Types", value: "all" },
        { label: "Percentage", value: "percentage" },
        { label: "Fixed Amount", value: "fixed" },
        { label: "Free Shipping", value: "free_shipping" },
      ],
    },
  ],

  // FormModal Dropdown Options
  categoryOptions: [
    { label: "Percentage (%)", value: "percentage" },
    { label: "Fixed Amount ($)", value: "fixed" },
    { label: "Free Shipping", value: "free_shipping" },
  ] as SelectOption[],

  brandOptions: [
    { label: "Unlimited Usage", value: "unlimited" },
    { label: "Limited Usage", value: "limited" },
  ] as SelectOption[],

  statusOptions: [
    { label: "Active", value: "active" },
    { label: "Expired", value: "expired" },
    { label: "Disabled", value: "disabled" },
  ] as SelectOption[],

  // Dynamic FormModal Schema Definition
  formFields: [
    // Section 1: Coupon Basics
    {
      name: "code",
      label: "Coupon Code",
      type: "text",
      required: true,
      colSpan: 2,
      placeholder: "e.g. SUMMER2026",
      section: "Coupon Details",
    },
    {
      name: "discountType",
      label: "Discount Type",
      type: "select",
      required: true,
      colSpan: 1,
      options: [
        { label: "Percentage (%)", value: "percentage" },
        { label: "Fixed Amount ($)", value: "fixed" },
        { label: "Free Shipping", value: "free_shipping" },
      ],
      section: "Coupon Details",
    },
    {
      name: "discountValue",
      label: "Discount Value (% or $)",
      type: "number",
      required: true,
      min: 0,
      colSpan: 1,
      helperText: "Free shipping coupons carry no discount value — they make shipping free.",
      section: "Coupon Details",
    },
    {
      name: "isActive",
      label: "Coupon Active",
      type: "switch",
      colSpan: 2,
      section: "Coupon Details",
    },

    // Section 2: Limits & Conditions
    {
      name: "minOrderAmount",
      label: "Minimum Order Amount ($)",
      type: "number",
      min: 0,
      colSpan: 1,
      helperText: "Leave blank for no minimum. Measured on the eligible items' subtotal.",
      section: "Discount Rules & Limits",
    },
    {
      name: "firstOrderOnly",
      label: "First Order Only",
      type: "switch",
      colSpan: 1,
      helperText: "Only a signed-in customer placing their very first order can use this coupon.",
      section: "Discount Rules & Limits",
    },
    {
      name: "maxDiscountAmount",
      label: "Max Discount Ceiling ($)",
      type: "number",
      min: 0,
      colSpan: 1,
      section: "Discount Rules & Limits",
    },
    {
      name: "usageLimit",
      label: "Total Usage Limit",
      type: "number",
      min: 0,
      colSpan: 1,
      helperText: "Leave blank for unlimited use.",
      section: "Discount Rules & Limits",
    },
    {
      name: "perCustomerLimit",
      label: "Per-Customer Limit",
      type: "number",
      min: 0,
      colSpan: 1,
      helperText: "Leave blank for no per-customer limit.",
      section: "Discount Rules & Limits",
    },

    // Section 3: Applicability (scoping) — empty means no restriction
    {
      name: "applicableProducts",
      label: "Applicable Products",
      type: "multi-select",
      colSpan: 4,
      placeholder: "Add a product",
      helperText: "Leave empty to apply to all products.",
      section: "Applies To",
    },
    {
      name: "applicableCategories",
      label: "Applicable Categories",
      type: "multi-select",
      colSpan: 4,
      placeholder: "Add a category",
      helperText: "Leave empty to apply to all categories.",
      section: "Applies To",
    },
    {
      name: "applicableUsers",
      label: "Applicable Users",
      type: "multi-select",
      colSpan: 4,
      placeholder: "Add a customer",
      helperText: "Leave empty to apply to all customers.",
      section: "Applies To",
    },

    // Section 3: Dates & Description
    {
      name: "validFrom",
      label: "Valid From (Start Date)",
      type: "date",
      required: true,
      colSpan: 2,
      section: "Validity Schedule",
    },
    {
      name: "validUntil",
      label: "Valid Until (End Date)",
      type: "date",
      required: true,
      colSpan: 2,
      section: "Validity Schedule",
    },
    {
      name: "description",
      label: "Campaign Description",
      type: "textarea",
      rows: 2,
      colSpan: 4,
      placeholder: "e.g. 15% discount for summer promotional sale...",
      section: "Validity Schedule",
    },

    // Section 4: Distribution — how customers GET this coupon
    // without the admin handing it out one by one.
    {
      name: "showOnStorefront",
      label: "Show on Storefront",
      type: "switch",
      colSpan: 2,
      helperText: "Listed as a public offer on the cart and checkout pages, with its code and an Apply button.",
      section: "Distribution",
    },
    {
      name: "isWelcome",
      label: "Welcome Coupon",
      type: "switch",
      colSpan: 2,
      helperText: "Given automatically to every new customer at signup. Only one coupon can be the welcome coupon — turning this on turns it off for any other.",
      section: "Distribution",
    },
  ] as FormField[],
};