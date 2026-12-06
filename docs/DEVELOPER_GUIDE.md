# DEVELOPER GUIDE — Ahsan Mart E-Commerce Platform

For a developer setting this system up for the first time. Follow §1 top
to bottom and all three apps will be running locally. Everything here
was verified end-to-end in the Phase D fresh-clone test.

**The three apps**

| App | Repo / folder | Local URL |
|---|---|---|
| Backend API (Express + MongoDB) | `ecommerce-platform/backend` | http://localhost:5000 |
| Admin panel (Next.js) | `ecommerce-platform/admin` | http://localhost:3001 |
| Storefront (Next.js) | `storefront/` (separate repo) | http://localhost:3000 |

Architecture, data models and request flows: [SYSTEM_MAP.md](SYSTEM_MAP.md).
Full route inventory: [API_ROUTES.md](API_ROUTES.md) · API docs: [API.md](API.md).

---

## 1. Local setup, step by step

### 1.0 Prerequisites

- **Node.js 20 or newer** (developed on Node 24) and npm.
- **MongoDB** — either a local `mongod` (any recent version) or a free
  MongoDB Atlas cluster. The steps below use a local `mongod`.
- Git.

### 1.1 Clone both repos side by side

```bash
git clone https://github.com/malikahsandevi/ecommerce-platform.git
git clone https://github.com/malikahsandevi/storefront.git
```

### 1.2 Start MongoDB locally

```bash
mkdir -p ~/mongo-data
mongod --dbpath ~/mongo-data --bind_ip 127.0.0.1 --port 27017
```

Leave it running in its own terminal. (A single-node instance is fine
for development; order transactions fall back gracefully without a
replica set — the automated tests start their own replica set.)

### 1.3 Backend

```bash
cd ecommerce-platform/backend
cp .env.example .env
```

Edit `.env` and set at least:

```ini
MONGO_URI=mongodb://127.0.0.1:27017/ecommerce
JWT_SECRET=any-long-random-string
ADMIN_EMAIL=admin@example.com
ADMIN_PASSWORD=choose-a-strong-password
```

Then:

```bash
npm install
npm run dev
```

Verify in a second terminal:

```bash
curl http://localhost:5000/api/health
# {"status":"ok","db":"connected","timestamp":"..."}
```

The root URL answers too: `curl http://localhost:5000/` → `Server live hai!`

### 1.4 Seed demo data (safe to re-run)

```bash
cd ecommerce-platform/backend
node scripts/seed-demo.js
```

Creates 2 main categories with subcategories, 2 brands and 6 published
products with PKR prices — only what is missing, so re-running it
changes nothing. The first **Super Admin** account is seeded
differently: it is created automatically on the **first admin login
attempt** using `ADMIN_EMAIL` / `ADMIN_PASSWORD` from the backend
`.env`; afterwards the password lives hashed in the database and those
variables are ignored.

### 1.5 Admin panel

```bash
cd ecommerce-platform/admin
cp .env.example .env.local     # already points at http://localhost:5000/api
npm install
npm run dev -- -p 3001
```

Open http://localhost:3001 — the sign-in popup appears over the
dashboard shell (there is no separate login page by design). Sign in
with the `ADMIN_EMAIL` / `ADMIN_PASSWORD` from §1.3. **Two-factor
authentication is mandatory for every staff account**: the first login
walks you through enrolling an authenticator app (TOTP) and shows 10
one-time recovery codes — save the codes somewhere safe.

### 1.6 Storefront

```bash
cd storefront
cp .env.example .env.local
```

Edit `.env.local` for local development:

```ini
NEXT_PUBLIC_API_URL=http://localhost:5000
NEXT_PUBLIC_SITE_URL=http://localhost:3000
```

Then:

```bash
npm install
npm run dev
```

Open http://localhost:3000 — the demo products from §1.4 are on the
home page and under /shop.

**Total: three terminals for the apps + one for MongoDB.** That is the
whole setup — no Docker, no extra services. Cloudinary/Stripe/PayPal
keys are NOT needed to run locally; the store runs COD-only until keys
are added in the admin Settings (see §4).

---

## 2. Coding conventions

- **English only** in all UI text, API messages and code comments that
  ship. (A few legacy backend comments are Roman Urdu — don't add more.)
- **Money is a plain number** in the store's currency. Never hard-code a
  currency symbol: the storefront formats with `formatMoney()`
  (`storefront/lib/api.ts`), the admin with `admin/services/currency.ts`,
  both driven by Settings → General → currency.
- **The backend is the only source of truth** for prices, stock,
  shipping and totals. Frontends never compute a total the server
  hasn't quoted (`POST /api/storefront/quote`).
- **Staff API default-deny:** every staff router starts with
  `router.use(protect, requireStaff)` and adds
  `requirePermission(module, action)` per route. New routes must follow
  the same pattern — see §3.
- **Soft delete everywhere:** deletes go through
  `backend/utils/softDelete.js` (records land in Settings → Deleted
  Items and can be restored). Never hard-delete in a controller.
- **Admin UI:** use the house components (`components/ui/`,
  `components/models/`) — custom Select, DateRangePicker, FormModal,
  ConfirmDialog, toasts. No native `<select>`, no browser-default date
  inputs, no `window.confirm`. Every list page follows the same shape:
  FilterBar + table + DetailPanel popup + ModuleAnalytics.
- **Admin i18n:** user-visible strings go through the dictionary
  (`admin/services/i18n-dict.ts`, 9 languages, layout always LTR). Add
  the key in every language when you add a string.
- **Palettes are mirrored:** the 7 theme palettes exist in BOTH
  `admin/services/palettes.ts` and `backend/config/palettes.js` and must
  never drift apart. Same for the services catalogue:
  `admin/services/serviceCatalogue.ts` mirrors `backend/config/services/`
  — change both or neither.
- **Integration definitions are data, not code paths:** a Settings
  catalogue entry does NOT mean the feature works at checkout. Only
  Stripe, PayPal and the courier booking/sync flows have real consumers
  (see SYSTEM_MAP §8). Never claim otherwise in UI text.
- **Tests:** backend changes that touch orders/auth/products should
  keep `cd backend && npm test` green; storefront flow changes should
  keep the Playwright suite green (see [TESTING.md](TESTING.md)).

## 3. How to add things

### 3.1 A new API endpoint

1. Add the route in the matching `backend/routes/<resource>.js` file
   (create a new file + mount it in `backend/app.js` for a new resource).
2. Staff routes: keep the router-level `protect, requireStaff` guard and
   add `requirePermission('<Module>', '<action>')`.
3. Put logic in a controller (`backend/controllers/`), validate input
   there, and answer errors as `{ message }` JSON — the central error
   handler keeps that shape.
4. If the endpoint changes catalogue data the storefront reads, check
   whether `controllers/storefrontController.js` needs the matching
   public projection — never expose staff fields (costPrice, secrets)
   through `/api/storefront/*`.
5. Add the route to [API_ROUTES.md](API_ROUTES.md) and regenerate the
   OpenAPI spec: `node backend/scripts/generate-openapi.js`.
6. Add/extend a Jest suite in `backend/tests/` for the new behaviour.

### 3.2 A new admin page

Most admin modules are **config-driven**: `admin/app/[pages]/page.tsx`
renders any module described in `admin/config/` (see the existing
`*Config.ts` files) and registered in
`admin/services/resourceRegistry.ts` + `admin/config/navItems.ts`.
For a standard CRUD module, copy the closest existing config and adjust
fields/columns. Bespoke pages (Dashboard, Reports, Activity, Returns,
Settings) live as their own folders under `admin/app/`. Reuse the list
page shape (FilterBar, table, detail popup, analytics block) so the
panel stays uniform.

### 3.3 A new storefront page

Add a route folder under `storefront/app/`. Server-rendered catalogue
reads go through `storefront/lib/api.ts` (`fetchStoreConfig`,
`fetchProducts`, …) with ISR (`revalidate: 60`); interactive calls use
`apiCall` (12 s timeout). Add the page's metadata (title, description,
canonical, Open Graph) like the existing pages, and add private pages
to the `noindex` set in `app/robots.ts`. Product cards must use the
shared `components/ProductCard.tsx` — never a page-local card.

## 4. Working with Settings-driven services

Credentials for Cloudinary, Stripe, PayPal, SMTP, couriers etc. live in
the **database Settings store**, entered in the admin under Settings
(each write asks for your account password — the Settings lock). Env
variables are only a bootstrap/fallback. Locally you can leave all of
them empty: uploads then have nowhere to go (media upload will fail
honestly), payments stay COD-only, emails are skipped. To test uploads
locally, create a free Cloudinary account and enter its keys in
Settings → Storage (or set `CLOUDINARY_*` in `backend/.env`).

## 5. Branching and PR rules

- `main` is the deploy branch for both repos (Vercel deploys from it) —
  never commit half-finished work to it.
- Work on a feature branch (`phase-x-…`, `fix/…`), keep commits scoped
  to one concern, and stage files **by explicit path** (never
  `git add -A` — the platform tree can carry unrelated scratch files).
- Before merging: backend `npm test`, admin `npm run build`, storefront
  `npm run build` + the E2E suite when flows changed — all green.
- Commit messages: short imperative summary (`fix: …`, `feat: …`,
  `docs: …`), body explains *why* when it isn't obvious.

## 6. Debugging tips

- **Backend request log:** the dev server prints
  `[timestamp] --- METHOD --- /api/...` per request — first place to look.
- **"Database connection failed" (500) on every /api call:** the gate in
  `app.js` couldn't reach MongoDB. Check `mongod` is running and
  `MONGO_URI` is right; `curl /api/health` tells you the DB state
  without needing the gate.
- **Admin loads but every list is empty / 401s:** the admin is pointing
  at the wrong backend — check `NEXT_PUBLIC_API_URL` in
  `admin/.env.local` (it must include the `/api` suffix) and restart the
  admin dev server (NEXT_PUBLIC_* values are read at startup).
- **Settings pages answer 403 `SETTINGS_LOCKED`:** unlock Settings with
  your account password first (15-minute proof); every save then asks
  for the password again per save. That is by design, not a bug.
- **A Cloudinary image URL opens as 401 in the browser:** expected —
  stored URLs are authenticated-type and only work when freshly signed
  by the API in a response. Always render URLs that came from an API
  response, never a stored/raw one.
- **Storefront shows stale settings:** server reads are ISR-cached for
  60 s. Wait a minute (or restart the dev server) after a Settings change.
- **Product created but invisible on the storefront:** status must be
  `published`, the category must be a subcategory (products don't list
  from main categories directly), and the seed/demo guard — check the
  product in the admin list first.

## 7. Common errors and fixes

| Symptom | Cause | Fix |
|---|---|---|
| `MONGO_URI is not set` | `backend/.env` missing | `cp .env.example .env` and fill it in (§1.3) |
| Login returns 429 | Auth throttle (5 fails/account, 20/IP → 15-min lock) | Wait out the lock or restart with a fresh DB; check `AUTH_THROTTLE_LOCK_MINUTES` |
| First login keeps asking for 2FA setup | Enrolment not completed | Finish the TOTP enrolment; there is no skip by design |
| Media upload rejected as too large | JSON body limit is 15 MB (base64 photos) | Use the direct-to-Cloudinary upload from the Media page, or a smaller file |
| Checkout offers no card payment | Gateways are flag-disabled by default (COD-only) | Settings → Payments: add keys and enable the gateway flag |
| `npm test` (backend) downloads a Mongo binary | No local mongod found | Expected one-time behaviour (mongodb-memory-server); or it reuses `MONGO_URI` when set |
| Storefront build warns about missing site URL | `NEXT_PUBLIC_SITE_URL` unset | Set it in `storefront/.env.local` (§1.6) |
