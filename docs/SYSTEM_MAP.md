# SYSTEM_MAP — Ahsan Mart E-Commerce Platform

Generated 2026-12-05 from the actual code; **refreshed 2026-12-06 (Phase D)** against platform main `fe465db` + storefront main `a750691` (Phase A decisions, Phase C audit fixes, `/api/health`, `/api/docs`, guest tracking, media visibility, gateway enable flags).
Env var **names only** — no values. File paths are evidence.

## 1. The three apps and how they talk

| App | Local path | Stack | Base URL (live) | Talks to |
|---|---|---|---|---|
| Backend API | `ecommerce-platform/backend/` | Express + Mongoose, entry `api/index.js` → `app.js` (Vercel serverless); `server.js` for local | `https://ecommerce-backend-eta-one.vercel.app` | MongoDB Atlas, Cloudinary, Stripe, PayPal, courier APIs, SMTP |
| Admin | `ecommerce-platform/admin/` | Next.js 16 + TypeScript | `https://ecommerce-admin-teal.vercel.app` | Backend only, via `admin/services/api.ts` (axios, `baseURL = NEXT_PUBLIC_API_URL \|\| http://localhost:5000/api`) |
| Storefront | `storefront/` (separate repo) | Next.js (App Router) | `https://storefront-gilt-xi.vercel.app` | Backend only, via `storefront/lib/api.ts` (`API_URL = NEXT_PUBLIC_API_URL \|\| https://ecommerce-backend-eta-one.vercel.app`) |

- Both frontends call the backend over HTTPS with `Authorization: Bearer <JWT>` (admin: staff token from `POST /api/auth/login`; storefront: customer token from `POST /api/storefront/auth/login`).
- CORS (`backend/app.js`): allowlist = the two Vercel origins + localhost/127.0.0.1; security headers set inline (HSTS, nosniff, X-Frame-Options DENY, CSP `frame-ancestors 'none'`).
- Every `/api` request first runs a gate in `app.js`: `await connectDB()` → `refreshCredentials()` (service credentials live in the DB Settings store, TTL-cached, env fallback) → `ensureReviewIndex()`.
- Media protection middleware (`backend/utils/cloudinaryUrl.js`): `requestCanonicaliser` rewrites signed Cloudinary URLs in request bodies back to the stored unsigned form; `responseSigner` rewrites stored URLs in responses into freshly **signed** delivery URLs.

### Env var names (no values)

- Backend (`backend/.env.example` + code): `PORT`, `MONGO_URI`, `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`. Note: on the live deployment only `MONGO_URI` remains in Vercel env — all other credentials were migrated into the DB Settings store (`backend/utils/credentials.js`, Settings → API/Integrations entries) with env as seed/fallback. `CRON_SECRET` is generated in Settings → Backup and set on the backend project for the backup/order-expiry crons.
- Admin: `NEXT_PUBLIC_API_URL` (`admin/.env.example`).
- Storefront (`storefront/.env.example`): `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_STORE_NAME`.

## 2. Folder maps (abridged, load-bearing files only)

### backend/
- `app.js` — app assembly, CORS, raw-body Stripe webhook path, DB gate, router mounts, JSON 404, error handler.
- `config/` — `db.js` (cached connection, §7), `cloudinary.js`, `palettes.js` (7 theme palettes, mirror of admin), `services/` (65 integration definitions: stripe, paypal, jazzcash, easypaisa, payfast, tcs, leopards, postex, trax, smtp, cloudinary, aws-s3, …).
- `routes/` — one file per resource (table in §3).
- `controllers/` — `storefrontController.js` (all public/customer API), `orderController.js` (createOrder/updateOrder — the single order engine), `genericController.js`, `settingController.js`, `authController.js`, `analyticsController.js`, `reportsController.js`, `batchController.js`, `backupController.js`, `paymentController.js`, …
- `models/` — §4.
- `middleware/` — `auth.js` (`protect`), `admin.js` (`requireStaff`), `permissions.js` (`requirePermission`, `requireAnyPermission`), `settingsLock.js`, `rateLimit.js`, `errorHandler.js`.
- `utils/` — `credentials.js`, `cloudinaryUrl.js`, `cloudinaryClient.js`, `stripePay.js`, `paypalPay.js`, `gatewayRefund.js`, `stripeWebhook.js`, `coupon.js`, `shipping.js`, `courierBooking.js`, `courierSync.js`, `transactions.js` (`withTransaction`), `softDelete.js`, `storeTime.js` (store-timezone bucketing), `mailer.js`, `emailTemplates.js`, `authThrottle.js`, `variants.js`.

### admin/
- `app/` — `page.tsx` (Dashboard), `[pages]/page.tsx` (generic shell for the 8 config modules), `activity/`, `reports/`, `returns/`, `setting/`, `reset-password/`, `not-found.tsx`. **There is no `middleware.ts` and no `/login` route** — gating is client-side (§5).
- `components/` — `AdminShell.tsx`, `Login.tsx` (login popup incl. 2FA steps), `layout/` (Sidebar, TopBar, RevenueAnalytics, ModuleAnalytics, DetailPanel (popup), SettingsPanels, …), `models/` (CreateTable, FormModal, FilterBar, MediaHandler, OrderShipmentSection, …), `ui/` (Select, DateRangePicker, StatsCard, …).
- `config/` — per-module CRUD configs (`productConfig.ts`, `orderConfig.ts`, …), `navItems.ts`, `site.ts` (`STOREFRONT_URL` constant).
- `services/` — `api.ts`, `authContext.tsx`, `settingsService.ts`, `dashboardService.ts`, `currency.ts` (161-currency formatter driven by Settings), `palettes.ts`, `appearance.ts`, `i18n.ts` + `i18n-dict.ts` (9 languages, always LTR), `serviceCatalogue.ts` (admin mirror of backend `config/services/`, parity-checked), `resourceRegistry.ts`.

### storefront/
- `app/` — `page.tsx` (home), `shop/`, `category/[slug]/`, `product/[slug]/`, `cart/`, `checkout/`, `wishlist/`, `track-order/`, `account/` (+ `orders/`, `orders/[id]/`), `login/` + `register/` (bounce routes into the auth popup), `forgot-password/`, `reset-password/`, `paypal/return/`, `about/`, `privacy/`, `terms/`, `returns/`, `not-found.tsx`, `robots.ts`, `sitemap.ts`.
- `lib/` — `api.ts` (the one door to the backend; `formatMoney()`, ISR server reads), `store.tsx` (cart/wishlist/session context), `theme.ts`.
- `components/` — `Header.tsx`, `Footer.tsx`, `AuthModal.tsx`, `CartDrawer.tsx`, `CatalogBrowser.tsx`, `ProductCard.tsx`, `ProductDetail.tsx`, `ReviewForm.tsx`, `Offers.tsx`, `Sections.tsx`, `Faq.tsx`, `Finder.tsx`, …

## 3. Backend route table

Mount points in `backend/app.js`. **Default-deny:** every staff router starts with `router.use(protect, requireStaff)` and adds per-route `requirePermission(module, action)`; the table shows the guard family, not every per-route permission (see each `routes/*.js`).

### Public / signed / cron
| Method | Path | Guard |
|---|---|---|
| GET | `/` | none (health text) |
| GET | `/api/health` | none — `{status, db, timestamp}`; 200 when DB connected, 503 when not (Phase C) |
| GET | `/api/docs`, `/api/docs/ui` | none — OpenAPI spec JSON + Swagger UI (Phase D; mounted before the DB gate) |
| POST | `/api/payments/webhook/stripe` | Stripe HMAC signature (raw body), no JWT |
| GET/POST | `/api/backup/cron` | Bearer `CRON_SECRET` (fail-closed) |
| GET/POST | `/api/cron/order-expiry` | Bearer `CRON_SECRET` (fail-closed) |

### `/api/storefront/*` (`routes/storefront.js`) — customer-facing
| Method | Path | Guard |
|---|---|---|
| GET | `/theme`, `/config`, `/offers`, `/products`, `/products/:slug`, `/products/:id/reviews`, `/categories`, `/shipping-options` | public |
| POST | `/quote` | public + rate limit |
| POST | `/orders` | public + rate limit — **guest checkout** (optional customer token) |
| POST | `/orders/:id/stripe-session`, `/stripe-intent`, `/stripe-verify`, `/paypal-session`, `/paypal-capture` | public + rate limit (order-id-scoped, backend re-verifies with the gateway) |
| POST | `/track` | `trackSignInGate` + `protect` + `requireCustomer` — signed-in tracking |
| POST | `/track-guest` | public + rate limit (10/min/IP) — **guest tracking (Phase A)**: order number + email OR phone; byte-identical generic 404 on any mismatch; masked phone only |
| POST | `/reviews` | `reviewSignInGate` + `protect` + `requireCustomer` |
| POST | `/auth/register`, `/auth/login`, `/auth/forgot-password`, `/auth/reset-password` | public + auth throttle |
| GET/PUT | `/me`, `PUT /me/password`, `POST /me/avatar`, `PUT /me/cart`, `PUT /me/wishlist` | `protect` + `requireCustomer` |
| GET | `/me/orders`, `/me/orders/:id`, `/me/reviews`, `/me/offers` | `protect` + `requireCustomer` |
| POST/GET | `/me/orders/:id/returns`, `GET /me/returns`, `POST /me/returns/:id/cancel` | `protect` + `requireCustomer` |

### Staff API (all: `protect` + `requireStaff` + per-route `requirePermission`)
| Mount | Contents |
|---|---|
| `/api/auth` | `POST /login`, `/forgot-password`, `/reset-password`, `/2fa/verify`, `/2fa/enroll-setup`, `/2fa/enroll-confirm`; (staff) `/2fa/status`, `/2fa/setup`, `/2fa/enable`, `/2fa/disable`, `/2fa/recovery-codes` |
| `/api/dashboard` | `GET /`, `GET /revenue-range` |
| `/api/products` | CRUD `/`, `/:id`; `GET /analytics`; `POST /batch`; `GET /import/template`, `POST /import`; `GET /:id/delete-impact`, `POST /:id/cascade-delete` |
| `/api/orders` | CRUD via generic + `orderController`; `GET /analytics`; `POST /batch`; `GET /shipping-options`, `POST /shipping-quote`; `POST /sync-tracking`, `/:id/sync-tracking`; `POST /:id/stripe-refund`, `/:id/paypal-refund` |
| `/api/customers`, `/api/users` | customer/staff account management (users router also carries analytics + batch + delete-impact; staff-only) |
| `/api/categories`, `/api/brands`, `/api/coupons` | CRUD + `GET /analytics` + `POST /batch` + delete-impact/cascade-delete; coupons also `POST /validate` (staff permission-gated) |
| `/api/reviews` | CRUD + analytics + batch (approve/reject/reply via update) |
| `/api/returns` | `GET /`, `GET /:id`, `PUT /:id/transition`, `GET /analytics` |
| `/api/media` | `POST /upload`, `GET /upload-signature`, `POST /register`, storage stats/target, `PUT /:id/file`, protect/folder migrations, analytics, batch, usage |
| `/api/settings` | section GET/PUT, `POST /verify-password`, `PUT /appearance`, `PUT/DELETE /integrations/:serviceSlug`, backup create/restore/safety/schedule/cron-secret, order-expiry config, `POST /execute` (integration test runner), `GET /services/catalogue`, `GET /bootstrap` — reads behind Settings **unlock**, writes behind **per-save password** (`requireSettingsSavePassword`), backup/expiry also Super-Admin-only |
| `/api/permissions` | `GET /me`, matrix GET/PUT, role create/delete (writes behind per-save password) |
| `/api/activity` | `GET /`, `GET /analytics` |
| `/api/reports` | `GET /`, `GET /export` (xlsx only) |
| `/api/export/:module` | xlsx export; export-role gate (custom roles can never export) |
| `/api/search` | global search across modules |
| `/api/notifications` | staff notifications list |
| `/api/trash` | soft-deleted items list / restore / permanent delete |

## 4. Mongoose models (key fields + relations)

- **User** — username (unique), email (unique), password (bcrypt, `select:false`), firstName/lastName/phone, avatar, `role` (string, default `Customer`; built-ins `Super Admin/Admin/Manager/Editor/Support` + Super-Admin-created custom roles), embedded legacy `permissions.settings`, `cart[]` + `wishlist[]` (server-side storefront cart/wishlist), 2FA fields (secret — stripped by `toJSON`, recovery-code hashes), `welcomeCoupon`, `anonymised`, `isActive`, soft-delete fields.
- **Product** — name, slug (unique), sku (unique), description, price, comparePrice (> price), costPrice (never served to storefront), stock, lowStockThreshold, `category → Category` (required; products sit in subcategories), `brand → Brand`, `images[]` {url, alt, mediaId → Media}, `variants[]` option groups + `variantItems[]` sellable combinations (own price/stock, keyed by label), status, attributes, tags; indexes on brand/status. **No salesCount/rating fields** — ratings derive from approved Reviews, Top Sellers from Order items.
- **Category** — name, slug (unique), description, image, `parent → Category` (null = main), metaTitle/metaDescription, isActive, sortOrder.
- **Brand** — name, slug (unique), description, logo, website, meta, isActive.
- **Order** — orderNumber (unique, `ORD-YYMMDD-XXXXXX` — 6-char crypto-random suffix; legacy 4-char numbers still resolve), `idempotencyKey` (partial unique index; checkout double-submit dedupe, Phase C), `user → User` (required — guest orders attach to a find-or-created customer account, §6), `items[]` {product → Product, name/sku snapshot, price, quantity, variant, image}, subtotal, tax, shippingCost, discount, `coupon → Coupon`, `couponCode`, `couponCounted`, total, shipping/billing address snapshots, paymentMethod, `paymentStatus` enum `pending|paid|failed|refunded`, refundStatus/refundedVia, `status` enum `pending|processing|shipped|delivered|cancelled|refunded`, courier/tracking fields + `trackingSource` (`auto|manual`), `reviewRequestSentAt`, soft-delete.
- **Coupon** — code (unique, uppercase), discountType `percentage|fixed|free_shipping`, discountValue, minPurchaseAmount, minOrderAmount, firstOrderOnly, maxDiscountAmount, usageLimit (null = unlimited, 0 = dead), perCustomerLimit (same semantics), usedCount, validFrom/validUntil, applicableProducts/Categories, `showOnStorefront`, `isWelcome` (exclusivity enforced by model hooks).
- **Review** — title, content, rating 1–5, `user → User`, `product → Product`, media[], helpfulVotes[], `status` enum `pending|approved|rejected` (default pending), `reply` {text, repliedBy → User, repliedByName, repliedAt}.
- **Return** — `order → Order`, orderNumber, `user → User`, items[] (lineIndex, product, price, quantity), reason enum, status enum `requested|approved|received|completed|rejected|cancelled`, refundAmount, refundMethod enum incl. `stripe|paypal` (+ `-manual`), history[].
- **Media** — filename, originalName, url (stored unsigned authenticated Cloudinary URL), path, mimeType enum, size, dimensions, storageType, storageEntry, uploadedBy → User, entityType/entityId, variants[], `visibility` enum `public|private` (default private; **Phase A split**: catalogue images public, return photos / invoices / customer uploads / avatars private; legacy `isPublic` mirrors it).
- **Setting** — one document family: `general` {storeName, storeTagline, storeEmail, phone, logo, favicon, currency (ISO code), timeZone, address fields, returnWindowDays}, `appearance` {palette, mode}, `paymentMethods[]` (legacy), `shipping` {methods, deliveryOptions, zones, courier profiles}, plus service/integration entries (usageType, serviceSlug, fields Map, authCredentials, endpoints, webhooks) — **integration secrets live here**, masked on read.
- **RolePermission** — role name → module × action matrix.
- **ActivityLog** — append-only audit (actor, action, module, record, diff summary).
- **AuthThrottle** — per-account/IP login & register attempt counters/locks.
- **BackupSnapshot** — manual/auto backup payloads + pre-restore safety snapshots.
- **Credential** — legacy credential store (migrated into Setting service entries by `refreshCredentials`).
- **Analytics** — legacy model (trafficSources/conversionStats); present in schema, not written by any seed and not rendered by any component.

## 5. Auth flow

**Admin/staff** (`backend/controllers/authController.js`, `admin/components/Login.tsx`, `admin/services/authContext.tsx`):
1. `AdminShell` mounts; if no valid session, it renders `AdminLoginPopup` over the shell (`AdminShell.tsx`: `showLoginPopup = !isRestoring && !isAuthenticated`). There is **no middleware.ts and no /login page** — deep links open the shell + popup; all data APIs answer 401 until login, so no data leaks.
2. `POST /api/auth/login` — bcrypt check; Customer accounts are refused; deactivated accounts refused; auth throttle (5 fails/account, 20/IP → 15-min lock, 429).
3. **2FA is mandatory for every staff account**: if not enrolled, login returns an enrolment temp token → `/2fa/enroll-setup` + `/2fa/enroll-confirm`; if enrolled, a purpose-scoped temp token → `/2fa/verify` (TOTP or one of 10 one-time recovery codes). Purpose-scoped tokens are rejected by `protect` as session tokens.
4. Session JWT (HS256, secret from the DB credentials store with env fallback) → admin stores it and sends `Bearer` on every call. `protect` reloads the user per request and rejects soft-deleted/anonymised/deactivated accounts.
5. Authorization: `requireStaff` (built-in staff roles + Super-Admin-created custom roles) then `requirePermission(module, action)` against the RolePermission matrix.
6. **Settings lock**: Settings reads need a 15-minute unlock proof (own password); **every Settings write** re-verifies the caller's password per save (`requireSettingsSavePassword`).

**Storefront customer** (`storefrontController.js`): register/login are password-only (no staff 2FA, no settings lock). Register ignores any client-sent role — the account is created as `Customer`. Forgot/reset use hashed single-use 1-hour tokens. The storefront revalidates its session against `GET /api/storefront/me` on load (`lib/store.tsx`).

## 6. Order-placement flow

1. Storefront cart (server-side on the User record when signed in; local state for guests) → `POST /api/storefront/quote` prices the cart server-side (shipping via shared `utils/shipping.js`).
2. Checkout submits `POST /api/storefront/orders` (`placeOrder`): `optionalCustomer` reads a token if present; a **guest** must supply name+email; the address is validated; items are re-priced (`priceCartItems` — published + live only).
3. Guest identity: `findOrCreateCustomer` attaches the order to an account keyed by that email (created on the fly if none) — `Order.user` is always set.
4. The shared engine `createOrder` (`orderController.js`) runs inside `withTransaction`: validates quantities (whole, 1–999), re-reads products, **atomically decrements stock**, resolves the coupon on eligible lines only, computes subtotal/shipping/discount/total server-side, assigns `ORD-YYMMDD-XXXX`.
5. Side effects: ActivityLog entry, stock-alert + notification emails (gated on a configured mailer), review-request email exactly-once later in the lifecycle.
6. Payment (§8) settles separately; the order is returned to the checkout, which displays only the backend's stored payment status.

## 7. Order-status flow

- Staff change status via admin → `PUT /api/orders/:id` (`updateOrder`). One state rule: **stock is out ⟺ the order is live (not trashed) and its status is not `cancelled`/`refunded`** (`couponCounted` marker keeps coupon usage in the same truth). Transitions into/out of stock-returned statuses restore/re-take stock and release/re-count the coupon atomically.
- On confirm (pending → processing, incl. bulk and born-confirmed creates): if the assigned courier profile has credentials + auto-book on, `utils/courierBooking.js` books with the courier API and stores the returned tracking number (`trackingSource: 'auto'`); no number in the response = honest failure entry, never invented. Staff can also type a number (`'manual'`).
- Tracking sync (`utils/courierSync.js`) only moves status forward; on `delivered`, a COD order's paymentStatus flips to `paid` automatically.
- Stripe-unpaid auto-expiry cron (`/api/cron/order-expiry`, ships disabled) cancels only zero-payment-activity pending card orders through the same `updateOrder`.

## 8. Payment flows

- **COD** — always offered (`getStoreConfig` appends it if absent; it is the checkout default). Paid on delivery (courier sync or staff mark).
- **Gateway enable flags (Phase A)**: Stripe/PayPal are additionally gated by `Setting.paymentGateways.stripeEnabled` / `paypalEnabled` (default **false** — the store runs **COD-only** until the owner enables a gateway in Settings → Payments). All gateway endpoints answer 403 while their flag is off.
- **Stripe** — offered only when a Stripe entry is active with keys in Settings → Payments **and** its enable flag is on. Embedded flow: `POST /orders/:id/stripe-intent` (idempotency-keyed per order+amount) → Payment Element with the publishable key from `/config` → on the success landing the storefront calls `POST /orders/:id/stripe-verify`, where the **backend re-reads the PaymentIntent from Stripe** and settles only on `succeeded` + metadata orderId match + exact amount/currency. A hosted-session endpoint (`stripe-session`) exists for pay-later. `POST /api/payments/webhook/stripe` verifies HMAC-SHA256 over the raw body and reconciles idempotently — it is a backstop, not the only settlement path. Refunds are real (`refundOrderViaStripe`, full-refund, flips on Stripe `succeeded`).
- **PayPal** — offered only when configured. `paypal-session` creates the PayPal order; `/paypal/return` → `paypal-capture`: backend re-reads the PayPal order, verifies `custom_id` + exact amount, captures, marks paid only on `COMPLETED`. Real refunds via `refundOrderViaPaypal` / shared `gatewayRefund`.
- The other catalogue gateways (JazzCash, Easypaisa, PayFast, Razorpay, …) are **Settings-catalogue definitions only** — no checkout consumer; they are never auto-offered at checkout.

## 9. File-upload flow

1. Admin Media page → `GET /api/media/upload-signature` (staff, Media create) returns a signed direct-upload payload → browser uploads **directly to Cloudinary** → `POST /api/media/register` records the Media document (size gate enforced).
2. Alternative path: `POST /api/media/upload` accepts a base64 data URL in JSON (15 MB body limit in `app.js`) for server-side upload.
3. On ingest, assets are converted to Cloudinary **authenticated** delivery type (`utils/cloudinaryClient.js` `ensureAuthenticated`); the DB stores the unsigned authenticated URL, which answers 401 if opened directly. Every API response re-signs URLs (§1). Customer avatars (`POST /api/storefront/me/avatar`, ≤2 MB, browser-downscaled) are stored the same way in `ecommerce-media/profiles/`.
4. Product images reference Media records; deleting a product cascades its reviews but media assets are managed from the Media module (delete-impact warnings show usages).

## 10. Settings flow (admin → storefront)

1. Admin Settings UI (`admin/services/settingsService.ts`) reads `GET /api/settings` (behind unlock) and writes sections via `PUT /api/settings` / `PUT /api/settings/:id`, `PUT /api/settings/appearance`, `PUT /api/settings/integrations/:slug` — every write behind the per-save password check.
2. The storefront reads **only** the allowlisted projection `GET /api/storefront/config` (`getStoreConfig`): appearance (resolved palette colours), storeName, tagline, logo, favicon, `currency`, timeZone, contactEmail, phone, `whatsapp`, `workingHours`, `socials{}` and the store's own public `address{}` (added in Phase A so the storefront contact surfaces can show them), enabled paymentMethods (+ auto-offered COD/Stripe/PayPal per §8), `stripePayAvailable`, `stripePublishableKey`. **No costPrice, no customer data, no secrets** ever leave through this endpoint.
3. Storefront server reads use ISR (`next: { revalidate: 60 }`, `lib/api.ts`), so Settings changes propagate to the storefront within ~a minute with no redeploy. Admin appearance/currency changes apply to the admin itself from the same document (`services/appearance.ts`, `services/currency.ts`).
4. Currency: the `general.currency` ISO code drives `formatMoney()` on the storefront (`Intl.NumberFormat`, `lib/api.ts`) and the admin formatter (`services/currency.ts`). Amounts are plain numbers — changing the code changes symbol/format only, never values. Code fallbacks when unset: backend `'USD'`, storefront default config `'USD'`.

## 11. Storefront → backend calls per page

All through `storefront/lib/api.ts`. Server reads (ISR 60s): `fetchStoreConfig`, `fetchCategories`, `fetchProducts`, `fetchProductBySlug`, `fetchShippingOptions`, `fetchProductReviews`. Client reads/writes: `apiCall` (12s timeout).

| Page | Calls |
|---|---|
| `/` home | `GET /config`, `GET /products` (new arrivals + featured sorts), `GET /categories` — the **same helpers/endpoints as /shop** |
| `/shop`, `/category/[slug]` | `GET /products` (filters/sort), `GET /categories`, `GET /config` |
| `/product/[slug]` | `GET /products/:slug`, `GET /products/:id/reviews` (approved only), related = `GET /products` |
| `/cart` | `GET /offers`, `PUT /me/cart` (signed in), `POST /quote` |
| `/checkout` | `GET /config`, `GET /shipping-options`, `POST /quote`, `POST /orders`, then per method: `stripe-intent` / `stripe-verify`, `paypal-session`; `GET /me` + `GET /me/offers` when signed in |
| `/track-order` | `POST /track-guest` (guests: order # + email/phone) or `POST /track` (signed-in) |
| `/account` | `GET /me`, `PUT /me`, `POST /me/avatar`, `PUT /me/password`, `GET /me/orders`, `GET /me/reviews`, `GET /me/offers` |
| `/account/orders`, `/account/orders/[id]` | `GET /me/orders`, `GET /me/orders/:id`, returns endpoints |
| `/wishlist` | `PUT /me/wishlist`, `GET /products` (recommendation rail) |
| header/search | `GET /products` (debounced live results, limit 6) |

## 12. Admin → backend calls

Via `admin/services/api.ts` (axios + Bearer). Dashboard: `GET /api/dashboard`, `/revenue-range`. Modules: the §3 staff routes (list/get/create/update/delete, `/analytics`, `/batch`, export via `/api/export/:module` as xlsx blob). Settings: §10. Auth: §5. Notifications: `GET /api/notifications`. Global search: `GET /api/search`. Shell bootstrap: `GET /api/settings/bootstrap` + `GET /api/permissions/me`.

## 13. Backend infrastructure notes

- **Mongo connection IS cached for serverless**: `config/db.js` keeps a module-level `cachedPromise` and short-circuits on `mongoose.connection.readyState >= 1`; failures clear the cache for the next request. `app.js` awaits it per request.
- Transactions: `utils/transactions.js` `withTransaction` (used by order create/update, batch ops, refunds); falls back explicitly when the deployment has no replica set.
- Rate limiting/throttling: `middleware/rateLimit.js` (storefront payment/order limiters) + `utils/authThrottle.js` (login/register locks in `AuthThrottle`).
- Soft delete everywhere (`utils/softDelete.js`): deletes move records to Settings → Deleted Items (restore/permanent-delete via `/api/trash`); delete-impact + cascade rules in `utils/deleteImpact.js`.
- Tests (Phase C): backend Jest + Supertest suites in `backend/tests/` (self-contained replica-set MongoDB); storefront Playwright E2E in the storefront repo's `e2e/` (boots its own local stack). See `docs/TESTING.md`. CI workflow files exist in the Phase C branches but are **not yet on main** — pushing `.github/workflows/*` needs the `workflow` token scope (owner action, see `docs/LAUNCH_CHECKLIST.md`).
