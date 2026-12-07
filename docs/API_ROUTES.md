# API Routes — E-Commerce Platform Backend

Generated for Phase C (C3 audit) from `backend/app.js` mounts + `backend/routes/*.js`, then verified against a running local stack: a 31-route sample (public, staff, customer, cron-shaped and gated routes) was exercised with no token, a Super Admin token and a customer token — method + auth behaviour matched this table for 31/31. Global middleware (app.js): CORS allow-list (admin/storefront origins + localhost), manual security-header set, JSON body limit 15mb, Cloudinary URL signer/canonicaliser, `/api` JSON 404 + central error handler. Auth column: JWT = Bearer token via `protect`; permissions are the RolePermission matrix (`requirePermission(Module, action)`).

### App-level — backend/app.js (no router file)

| Method | Path | Auth | Role / Permission | Validation / Notes |
|---|---|---|---|---|
| GET | `/api/health` | Public | — | Liveness/readiness probe (added in the Phase C fix wave, PC5-01): opens the lazy DB connection itself, answers `{status, db, timestamp}` — 200 when the DB is connected, 503 when it is not. Mounted before the `/api` DB-wait middleware so it can report `db: "disconnected"` instead of hanging. |
| GET | `/api/docs` | Public | — | OpenAPI 3 spec as JSON (added in Phase D): serves `backend/docs/openapi.json`, generated from this file by `backend/scripts/generate-openapi.js` (183 operations). Mounted before the `/api` DB-wait middleware so docs stay reachable when the DB is down. |
| GET | `/api/docs/ui` | Public | — | Swagger UI page (assets from the jsDelivr CDN) pointed at `/api/docs`. Same Phase D mount as above. |

> **Route count:** 183 routes inventoried in Phase C + the 2 documentation routes above = **185**.

### /api/activity — routes/activity.js

Router-level guard: **Staff (router.use protect+requireStaff)** on every route in this file (per-route middleware below is the second layer).

| Method | Path | Auth | Role / Permission | Validation / Notes |
|---|---|---|---|---|
| GET | `/api/activity/analytics` | JWT via router guard | Activity:view | controller validation (activityAnalytics) |
| GET | `/api/activity` | JWT (protect) + staff | Activity:view | controller validation (listActivity) |

### /api/auth — routes/auth.js

| Method | Path | Auth | Role / Permission | Validation / Notes |
|---|---|---|---|---|
| POST | `/api/auth/login` | Public | — | controller validation (loginAdmin) |
| POST | `/api/auth/forgot-password` | Public | — | controller validation (forgotPassword) |
| POST | `/api/auth/reset-password` | Public | — | controller validation (resetPassword) |
| POST | `/api/auth/2fa/verify` | Public | — | controller validation (verifyTwoFactorLogin) |
| POST | `/api/auth/2fa/enroll-setup` | Public | — | controller validation (enrollSetupTwoFactor) |
| POST | `/api/auth/2fa/enroll-confirm` | Public | — | controller validation (enrollConfirmTwoFactor) |
| GET | `/api/auth/2fa/status` | JWT (protect) + staff | — | controller validation (twoFactorStatus) |
| POST | `/api/auth/2fa/setup` | JWT (protect) + staff | — | controller validation (setupTwoFactor) |
| POST | `/api/auth/2fa/enable` | JWT (protect) + staff | — | controller validation (enableTwoFactor) |
| POST | `/api/auth/2fa/disable` | JWT (protect) + staff | — | controller validation (disableTwoFactor) |
| POST | `/api/auth/2fa/recovery-codes` | JWT (protect) + staff | — | controller validation (regenerateRecoveryCodes) |

### /api/backup — routes/backupCron.js

| Method | Path | Auth | Role / Permission | Validation / Notes |
|---|---|---|---|---|
| GET | `/api/backup/cron` | Cron secret (header/query, controller-checked) | — | controller validation (cronBackup) |
| POST | `/api/backup/cron` | Cron secret (header/query, controller-checked) | — | controller validation (cronBackup) |

### /api/brands — routes/brands.js

Router-level guard: **Staff (router.use protect+requireStaff)** on every route in this file (per-route middleware below is the second layer).

| Method | Path | Auth | Role / Permission | Validation / Notes |
|---|---|---|---|---|
| POST | `/api/brands` | JWT (protect) | — | controller validation ('create') |
| GET | `/api/brands/:id` | JWT (protect) | — | controller validation ('view') |
| GET | `/api/brands/analytics` | JWT via router guard | Brands:view | controller validation (brandsAnalytics) |
| POST | `/api/brands/batch` | JWT (protect) | — | batch permission by module (makeBatchHandler('brands')) |
| GET | `/api/brands` | JWT (protect) | Brands:view | controller validation (]) |
| GET | `/api/brands/:id/delete-impact` | JWT (protect) | Brands:delete | controller validation ('brands')) |
| POST | `/api/brands/:id/cascade-delete` | JWT (protect) | Brands:delete | controller validation ('brands')) |
| PUT | `/api/brands/:id` | JWT (protect) | Brands:edit | update handler |
| DELETE | `/api/brands/:id` | JWT (protect) | Brands:delete | delete handler |

### /api/categories — routes/categories.js

Router-level guard: **Staff (router.use protect+requireStaff)** on every route in this file (per-route middleware below is the second layer).

| Method | Path | Auth | Role / Permission | Validation / Notes |
|---|---|---|---|---|
| POST | `/api/categories` | JWT (protect) | — | controller validation ('create') |
| GET | `/api/categories/:id` | JWT (protect) | — | controller validation ('view') |
| GET | `/api/categories/analytics` | JWT via router guard | Categories:view | controller validation (categoriesAnalytics) |
| POST | `/api/categories/batch` | JWT (protect) | — | batch permission by module (makeBatchHandler('categories')) |
| GET | `/api/categories` | JWT (protect) | Categories:view | controller validation (counts] = await Promise.all([ // Populate the parent's name ) |
| GET | `/api/categories/:id/delete-impact` | JWT (protect) | Categories:delete | controller validation ('categories')) |
| POST | `/api/categories/:id/cascade-delete` | JWT (protect) | Categories:delete | controller validation ('categories')) |
| PUT | `/api/categories/:id` | JWT (protect) | Categories:edit | update handler |
| DELETE | `/api/categories/:id` | JWT (protect) | Categories:delete | delete handler |

### /api/coupons — routes/coupons.js

Router-level guard: **Staff (router.use protect+requireStaff)** on every route in this file (per-route middleware below is the second layer).

| Method | Path | Auth | Role / Permission | Validation / Notes |
|---|---|---|---|---|
| GET | `/api/coupons` | JWT (protect) | — | controller validation ('view') |
| GET | `/api/coupons/:id` | JWT (protect) | — | controller validation ('view') |
| GET | `/api/coupons/analytics` | JWT via router guard | Coupons:view | controller validation (couponsAnalytics) |
| POST | `/api/coupons/batch` | JWT (protect) | — | batch permission by module (makeBatchHandler('coupons')) |
| GET | `/api/coupons/:id/delete-impact` | JWT (protect) | Coupons:delete | controller validation ('coupons')) |
| POST | `/api/coupons/validate` | JWT via router guard | Orders:create/edit or Coupons:view (any) | validates a code against a subtotal |
| POST | `/api/coupons` | JWT (protect) | Coupons:create | genericController.create |
| PUT | `/api/coupons/:id` | JWT (protect) | Coupons:edit | genericController.update |
| DELETE | `/api/coupons/:id` | JWT (protect) | Coupons:delete | genericController.remove |

### /api/customers — routes/customers.js

Router-level guard: **Staff (router.use protect+requireStaff)** on every route in this file (per-route middleware below is the second layer).

| Method | Path | Auth | Role / Permission | Validation / Notes |
|---|---|---|---|---|
| GET | `/api/customers/analytics` | JWT via router guard | Customers:view | controller validation (customersAnalytics) |

### /api/dashboard — routes/dashboard.js

Router-level guard: **Staff (router.use protect+requireStaff)** on every route in this file (per-route middleware below is the second layer).

| Method | Path | Auth | Role / Permission | Validation / Notes |
|---|---|---|---|---|
| GET | `/api/dashboard` | JWT (protect) + staff | Dashboard:view | controller validation (getDashboardData) |
| GET | `/api/dashboard/revenue-range` | JWT (protect) + staff | Dashboard:view | controller validation (getRevenueRange) |

### /api/export — routes/export.js

| Method | Path | Auth | Role / Permission | Validation / Notes |
|---|---|---|---|---|
| GET | `/api/export/:module` | Public | — | controller validation (exportModule) |

### /api/media — routes/media.js

Router-level guard: **Staff (router.use protect+requireStaff)** on every route in this file (per-route middleware below is the second layer).

| Method | Path | Auth | Role / Permission | Validation / Notes |
|---|---|---|---|---|
| GET | `/api/media` | JWT (protect) | — | controller validation ('view') |
| GET | `/api/media/:id` | JWT (protect) | — | controller validation ('view') |
| GET | `/api/media/analytics` | JWT via router guard | Media:view | controller validation (mediaAnalytics) |
| POST | `/api/media/batch` | JWT (protect) | — | batch permission by module (makeBatchHandler('media')) |
| GET | `/api/media/storage` | JWT (protect) | Media:view | controller validation (res) => { try { const entries = await getStorageEntries() |
| PUT | `/api/media/storage/target` | JWT (protect) | Media:edit | controller validation (res) => { try { const slug = String(req.body?.slug || '') |
| GET | `/api/media/upload-signature` | JWT (protect) + staff | Media:create | controller validation (res) => { // The client reports the file's size so the rotat) |
| GET | `/api/media/:id/delete-impact` | JWT (protect) | Media:delete | controller validation ('media')) |
| GET | `/api/media/:id/usage` | JWT (protect) | Media:view | controller validation (...NOT_DELETED }).select('_id url') |
| PUT | `/api/media/:id/file` | JWT (protect) | Media:edit | controller validation (...NOT_DELETED }) |
| POST | `/api/media/upload` | JWT (protect) | Media:create | base64 data-URL upload, route JSON limit 15mb, mime allow-list |
| POST | `/api/media/register` | JWT (protect) + staff | Media:create | registers a direct-to-Cloudinary upload; facts re-read from Cloudinary |
| POST | `/api/media` | JWT (protect) | Media:create | genericController.create |
| PUT | `/api/media/:id` | JWT (protect) | Media:edit | genericController.update |
| DELETE | `/api/media/:id` | JWT (protect) | Media:delete | soft delete + detach snapshot (inline handler) |
| POST | `/api/media/protect-migration` | JWT (protect) | Media:edit | inline handler |
| POST | `/api/media/folder-migration` | JWT (protect) | Media:edit | inline handler |

### /api/notifications — routes/notifications.js

Router-level guard: **Staff (router.use protect+requireStaff)** on every route in this file (per-route middleware below is the second layer).

| Method | Path | Auth | Role / Permission | Validation / Notes |
|---|---|---|---|---|
| GET | `/api/notifications` | JWT via router guard | — | controller validation (]) |

### /api/cron — routes/orderExpiryCron.js

| Method | Path | Auth | Role / Permission | Validation / Notes |
|---|---|---|---|---|
| GET | `/api/cron/order-expiry` | Cron secret (header/query, controller-checked) | — | controller validation (cronOrderExpiry) |
| POST | `/api/cron/order-expiry` | Cron secret (header/query, controller-checked) | — | controller validation (cronOrderExpiry) |

### /api/orders — routes/orders.js

Router-level guard: **Staff (router.use protect+requireStaff)** on every route in this file (per-route middleware below is the second layer).

| Method | Path | Auth | Role / Permission | Validation / Notes |
|---|---|---|---|---|
| GET | `/api/orders` | JWT via router guard | — | controller validation ('view') |
| GET | `/api/orders/:id` | JWT via router guard | — | controller validation ('view') |
| GET | `/api/orders/analytics` | JWT via router guard | Orders:view | controller validation (ordersAnalytics) |
| POST | `/api/orders/batch` | JWT (protect) | — | batch permission by module (makeBatchHandler('orders')) |
| GET | `/api/orders/shipping-options` | JWT via router guard | Orders:view | controller validation (getShippingOptions) |
| POST | `/api/orders/shipping-quote` | JWT via router guard | Orders:create | controller validation (shippingQuote) |
| POST | `/api/orders/sync-tracking` | JWT via router guard | Orders:edit | controller validation (syncAllOrderTracking) |
| POST | `/api/orders/:id/sync-tracking` | JWT via router guard | Orders:edit | controller validation (syncOrderTracking) |
| POST | `/api/orders/:id/stripe-refund` | JWT via router guard | Orders:edit | controller validation (refundOrderViaStripe) |
| POST | `/api/orders/:id/paypal-refund` | JWT via router guard | Orders:edit | controller validation (refundOrderViaPaypal) |
| POST | `/api/orders` | JWT (protect) | Orders:create | create handler |
| PUT | `/api/orders/:id` | JWT (protect) | Orders:edit | update handler |
| DELETE | `/api/orders/:id` | JWT (protect) | Orders:delete | delete handler |
| POST | `/api/orders/:id/cascade-delete` | JWT (protect) | Orders:delete | cascade delete handler |

### /api/payments — routes/payments.js

| Method | Path | Auth | Role / Permission | Validation / Notes |
|---|---|---|---|---|
| POST | `/api/payments/webhook/stripe` | Stripe signature (raw body) | — | controller validation (stripeWebhook) |

### /api/permissions — routes/permissions.js

Router-level guard: **Staff (router.use protect+requireStaff)** on every route in this file (per-route middleware below is the second layer).

| Method | Path | Auth | Role / Permission | Validation / Notes |
|---|---|---|---|---|
| GET | `/api/permissions/me` | JWT via router guard | — | controller validation (}) |
| GET | `/api/permissions` | JWT via router guard | — | controller validation (res) => { try { const customRoles = await getCustomRoles() |
| POST | `/api/permissions/roles` | JWT via router guard | Settings Lock (caller password) | controller validation (}) |
| DELETE | `/api/permissions/roles/:name` | JWT via router guard | Settings Lock (caller password) | controller validation (}) |
| PUT | `/api/permissions` | JWT via router guard | Settings Lock (caller password) | controller validation (}) |

### /api/products — routes/products.js

Router-level guard: **Staff (router.use protect+requireStaff)** on every route in this file (per-route middleware below is the second layer).

| Method | Path | Auth | Role / Permission | Validation / Notes |
|---|---|---|---|---|
| GET | `/api/products` | JWT (protect) | — | controller validation ('view') |
| GET | `/api/products/:id` | JWT (protect) | — | controller validation ('view') |
| GET | `/api/products/analytics` | JWT via router guard | Products:view | controller validation (productsAnalytics) |
| POST | `/api/products/batch` | JWT (protect) | — | batch permission by module (makeBatchHandler('products')) |
| GET | `/api/products/import/template` | JWT (protect) | Products:create | controller validation (downloadTemplate) |
| POST | `/api/products/import` | JWT (protect) | Products:create | controller validation (importProducts) |
| GET | `/api/products/:id/delete-impact` | JWT (protect) | Products:delete | controller validation ('products')) |
| POST | `/api/products/:id/cascade-delete` | JWT (protect) | Products:delete | controller validation ('products')) |
| POST | `/api/products` | JWT (protect) | Products:create | create handler |
| PUT | `/api/products/:id` | JWT (protect) | Products:edit | update handler |
| DELETE | `/api/products/:id` | JWT (protect) | Products:delete | delete handler |

### /api/reports — routes/reports.js

Router-level guard: **Staff (router.use protect+requireStaff)** on every route in this file (per-route middleware below is the second layer).

| Method | Path | Auth | Role / Permission | Validation / Notes |
|---|---|---|---|---|
| GET | `/api/reports/export` | JWT via router guard | — | controller validation (exportReport) |
| GET | `/api/reports` | JWT via router guard | Reports:view | controller validation (getReports) |

### /api/returns — routes/returns.js

Router-level guard: **Staff (router.use protect+requireStaff)** on every route in this file (per-route middleware below is the second layer).

| Method | Path | Auth | Role / Permission | Validation / Notes |
|---|---|---|---|---|
| GET | `/api/returns/analytics` | JWT via router guard | Returns:view | controller validation (returnsAnalytics) |
| GET | `/api/returns` | JWT via router guard | Returns:view | controller validation (getReturns) |
| GET | `/api/returns/:id` | JWT via router guard | Returns:view | controller validation (getReturnById) |
| PUT | `/api/returns/:id/transition` | JWT via router guard | Returns:edit | controller validation (transitionReturn) |

### /api/reviews — routes/reviews.js

Router-level guard: **Staff (router.use protect+requireStaff)** on every route in this file (per-route middleware below is the second layer).

| Method | Path | Auth | Role / Permission | Validation / Notes |
|---|---|---|---|---|
| GET | `/api/reviews` | JWT (protect) | — | controller validation ('view') |
| GET | `/api/reviews/:id` | JWT (protect) | — | controller validation ('view') |
| PUT | `/api/reviews/:id/reply` | JWT (protect) | — | controller validation ('edit') |
| GET | `/api/reviews/analytics` | JWT via router guard | Reviews:view | controller validation (reviewsAnalytics) |
| POST | `/api/reviews/batch` | JWT (protect) | — | batch permission by module (makeBatchHandler('reviews')) |

### /api/search — routes/search.js

Router-level guard: **Staff (router.use protect+requireStaff)** on every route in this file (per-route middleware below is the second layer).

| Method | Path | Auth | Role / Permission | Validation / Notes |
|---|---|---|---|---|
| GET | `/api/search` | JWT via router guard | — | controller validation (res) => { try { const q = String(req.query.q || '').trim() |

### /api/settings — routes/settings.js

Router-level guard: **Staff (router.use protect+requireStaff)** on every route in this file (per-route middleware below is the second layer).

| Method | Path | Auth | Role / Permission | Validation / Notes |
|---|---|---|---|---|
| GET | `/api/settings` | JWT via router guard | — | controller validation ('view') |
| PUT | `/api/settings/integrations/:serviceSlug` | JWT via router guard | — | controller validation ('edit') |
| GET | `/api/settings/:id` | JWT via router guard | — | controller validation ('view') |
| POST | `/api/settings/verify-password` | JWT via router guard | Settings:view | controller validation (verifySettingsPassword) |
| POST | `/api/settings/backup` | JWT via router guard + Super Admin | Settings:edit | controller validation (createBackup) |
| POST | `/api/settings/backup/restore` | JWT via router guard + Super Admin | Settings:edit | controller validation (restoreBackup) |
| GET | `/api/settings/backup/safety` | JWT via router guard + Super Admin | Settings:edit | controller validation (downloadSafetyBackup) |
| GET | `/api/settings/backup/schedule` | JWT via router guard + Super Admin | Settings:view | controller validation (getBackupSchedule) |
| PUT | `/api/settings/backup/schedule` | JWT via router guard + Super Admin | Settings:edit | controller validation (updateBackupSchedule) |
| POST | `/api/settings/backup/cron-secret` | JWT via router guard + Super Admin | Settings:edit | controller validation (generateCronSecret) |
| GET | `/api/settings/backup/auto/:id` | JWT via router guard + Super Admin | Settings:edit | controller validation (downloadAutoBackup) |
| GET | `/api/settings/order-expiry` | JWT via router guard + Super Admin | Settings:view | controller validation (getOrderExpiry) |
| PUT | `/api/settings/order-expiry` | JWT via router guard + Super Admin | Settings:edit | controller validation (updateOrderExpiry) |
| POST | `/api/settings/execute` | JWT via router guard | Settings:edit | controller validation (executeIntegration) |
| GET | `/api/settings/services/catalogue` | JWT via router guard | Settings:view | controller validation (getServicesCatalogue) |
| GET | `/api/settings/bootstrap` | JWT via router guard | — | controller validation (getShellBootstrap) |
| PUT | `/api/settings/appearance` | JWT via router guard | Settings:edit | controller validation (updateSettingsAppearance) |
| PUT | `/api/settings` | JWT via router guard | Settings:edit + Settings Lock save-password | updateSettings |
| DELETE | `/api/settings/integrations/:serviceSlug` | JWT via router guard | Settings:delete + Settings Lock save-password | deleteIntegrationEntry |
| PUT | `/api/settings/:id` | JWT via router guard | Settings:edit + Settings Lock save-password | updateSettingById |
| DELETE | `/api/settings/:id` | JWT via router guard | Settings:delete + Settings Lock save-password | genericController.remove |

### /api/storefront — routes/storefront.js

| Method | Path | Auth | Role / Permission | Validation / Notes |
|---|---|---|---|---|
| GET | `/api/storefront/theme` | Public | — | controller validation (res) => { try { const settings = await Setting.findOne().sor) |
| GET | `/api/storefront/config` | Public | — | controller validation (getStoreConfig) |
| GET | `/api/storefront/offers` | Public | — | controller validation (getOffers) |
| GET | `/api/storefront/products` | Public | — | controller validation (getCatalogProducts) |
| GET | `/api/storefront/products/:slug` | Public | — | controller validation (getCatalogProductBySlug) |
| GET | `/api/storefront/products/:id/reviews` | Public | — | controller validation (getProductReviews) |
| GET | `/api/storefront/categories` | Public | — | controller validation (getCatalogCategories) |
| GET | `/api/storefront/shipping-options` | Public | — | controller validation (getShippingOptions) |
| POST | `/api/storefront/quote` | Public | — | rate-limited paymentLimiter (quoteCart) |
| POST | `/api/storefront/orders` | Public | — | rate-limited orderLimiter (placeOrder) |
| POST | `/api/storefront/orders/:id/stripe-session` | Public | — | rate-limited paymentLimiter (createStripeSession) |
| POST | `/api/storefront/orders/:id/stripe-intent` | Public | — | rate-limited paymentLimiter (createStripePaymentIntent) |
| POST | `/api/storefront/orders/:id/stripe-verify` | Public | — | rate-limited paymentLimiter (verifyStripePayment) |
| POST | `/api/storefront/orders/:id/paypal-session` | Public | — | rate-limited paymentLimiter (createPaypalSession) |
| POST | `/api/storefront/orders/:id/paypal-capture` | Public | — | rate-limited paymentLimiter (capturePaypalPayment) |
| POST | `/api/storefront/track` | JWT (protect) + customer | — | sign-in gate before protect (trackOrder) |
| POST | `/api/storefront/track-guest` | Public | — | rate-limited guestTrackLimiter (trackGuestOrder) |
| POST | `/api/storefront/reviews` | JWT (protect) + customer | — | sign-in gate before protect (submitReview) |
| POST | `/api/storefront/auth/register` | Public | — | controller validation (registerCustomer) |
| POST | `/api/storefront/auth/login` | Public | — | controller validation (loginCustomer) |
| POST | `/api/storefront/auth/forgot-password` | Public | — | controller validation (forgotCustomerPassword) |
| POST | `/api/storefront/auth/reset-password` | Public | — | controller validation (resetCustomerPassword) |
| GET | `/api/storefront/me` | JWT (protect) + customer | — | controller validation (getMe) |
| PUT | `/api/storefront/me` | JWT (protect) + customer | — | controller validation (updateMe) |
| POST | `/api/storefront/me/avatar` | JWT (protect) + customer | — | controller validation (updateMyAvatar) |
| PUT | `/api/storefront/me/password` | JWT (protect) + customer | — | controller validation (changeMyPassword) |
| PUT | `/api/storefront/me/cart` | JWT (protect) + customer | — | controller validation (updateCart) |
| PUT | `/api/storefront/me/wishlist` | JWT (protect) + customer | — | controller validation (updateWishlist) |
| GET | `/api/storefront/me/orders` | JWT (protect) + customer | — | controller validation (getMyOrders) |
| GET | `/api/storefront/me/orders/:id` | JWT (protect) + customer | — | controller validation (getMyOrder) |
| POST | `/api/storefront/me/orders/:id/returns` | JWT (protect) + customer | — | controller validation (createReturn) |
| GET | `/api/storefront/me/orders/:id/returns` | JWT (protect) + customer | — | controller validation (getOrderReturns) |
| GET | `/api/storefront/me/returns` | JWT (protect) + customer | — | controller validation (getMyReturns) |
| POST | `/api/storefront/me/returns/:id/cancel` | JWT (protect) + customer | — | controller validation (cancelReturn) |
| GET | `/api/storefront/me/reviews` | JWT (protect) + customer | — | controller validation (getMyReviews) |
| GET | `/api/storefront/me/offers` | JWT (protect) + customer | — | controller validation (getMyOffers) |

### /api/trash — routes/trash.js

Router-level guard: **Staff (router.use protect+requireStaff)** on every route in this file (per-route middleware below is the second layer).

| Method | Path | Auth | Role / Permission | Validation / Notes |
|---|---|---|---|---|
| GET | `/api/trash` | JWT via router guard | Settings:view + Settings Lock unlock | listDeletedItems |
| POST | `/api/trash/:module/:id/restore` | JWT via router guard | Settings:view + module Delete + Settings Lock save-password | restoreItem |
| DELETE | `/api/trash/:module/:id` | JWT via router guard | Settings:view + module Delete + Settings Lock save-password | permanentlyDeleteItem |

### /api/users — routes/users.js

Router-level guard: **Staff (router.use protect+requireStaff)** on every route in this file (per-route middleware below is the second layer).

| Method | Path | Auth | Role / Permission | Validation / Notes |
|---|---|---|---|---|
| GET | `/api/users` | JWT via router guard | Users:view | controller validation ('view']]) |
| GET | `/api/users/:id` | JWT via router guard | Users:view | controller validation ('view']]) |
| GET | `/api/users/analytics` | JWT via router guard | Customers:view | controller validation (customersAnalytics) |
| POST | `/api/users/batch` | JWT (protect) | — | batch permission by module (makeBatchHandler('users')) |
| GET | `/api/users/:id/delete-impact` | JWT via router guard | role-aware guard (see routes file) | controller validation ('customers')) |
| POST | `/api/users/:id/cascade-delete` | JWT via router guard | role-aware guard (see routes file) | controller validation ('customers')) |
| POST | `/api/users` | JWT via router guard | role-aware guardCreate + Settings Lock (staff creates) | createUser |
| PUT | `/api/users/:id` | JWT via router guard | role-aware guardUpdate + Settings Lock (account changes) | updateUser |
| DELETE | `/api/users/:id` | JWT via router guard | role-aware guardDelete + Settings Lock (staff targets) | deleteUser |
| POST | `/api/users/:id/reset-2fa` | JWT via router guard + Super Admin (inline) | Settings Lock save-password | resetUserTwoFactor |
| GET | `/api/users/:id/anonymise-preview` | JWT via router guard | Customers:delete | getAnonymisePreview |
| POST | `/api/users/:id/anonymise` | JWT via router guard | Customers:delete + sensitive-action password | anonymiseCustomer |
| GET | `/api/users/:id/profile` | JWT via router guard | Users:view or Customers:view | getUserProfile |
| GET | `/api/users/:id/activity` | JWT via router guard | Users:view or Customers:view | getUserActivity (actor-attributed totals + latest 10) |
