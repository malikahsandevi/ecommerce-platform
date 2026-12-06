import { SelectOption, FormField } from "@/components/models/FormModal";
import { Download, Plus, RefreshCcwDot } from "lucide-react";
import { formatMoney } from "@/services/currency";
import { readDeviceLanguage, translate } from "@/services/i18n";

export interface OrderUser {
  _id?: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  avatar?: string;
}

export interface OrderLineItem {
  product?: string;
  name?: string;
  sku?: string;
  variant?: string;
  price?: number;
  quantity?: number;
  image?: string;
  /** Set by the admin order read (Part 5): the line's product is
   *  soft-deleted or permanently gone — the detail marks the line
   *  "Deleted" while the name snapshot keeps displaying. */
  productDeleted?: boolean;
}

export interface OrderAddress {
  street?: string;
  city?: string;
  state?: string;
  zipCode?: string;
  country?: string;
}

export interface Order {
  code?: string;
  _id?: string;
  orderNumber?: string;
  user?: OrderUser | string;
  items?: OrderLineItem[];
  subtotal?: number;
  tax?: number;
  shippingCost?: number;
  discount?: number;
  /** Populated coupon reference (code only) when the order used one. */
  coupon?: { code?: string } | string | null;
  total?: number;
  shippingAddress?: OrderAddress;
  billingAddress?: OrderAddress;
  paymentMethod?: string;
  paymentStatus?: string;
  paymentId?: string;
  /** The Stripe refund record the API writes from Stripe's own
   *  responses/webhooks (Phase 6) — empty on orders never refunded
   *  through Stripe, including legacy internally-marked refunds. */
  refundId?: string;
  refundAmount?: number;
  refundCurrency?: string;
  refundStatus?: string;
  refundRequestedAt?: string;
  refundedAt?: string;
  refundSource?: string;
  status?: string;
  shippingCarrier?: string;
  /** The courier profile (Settings → Shipping) this order rides with. */
  courierId?: string;
  trackingNumber?: string;
  shippedAt?: string;
  deliveredAt?: string;
  /** The shipment block the API computes (courier + tracking link). */
  shipment?: {
    courierId?: string;
    courierName?: string;
    trackingNumber?: string;
    /** 'auto' = issued by the courier's API at booking, 'manual' = typed by staff. */
    trackingSource?: string;
    shippedAt?: string | null;
    deliveredAt?: string | null;
    trackingUrl?: string;
  };
  /** The shipping choices priced into this order (server snapshots). */
  shippingMethodId?: string;
  shippingMethodName?: string;
  deliveryOptionId?: string;
  deliveryOptionName?: string;
  deliveryZoneName?: string;
  customerNote?: string;
  createdAt?: string;
}

const customerName = (order: Order): string => {
  if (!order.user || typeof order.user === "string") return "—";
  const name = [order.user.firstName, order.user.lastName].filter(Boolean).join(" ");
  return name || order.user.email || "—";
};

const customerEmail = (order: Order): string =>
  order.user && typeof order.user !== "string" ? order.user.email || "" : "";

// The buyer's uploaded profile photo, when the account has one — the
// stored placeholder value ("default-avatar.png") is not a photo.
const customerAvatar = (order: Order): string | undefined =>
  order.user &&
  typeof order.user !== "string" &&
  order.user.avatar &&
  order.user.avatar !== "default-avatar.png"
    ? order.user.avatar
    : undefined;

const userId = (order: Order): string =>
  typeof order.user === "string" ? order.user : order.user?._id || "";

const addressText = (address?: OrderAddress): string =>
  [address?.street, address?.city, address?.state, address?.zipCode, address?.country]
    .filter(Boolean)
    .join(", ") || "—";

const STATUS_OPTIONS = [
  { label: "Pending", value: "pending" },
  { label: "Processing", value: "processing" },
  { label: "Shipped", value: "shipped" },
  { label: "Delivered", value: "delivered" },
  { label: "Cancelled", value: "cancelled" },
  { label: "Refunded", value: "refunded" },
];

const PAYMENT_STATUS_OPTIONS = [
  { label: "Pending", value: "pending" },
  { label: "Paid", value: "paid" },
  { label: "Failed", value: "failed" },
  { label: "Refunded", value: "refunded" },
];

const PAYMENT_METHOD_OPTIONS = [
  { label: "Cash on Delivery", value: "cod" },
  { label: "Credit / Debit Card", value: "card" },
  { label: "Bank Transfer", value: "bank_transfer" },
  { label: "JazzCash / EasyPaisa", value: "wallet" },
  { label: "Stripe", value: "stripe" },
  { label: "PayPal", value: "paypal" },
];

// Orders placed on the storefront store the payment method's display
// NAME ("Cash on Delivery", "Stripe", …) — the backend keeps it
// verbatim — while this form's select works in option values. Map the
// stored value onto an option value so the Edit form opens showing
// the order's real method instead of the empty placeholder; an
// unrecognised name passes through untouched rather than being
// silently rewritten to COD.
const paymentMethodFormValue = (raw?: string): string => {
  const value = String(raw || "").trim().toLowerCase();
  if (!value) return "cod";
  if (value === "cod" || value.includes("cash on delivery")) return "cod";
  if (value.includes("bank")) return "bank_transfer";
  if (value.includes("jazzcash") || value.includes("easypaisa") || value.includes("wallet")) return "wallet";
  if (value.includes("stripe")) return "stripe";
  if (value.includes("paypal")) return "paypal";
  if (value.includes("card")) return "card";
  return String(raw || "").trim();
};

export const orderConfig = {
  routeTitle: "Orders",

  // Static header-strip label (the old first tab's wording). Display
  // only — status filtering lives in the FilterBar dropdown.
  allLabel: "All Orders",

  // Action Buttons Controls
  buttons: [
    {
      id: "export",
      label: "Export Orders",
      icon: Download,
      variant: "secondary" as const,
      show: true,
      disabled: false,
    },
    {
      id: "new-item",
      label: "Create Order",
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

  // Search Fields (top-level scalar fields of the API records)
  // `user` is the populated customer object — the list search
  // flattens it, so the customer name/email are searchable too.
  searchFields: ["orderNumber", "status", "paymentStatus", "trackingNumber", "code", "user"],

  // Table Headers
  // Alignment overrides: the Customer column holds the customer's
  // name, so it follows the name-column rule (left) even though its
  // key does not end in "name".
  columnAlign: {
    customer: "left",
  },

  columnHeaders: {
    orderNumber: "Order #",
    customer: "Customer",
    totalAmount: "Total",
    paymentStatus: "Payment",
    carrier: "Carrier",
    status: "Status",
  },

  // Sortable header columns (Part 4) — values come from the RAW row.
  sortableColumns: {
    customer: { get: (order: Order) => customerName(order), type: "string" },
    totalAmount: { field: "total", type: "number" },
    paymentStatus: { field: "paymentStatus", type: "string" },
    status: { field: "status", type: "string" },
  },

  // Map Data for CreateTable Component
  mapTableData: (order: Order) => ({
    id: order._id,
    _id: order._id,
    code: order.code,
    orderNumber: order.orderNumber || "—",
    customer: customerName(order),
    userImage: customerAvatar(order),
    totalAmount: formatMoney(order.total ?? 0, 2),
    paymentStatus: (order.paymentStatus || "pending").toUpperCase(),
    carrier: order.shippingCarrier || "—",
    status: order.status || "pending",
  }),

  // Map Data for DetailPanel Component
  mapDetailData: (order: Order) => ({
    id: order._id,
    code: order.code,
    title: `Order ${order.orderNumber || ""}`.trim(),
    // The buyer as the panel's round avatar: their photo when the
    // account has one uploaded, the buyer's initials otherwise — the
    // header always carries the disc.
    imageVariant: "avatar" as const,
    avatarName: customerName(order),
    ...(customerAvatar(order) ? { image: customerAvatar(order) } : {}),
    status: order.status,
    shortDescription: `Customer: ${customerName(order)}${customerEmail(order) ? ` (${customerEmail(order)})` : ""}`,
    attributes: {
      Items: (order.items || [])
        .map((item) => {
          // The line's name is the order-time snapshot (backfilled
          // server-side for legacy lines); a permanently-gone product
          // with no snapshot falls back to its stored id — the line
          // never renders blank. A deleted product's line carries
          // the [Deleted] marker beside the name (Part 5).
          const name = item.name || (item.product ? String(item.product) : "Product");
          const marker = item.productDeleted
            ? ` [${translate(readDeviceLanguage(), "Deleted")}]`
            : "";
          // The line's variant snapshot (Phase 10) rides beside the
          // name so fulfilment sees exactly which combination sold.
          const variant = item.variant ? ` (${item.variant})` : "";
          return `${name}${variant} × ${item.quantity || 1}${marker}`;
        })
        .join(", ") || "—",
      Subtotal: formatMoney(order.subtotal ?? 0, 2),
      Tax: formatMoney(order.tax ?? 0, 2),
      "Shipping Cost": formatMoney(order.shippingCost ?? 0, 2),
      ...(order.coupon && typeof order.coupon === "object" && order.coupon.code
        ? { Coupon: order.coupon.code }
        : {}),
      Discount: formatMoney(order.discount ?? 0, 2),
      Total: formatMoney(order.total ?? 0, 2),
      "Payment Method": (order.paymentMethod || "—").toUpperCase(),
      "Payment Status": (order.paymentStatus || "—").toUpperCase(),
      Carrier: order.shippingCarrier || "—",
      "Tracking Number": order.trackingNumber || "—",
      ...(order.shippingMethodName ? { "Shipping Method": order.shippingMethodName } : {}),
      ...(order.deliveryOptionName ? { "Delivery Option": order.deliveryOptionName } : {}),
      ...(order.deliveryZoneName ? { "Delivery Zone": order.deliveryZoneName } : {}),
      ...(order.shippedAt
        ? { "Shipped At": new Date(order.shippedAt).toLocaleString() }
        : {}),
      ...(order.deliveredAt
        ? { "Delivered At": new Date(order.deliveredAt).toLocaleString() }
        : {}),
      "Shipping Address": addressText(order.shippingAddress),
      "Order Date": order.createdAt ? new Date(order.createdAt).toLocaleDateString() : "—",
    },
  }),

  // Map Data for FormModal (Add/Edit Mode)
  mapFormData: (order?: Order) => {
    if (!order) {
      return {
        orderNumber: `ORD-${Date.now().toString().slice(-6)}`,
        user: "",
        items: [{ product: "", quantity: 1 }],
        status: "pending",
        paymentMethod: "cod",
        paymentStatus: "pending",
        couponCode: "",
        shippingCarrier: "",
        trackingNumber: "",
        shippingMethodId: "",
        deliveryOptionId: "",
        shippingStreet: "",
        shippingCity: "",
        shippingState: "",
        shippingZip: "",
        shippingCountry: "Pakistan",
      };
    }

    return {
      _id: order._id,
      orderNumber: order.orderNumber || "",
      user: userId(order),
      // Every line the order carries (shown read-only while editing —
      // an order's items are fixed at creation).
      items: (order.items || []).map((item) => ({
        product: typeof item?.product === "string" ? item.product : "",
        quantity: item?.quantity || 1,
        variant: item?.variant || "",
        // The line's own order-time snapshots: the read-only editor
        // prices from these (the order's real totals), not from the
        // live catalogue — a repriced, variant-mismatched or deleted
        // product must not turn the order's totals into Rs 0.00.
        price: typeof item?.price === "number" ? item.price : undefined,
        name: item?.name || "",
      })),
      status: order.status || "pending",
      paymentMethod: paymentMethodFormValue(order.paymentMethod),
      paymentStatus: order.paymentStatus || "pending",
      shippingCarrier: order.shippingCarrier || "",
      trackingNumber: order.trackingNumber || "",
      shippingMethodId: order.shippingMethodId || "",
      deliveryOptionId: order.deliveryOptionId || "",
      shippingStreet: order.shippingAddress?.street || "",
      shippingCity: order.shippingAddress?.city || "",
      shippingState: order.shippingAddress?.state || "",
      shippingZip: order.shippingAddress?.zipCode || "",
      shippingCountry: order.shippingAddress?.country || "Pakistan",
    };
  },

  // Table Filters — order status (the Order.status enum) + payment status.
  filters: [
    {
      id: "status",
      placeholder: "All Statuses",
      options: [
        { label: "All Statuses", value: "all" },
        ...STATUS_OPTIONS,
      ],
    },
    {
      id: "paymentStatus",
      placeholder: "Payment Status",
      options: [
        { label: "All Payments", value: "all" },
        { label: "Pending", value: "pending" },
        { label: "Paid", value: "paid" },
        { label: "Failed", value: "failed" },
        { label: "Refunded", value: "refunded" },
      ],
    },
  ],

  statusOptions: STATUS_OPTIONS as SelectOption[],

  // Dynamic FormModal Schema Definition
  formFields: [
    // Section 1: Order
    {
      name: "orderNumber",
      label: "Order Number",
      type: "text",
      required: true,
      colSpan: 1,
      placeholder: "e.g. ORD-1001",
      section: "Order",
    },
    {
      name: "status",
      label: "Order Status",
      type: "select",
      required: true,
      colSpan: 1,
      options: STATUS_OPTIONS,
      section: "Order",
    },
    {
      name: "user",
      label: "Customer",
      type: "select",
      required: true,
      colSpan: 2,
      placeholder: "Select a customer",
      section: "Order",
    },

    // Section 2: Items (any number of lines for manual orders)
    {
      name: "items",
      label: "Items",
      type: "order-items",
      colSpan: 4,
      helperText: "Used when creating a new order. Prices are taken from the products.",
      section: "Item",
    },

    // Section 3: Payment
    {
      name: "paymentMethod",
      label: "Payment Method",
      type: "select",
      required: true,
      colSpan: 1,
      options: PAYMENT_METHOD_OPTIONS,
      section: "Payment",
    },
    {
      name: "paymentStatus",
      label: "Payment Status",
      type: "select",
      required: true,
      colSpan: 1,
      options: PAYMENT_STATUS_OPTIONS,
      section: "Payment",
    },
    {
      name: "couponCode",
      label: "Coupon Code",
      type: "coupon",
      colSpan: 2,
      placeholder: "Enter a coupon code",
      helperText: "Optional. Apply validates the code against the item subtotal; the discount is taken off the order total.",
      section: "Payment",
    },

    // Section 4: Fulfilment
    {
      name: "shippingCarrier",
      label: "Courier / Carrier",
      type: "text",
      colSpan: 1,
      placeholder: "e.g. TCS",
      section: "Fulfilment",
    },
    {
      name: "trackingNumber",
      label: "Tracking Number",
      type: "text",
      colSpan: 1,
      placeholder: "e.g. TRK-98765432",
      section: "Fulfilment",
    },
    {
      name: "shippingMethodId",
      label: "Shipping Method",
      type: "select",
      colSpan: 1,
      placeholder: "Select a shipping method",
      section: "Fulfilment",
    },
    {
      name: "deliveryOptionId",
      label: "Delivery Option",
      type: "select",
      colSpan: 1,
      placeholder: "Select a delivery option",
      section: "Fulfilment",
    },
    {
      // The live shipping quote for the lines + choices above
      // (create mode only; the server recomputes at placement).
      name: "shippingQuote",
      label: "Shipping",
      type: "shipping-quote",
      colSpan: 4,
      section: "Fulfilment",
    },

    // Section 5: Shipping Address
    {
      name: "shippingStreet",
      label: "Street Address",
      type: "text",
      colSpan: 2,
      placeholder: "e.g. House 45, Street 10",
      section: "Shipping Address",
    },
    {
      name: "shippingCity",
      label: "City",
      type: "text",
      colSpan: 1,
      placeholder: "e.g. Rahim Yar Khan",
      section: "Shipping Address",
    },
    {
      name: "shippingState",
      label: "State / Province",
      type: "text",
      colSpan: 1,
      placeholder: "e.g. Punjab",
      section: "Shipping Address",
    },
    {
      name: "shippingZip",
      label: "Postal / Zip Code",
      type: "text",
      colSpan: 1,
      placeholder: "e.g. 64200",
      section: "Shipping Address",
    },
    {
      name: "shippingCountry",
      label: "Country",
      type: "text",
      colSpan: 1,
      placeholder: "e.g. Pakistan",
      section: "Shipping Address",
    },
  ] as FormField[],
};
