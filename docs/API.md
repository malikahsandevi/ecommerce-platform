# API — Ahsan Mart E-Commerce Platform

The backend is one Express API used by both frontends. This page is
the orientation + worked examples; the machine-readable spec and the
full route table are:

- **OpenAPI spec (live):** `GET /api/docs` on the backend
  (https://ecommerce-backend-eta-one.vercel.app/api/docs)
- **Swagger UI (live):** https://ecommerce-backend-eta-one.vercel.app/api/docs/ui
- **Full route inventory (185 routes):** [API_ROUTES.md](API_ROUTES.md)
  — method, path, auth, role/permission and validation notes per route.
  The OpenAPI spec is generated from that file:
  `node backend/scripts/generate-openapi.js`.

## Basics

- **Base URLs:** production `https://ecommerce-backend-eta-one.vercel.app`,
  local `http://localhost:5000`. All API paths start with `/api`.
- **Format:** JSON in, JSON out. Request bodies up to **15 MB** (media
  uploads travel as base64 data URLs).
- **Errors:** always `{ "message": "human-readable reason" }` with a
  meaningful HTTP status (400 validation, 401 unauthenticated, 403 not
  allowed, 404 not found, 429 throttled, 500 server). No stack traces.
- **Health:** `GET /api/health` → `{"status":"ok","db":"connected","timestamp":"…"}` (503 when the DB is down).

## Authentication

Two kinds of JWT, both sent as `Authorization: Bearer <token>`:

| Token | Get it from | Unlocks |
|---|---|---|
| Staff | `POST /api/auth/login` (+ mandatory 2FA: `/api/auth/2fa/verify` or the enrolment pair) | Staff routes, per the role-permission matrix (`requirePermission(module, action)` on top of `protect` + `requireStaff`) |
| Customer | `POST /api/storefront/auth/login` (or register) | `/api/storefront/me/*`, signed-in tracking, review submission |

Rules worth knowing:

- **Default-deny:** every staff router requires staff auth; there are
  no anonymous staff reads (Phase C verified this across all routes).
- **Settings lock:** Settings reads need a 15-minute unlock
  (`POST /api/settings/verify-password`); every Settings **write**
  re-verifies the caller's password per save — a token alone is not
  enough.
- **Throttling:** login/register attempts lock after 5 failures per
  account / 20 per IP for 15 minutes (429). Storefront order and
  payment endpoints are rate-limited per IP.
- **Cron endpoints** (`/api/backup/cron`, `/api/cron/order-expiry`)
  take `Authorization: Bearer <CRON_SECRET>` instead of a JWT and fail
  closed. The Stripe webhook (`POST /api/payments/webhook/stripe`)
  authenticates by HMAC signature over the raw body.

## Worked examples

### Staff login (then a protected call)

```bash
curl -X POST http://localhost:5000/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"admin@example.com","password":"…"}'
# → { token, user } — or a 2FA challenge when the account is enrolled:
#   complete it via POST /api/auth/2fa/verify with the temp token.

curl http://localhost:5000/api/products \
  -H 'Authorization: Bearer <staff-token>'
```

### Browse the catalogue (public)

```bash
curl 'http://localhost:5000/api/storefront/products?limit=12'
curl 'http://localhost:5000/api/storefront/products/<slug>'
curl 'http://localhost:5000/api/storefront/config'   # store name, currency, contact, payment methods
```

### Quote → place a guest COD order → track it

```bash
# 1) Server-priced quote (never trust client totals)
curl -X POST http://localhost:5000/api/storefront/quote \
  -H 'Content-Type: application/json' \
  -d '{"items":[{"product":"<productId>","quantity":1}],"city":"Lahore"}'

# 2) Place the order (guest checkout; the server re-prices everything)
curl -X POST http://localhost:5000/api/storefront/orders \
  -H 'Content-Type: application/json' \
  -d '{"customer":{"firstName":"Test","lastName":"Buyer","email":"buyer@example.com","phone":"03001234567"},
       "shippingAddress":{"street":"1 Main Road","city":"Lahore","state":"Punjab","zipCode":"54000","country":"Pakistan"},
       "items":[{"product":"<productId>","quantity":1}],
       "paymentMethod":"Cash on Delivery","idempotencyKey":"<one-per-checkout-attempt, 8-64 chars>"}'
# → 201 with the stored order, e.g. orderNumber "ORD-261206-AB12CD"

# 3) Guest tracking — generic error on ANY mismatch (no enumeration)
curl -X POST http://localhost:5000/api/storefront/track-guest \
  -H 'Content-Type: application/json' \
  -d '{"orderNumber":"ORD-261206-AB12CD","email":"buyer@example.com"}'
# → 200 with status + masked phone, or 404 {"message":"No order matches those details."}
```

Field requirements differ slightly per endpoint (address shape, item
variant labels, coupon codes) — the authoritative per-route validation
notes are in [API_ROUTES.md](API_ROUTES.md), and the controllers in
`backend/controllers/` are the final word.

## Conventions used across the API

- **Pagination:** list endpoints accept `?page=&pageSize=` and then
  answer `{ items, total, page, pageSize, summary }`; without `?page`
  staff lists answer the legacy bare array (both shapes are live —
  see API_ROUTES.md notes per route).
- **Exports** are Excel only: `GET /api/export/<module>` and
  `GET /api/reports/export` return `.xlsx`.
- **Batch actions:** `POST /api/<resource>/batch` answers per-item
  `{ succeeded, failed: [{ id, reason }] }`.
- **Media URLs** in responses are freshly **signed** Cloudinary URLs;
  the stored form is unsigned and answers 401 if opened directly.
  Never persist a signed URL back — request bodies are canonicalised
  automatically.
- **Money** is a plain number in the store's currency (PKR on the live
  store); formatting is a frontend job.
