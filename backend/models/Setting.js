const mongoose = require("mongoose");

// One integration entry (a configured service). The same shape backs
// the live `integrations` array and the `deletedIntegrations` trash
// below, so an entry can move between them without losing a field.
const integrationEntrySchema = new mongoose.Schema(
  {
    usageType: {
      type: String,
      enum: [
        "STORAGE",
        "PAYMENT",
        "SMS_NOTIFICATION",
        "EMAIL",
        "AUTH",
        "SHIPPING",
        "ANALYTICS",
        "MAPS",
        "API",
        "CUSTOM",
      ],
      required: true,
    },
    // Preset sub-service id from the catalogue (e.g. "stripe",
    // "twilio", "custom"); "" for legacy generic connectors.
    subService: { type: String, default: "" },
    serviceSlug: { type: String, required: true, trim: true }, // Unique identifier (e.g. "my-sms-api")
    title: { type: String, required: true }, // Name given by Admin
    baseUrl: { type: String, default: "", trim: true }, // API Base URL (presets: forced server-side to the definition's fixed base)
    // Preset credential/config values, keyed by the definition's
    // field keys. Secret values are masked on every API read.
    fields: { type: Map, of: String, default: {} },
    // CUSTOM entries: admin-defined key-value pairs; pairs flagged
    // secret are masked on read and kept when re-saved as the mask.
    customFields: [
      {
        key: { type: String, default: "" },
        value: { type: String, default: "" },
        secret: { type: Boolean, default: false },
        // A pair toggled OFF stays saved on the entry but is NOT
        // part of its effective config — the gate's entryValues
        // skips it, so the runner never sees or sends it.
        isActive: { type: Boolean, default: true },
      },
    ],
    authType: {
      type: String,
      enum: ["API_KEY", "BEARER_TOKEN", "BASIC", "CUSTOM_HEADER", "NONE"],
      default: "NONE",
    },
    authCredentials: {
      apiKey: { type: String, default: "" },
      headerKey: { type: String, default: "Authorization" }, // Custom Header Name
      username: { type: String, default: "" },
      password: { type: String, default: "" },
    },
    globalHeaders: { type: Map, of: String, default: {} },
    endpoints: [
      {
        name: { type: String, required: true }, // Action Name e.g. "send_otp"
        path: { type: String, required: true }, // Endpoint Path e.g. "/v1/send"
        method: {
          type: String,
          enum: ["GET", "POST", "PUT", "DELETE", "PATCH"],
          default: "POST",
        },
        defaultHeaders: { type: Map, of: String, default: {} },
        responseMapping: {
          successField: { type: String, default: "" },
          dataField: { type: String, default: "" }, // e.g. "data.url"
          errorField: { type: String, default: "" },
        },
      },
    ],
    webhooks: [
      {
        event: { type: String, required: true }, // e.g. order.created
        url: { type: String, required: true },
        isActive: { type: Boolean, default: true },
      },
    ],
    isConnected: { type: Boolean, default: true },
    // Soft-delete stamps (Settings → Deleted Items): set only while
    // the entry waits in `deletedIntegrations` below.
    deletedAt: { type: Date, default: null },
    deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
);

// ── Shipping centre sub-documents (Settings → Shipping) ───────────
// The Shipping tab is ONE management centre with three sides —
// methods & rates, delivery options & areas, and couriers &
// automation — and all of it lives here, in the settings store, so
// the admin panel, the order flow and the future storefront checkout
// all read the same configuration. Every entry carries a stable
// string `id` (its identity across saves); `_id` is off because the
// string id is the only identity these entries need.
const courierProfileSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    // Public tracking page pattern; "{tracking}" is replaced with
    // the order's tracking number wherever a tracking link is built.
    trackingUrlTemplate: { type: String, default: "", trim: true },
    // Optional live-tracking API (utils/courierSync): the generic
    // adapter calls GET {apiBaseUrl}/tracking/{trackingNumber} with
    // the key (or username + password) as the credential. All three
    // credential fields are masked on every settings read.
    apiBaseUrl: { type: String, default: "", trim: true },
    apiKey: { type: String, default: "" },
    apiUsername: { type: String, default: "" },
    apiPassword: { type: String, default: "" },
    // Auto-booking (utils/courierBooking): when an order riding with
    // this courier is confirmed, the shipment is booked through the
    // courier's API and the returned tracking number is saved to the
    // order. Default ON — it only ever runs while API credentials are
    // configured; OFF restores the manual flow (staff record the
    // courier-issued number by hand, exactly as before).
    autoBooking: { type: Boolean, default: true },
    // Pickup details sent with every booking — where the courier
    // collects this store's parcels from.
    pickupName: { type: String, default: "", trim: true },
    pickupPhone: { type: String, default: "", trim: true },
    pickupAddress: { type: String, default: "", trim: true },
    pickupCity: { type: String, default: "", trim: true },
    isActive: { type: Boolean, default: true },
    isBuiltIn: { type: Boolean, default: false },
  },
  { _id: false },
);

const shippingMethodSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    charge: { type: Number, default: 0 },
    // Free when the order subtotal reaches this amount; null = this
    // method is never free.
    freeAbove: { type: Number, default: null },
    estimatedDays: { type: String, default: "", trim: true },
    isActive: { type: Boolean, default: true },
  },
  { _id: false },
);

const deliveryOptionSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    // Added to (or taken off) the shipping charge; pickup options
    // ignore it — a pickup order never pays shipping.
    chargeAdjustment: { type: Number, default: 0 },
    isPickup: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true },
    isBuiltIn: { type: Boolean, default: false },
  },
  { _id: false },
);

const deliveryZoneSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    cities: { type: [String], default: [] },
    // This zone's own shipping charge for its cities; null = the
    // chosen method's charge applies.
    chargeOverride: { type: Number, default: null },
    isActive: { type: Boolean, default: true },
  },
  { _id: false },
);

const settingSchema = new mongoose.Schema(
  {
    // 1. General Settings
    general: {
      storeName: { type: String, default: "" },
      storeTagline: { type: String, default: "" },
      storeEmail: { type: String, default: "" },
      phone: { type: String, default: "" },
      // Public contact channels served by the storefront config
      // (hide-if-empty on the storefront: a blank field is simply
      // not rendered). WhatsApp is the number shoppers message;
      // workingHours is free text like "Mon–Sat, 9am–9pm".
      whatsapp: { type: String, default: "" },
      workingHours: { type: String, default: "" },
      socialFacebook: { type: String, default: "" },
      socialInstagram: { type: String, default: "" },
      socialTiktok: { type: String, default: "" },
      timeZone: { type: String, default: "Asia/Karachi" },
      language: { type: String, default: "English" },
      // ISO 4217 code of the store's currency. The admin formats every
      // money figure with this currency's symbol; stored amounts are
      // plain numbers and are never converted.
      currency: { type: String, default: "PKR" },
      // Display-currency conversion: rates the owner sets by hand
      // (1 unit of store currency = rate units of the display
      // currency). Storefront prices can be VIEWED converted;
      // orders always charge in the store currency.
      exchangeRates: [
        {
          code: { type: String, required: true },
          rate: { type: Number, required: true },
        },
      ],
      // Returns window (Phase 11): days after delivery during which
      // a customer may request a return. Default 14.
      returnWindowDays: { type: Number, default: 14 },
      // Admin-set revenue goal for the current calendar month, shown as
      // the gauge on the dashboard. 0 means "not set".
      monthlyTarget: { type: Number, default: 0 },
      logo: { type: String, default: "" },
      favicon: { type: String, default: "" },
      // Footer "about" paragraph (Page Management → Footer block).
      // Empty keeps the storefront's built-in line.
      footerText: { type: String, default: "", trim: true },
    },

    // 2. Store Information
    storeInfo: {
      businessName: { type: String, default: "" },
      businessType: { type: String, default: "" },
      taxId: { type: String },
      website: { type: String, default: "" },
      address: {
        addressLine1: { type: String, default: "" },
        addressLine2: { type: String },
        city: { type: String },
        state: { type: String },
        postalCode: { type: String },
        country: { type: String },
      },
    },

    // 3. Payment Methods
    paymentMethods: [
      {
        name: { type: String, required: true }, // e.g. Stripe, PayPal, Cash on Delivery
        description: { type: String },
        enabled: { type: Boolean, default: true },
      },
    ],

    // 3a. LEGACY — Phase A gateway enablement flags. RETIRED
    // 2026-12-07 (owner's order): the flags duplicated the service
    // cards' own Active toggles, so the admin block was removed
    // and NOTHING reads this field any more — a gateway is
    // available exactly when its card in Settings → Payment
    // Methods is configured AND active (utils/paymentProviders).
    // The schema stays so stored documents keep loading and
    // saving exactly as before; the values are inert.
    paymentGateways: {
      stripeEnabled: { type: Boolean, default: false },
      paypalEnabled: { type: Boolean, default: false },
    },

    // 4. Shipping Settings — the Shipping centre (see the
    // sub-document schemas above). The first three fields are the
    // LEGACY shape, kept stored and untouched: nothing reads them
    // any more, the centre below replaced them. The `*Initialized`
    // flags distinguish "never configured" (reads serve the
    // built-in defaults from utils/shipping.js) from "staff saved
    // this list, possibly empty" (the stored list rules).
    shipping: {
      zones: [
        {
          name: { type: String, required: true }, // e.g. Pakistan, Europe
          regions: [String],
          rate: { type: Number, required: true },
          isActive: { type: Boolean, default: true },
        },
      ],
      freeShippingThreshold: { type: Number, default: 100 },
      defaultShippingMethod: { type: String, default: "Standard Shipping" },
      // Side 1 — methods & rates.
      methods: { type: [shippingMethodSchema], default: [] },
      defaultMethodId: { type: String, default: "" },
      // Side 2 — delivery options & areas.
      deliveryOptions: { type: [deliveryOptionSchema], default: [] },
      deliveryZones: { type: [deliveryZoneSchema], default: [] },
      defaultDeliveryOptionId: { type: String, default: "home-delivery" },
      deliveryInitialized: { type: Boolean, default: false },
      // Side 3 — couriers & automation.
      couriers: { type: [courierProfileSchema], default: [] },
      couriersInitialized: { type: Boolean, default: false },
      defaultCourierId: { type: String, default: "" },
      autoAssignCourier: { type: Boolean, default: true },
      codPaidOnDelivery: { type: Boolean, default: true },
    },

    // 5. Notifications
    notifications: {
      newOrder: { type: Boolean, default: true },
      lowStock: { type: Boolean, default: true },
      customerMessages: { type: Boolean, default: true },
      marketingUpdates: { type: Boolean, default: false },
      systemNotifications: { type: Boolean, default: true },
    },

    // 6. UPDATED: Universal / Dynamic Integrations (Zero-Selection Architecture)
    // Entries are catalogue-driven (backend/config/services): `subService`
    // names a preset definition whose credential fields render dynamically
    // and whose values live in `fields`; CUSTOM entries carry admin-defined
    // `customFields` key-value pairs instead. A service is used only when
    // configured AND its `isConnected` activation toggle is ON — the gate
    // is config/services/index.js.
    integrations: [integrationEntrySchema],

    // 6a. Deleted Items for integration entries: removing an entry
    // moves it here (soft delete) instead of dropping it — it stops
    // being effective at once, exactly like a removal, and waits here
    // for Restore or permanent deletion from Settings → Deleted
    // Items. The settings reads never serve this array.
    deletedIntegrations: [integrationEntrySchema],


    // 6b. Storage management — which configured storage entry receives
    // NEW uploads (the serviceSlug of an integrations entry). Empty =
    // the original (first) Cloudinary entry, so behaviour is unchanged
    // until the admin picks another entry on the Media page.
    storage: {
      uploadTarget: { type: String, default: "" },
    },

    // 7. Appearance
    appearance: {
      theme: {
        type: String,
        enum: ["Light", "Dark", "System"],
        default: "Light",
      },
      compactSidebar: { type: Boolean, default: false },
      showBreadcrumbs: { type: Boolean, default: true },
      enableAnimations: { type: Boolean, default: true },
      // Theme colors — LEGACY per-target hexes, kept readable as the
      // migration source only: palette resolution falls back to the
      // palette whose primary matches adminColor (then
      // storefrontColor) when no palette id is stored yet.
      adminColor: { type: String, default: "" },
      storefrontColor: { type: String, default: "" },
      // Theme palette (Ahsan's redesign): ONE ready-made palette —
      // a whole set of primary/secondary/text/background colors from
      // backend/config/palettes.js — colours BOTH the admin panel
      // and the storefront together ("dono ko aik hi colors apply
      // hongy"). Empty string = nothing kept yet (resolution falls
      // back to the legacy hexes, then the default palette).
      palette: { type: String, default: "" },
      // The palettes actually KEPT most recently (ids, most recent
      // first, max 4) — the Appearance "Last used" circles.
      paletteLastUsed: { type: [String], default: [] },
      // Universal theme MODE ("dark" | "light"; empty = unset): the
      // Setting doc is the single source of truth for the admin
      // theme across every browser and device — the on-load
      // appearance fetch applies this mode (and the kept palette)
      // over whatever a device has cached locally, then rewrites
      // the cache from the doc. Written by the TopBar theme toggle.
      mode: { type: String, enum: ["dark", "light", ""], default: "" },
    },

    // 8. Backup & Recovery — automatic (scheduled) backups.
    // Manual backups are download-only and never persisted; the
    // AUTOMATIC schedule lives here, in the Settings store, like
    // every other store configuration. `cronSecret` is the bearer
    // secret the scheduled caller (Vercel Cron) must present to
    // POST/GET /api/backup/cron — generated server-side, shown ONCE
    // to the Super Admin at generation time, and never served again
    // (settings reads strip it; the schedule endpoint reports only
    // whether one is set). Ships DISABLED: nothing runs until the
    // owner enables it in Settings → Backup.
    backup: {
      autoEnabled: { type: Boolean, default: false },
      frequency: { type: String, enum: ["daily", "weekly"], default: "daily" },
      cronSecret: { type: String, default: "" },
      // The last ACTUAL automatic attempt (a skip is not an attempt):
      // status "success" | "failed", with a short human message.
      lastAutoRun: {
        at: { type: Date, default: null },
        status: { type: String, default: "" },
        message: { type: String, default: "" },
      },
    },

    // 9. Stripe unpaid-order auto-expiry (Phase 13) — a storefront
    // order placed with Stripe whose payment never arrives sits
    // "pending" forever, holding its reserved stock and its counted
    // coupon redemption. When enabled, the daily cron sweep
    // (GET|POST /api/cron/order-expiry, same cron secret as the
    // backup schedule) cancels every such order older than `hours`
    // through the REAL cancel path, so stock and coupon release
    // exactly as a manual cancel releases them. Ships DISABLED:
    // nothing is ever auto-cancelled until the owner enables it
    // here (Settings → Payment Methods) — live has real pending
    // orders whose fate is the owner's call, not the sweep's.
    orderExpiry: {
      enabled: { type: Boolean, default: false },
      // Hours an unpaid Stripe order may sit before it expires.
      hours: { type: Number, default: 24 },
      // The last ACTUAL sweep (a disabled skip is not a run):
      // status "success" | "failed", with the run's counts.
      lastRun: {
        at: { type: Date, default: null },
        status: { type: String, default: "" },
        message: { type: String, default: "" },
        cancelled: { type: Number, default: 0 },
        skipped: { type: Number, default: 0 },
      },
    },
    // 10. Security — RETIRED store-wide two-factor flag (owner's
    // order, 2026-12-08). This document briefly carried a global
    // twoFactorRequired switch; the owner replaced it the same day
    // with a PER-USER requirement on each staff account
    // (User.twoFactorRequired, managed with the account's data in
    // Settings → Users & Roles). The field below is kept in the
    // schema so existing documents stay valid, but NOTHING reads it
    // any more — the login flow consults only the signing-in
    // account's own flag.
    security: {
      twoFactorRequired: { type: Boolean, default: true },
    },
    // 11. Page Management (Settings → Page Management): storefront
    // home-page layout controls — announcement bar, promo banners
    // (prebuilt templates, owner edits text only), home section
    // visibility/order, hero + newsletter copy overrides. Defaults
    // preserve the auto behaviour: announcement derives from
    // shipping/COD, deals banner from real discounts, no promos.
    pageManagement: {
      announcement: {
        enabled: { type: Boolean, default: true },
        mode: { type: String, enum: ["auto", "custom"], default: "auto" },
        text: { type: String, default: "", trim: true },
        link: { type: String, default: "", trim: true },
        style: { type: String, enum: ["primary", "dark", "soft"], default: "primary" },
      },
      promos: [
        {
          id: { type: String, required: true, trim: true },
          template: { type: String, enum: ["gradient", "dark", "soft", "outline", "split"], default: "gradient" },
          title: { type: String, default: "", trim: true },
          subtitle: { type: String, default: "", trim: true },
          ctaText: { type: String, default: "", trim: true },
          ctaLink: { type: String, default: "", trim: true },
          placement: { type: String, enum: ["home-top", "below-hero", "above-brands", "above-footer"], default: "below-hero" },
          enabled: { type: Boolean, default: false },
          order: { type: Number, default: 0 },
        },
      ],
      sections: [
        {
          id: { type: String, required: true, trim: true },
          enabled: { type: Boolean, default: true },
          order: { type: Number, default: 0 },
        },
      ],
      hero: {
        title: { type: String, default: "", trim: true },
        subtitle: { type: String, default: "", trim: true },
        ctaText: { type: String, default: "", trim: true },
        ctaLink: { type: String, default: "", trim: true },
      },
      newsletter: {
        enabled: { type: Boolean, default: true },
        title: { type: String, default: "", trim: true },
        text: { type: String, default: "", trim: true },
      },
      dealsTitle: { type: String, default: "", trim: true },
    },

  },
  {
    timestamps: true,
  },
);

module.exports = mongoose.model("Setting", settingSchema);
