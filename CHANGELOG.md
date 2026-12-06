# Changelog

All notable changes to the e-commerce platform (backend + admin; the
storefront keeps its own changelog). Newest first.

## 2026-12-06 — Phase D: documentation & guides

- Full documentation set in `docs/`: DEVELOPER_GUIDE, DEPLOYMENT,
  ADMIN_USER_GUIDE (with Roman-Urdu summary), API, TESTING, SECURITY,
  LAUNCH_CHECKLIST; SYSTEM_MAP refreshed to Phase A–C reality.
- **OpenAPI at `/api/docs`** (+ Swagger UI at `/api/docs/ui`): spec
  generated from `docs/API_ROUTES.md` by
  `backend/scripts/generate-openapi.js` (183 operations, 185 routes
  total with the two docs routes).
- `backend/scripts/seed-demo.js`: idempotent demo catalogue seed.
- `.env.example` added for backend and admin; README rewritten;
  CHANGELOG / CONTRIBUTING / LICENSE added.

## 2026-12-06 — Phase C: full system audit

- Audit of customer journeys, admin, security, consistency and
  non-functional areas: **0 Critical / 0 High** at close
  (`docs/AUDIT_REPORT.md`); 183-route inventory (`docs/API_ROUTES.md`).
- Fixed (Mediums): checkout phone validation, checkout double-submit
  duplicate orders (idempotency keys), product rating-injection strip,
  script-bearing SVG rejection, JSON 404 for unknown routes,
  `X-Powered-By` removed, non-string credential handling.
- Added `GET /api/health` (DB-aware readiness probe).
- Automated tests: backend Jest + Supertest suites (55 tests) and
  storefront Playwright E2E (COD flow desktop+mobile, guest tracking,
  admin product/order flow). CI workflow files written — push pending
  the GitHub `workflow` token scope (owner action).

## 2026-12-05 — Phase B: storefront Marketplace redesign

- Storefront rebuilt in the owner-picked "Marketplace" design
  (orange/teal, Poppins + Inter) with animations; home, catalogue,
  product, cart, checkout, track, account and static pages
  (storefront repo — see its changelog). `docs/DESIGN_SYSTEM.md` in
  the storefront repo.

## 2026-12-05 — Phase A: decisions round

- Currency **PKR**; guest order tracking (order # + email/phone,
  generic errors, masked phone); media public/private split
  (catalogue public, customer uploads private); **COD-only** —
  Stripe/PayPal behind enable flags in Settings; contact fields
  (WhatsApp, hours, socials, address) served to the storefront;
  per-page storefront SEO metadata completed.

## 2026-12-04

- Detail panel became a popup; module analytics graphs sit in its
  place (verified: graphs compute from live data only).
- Row-delete wrong-record bug fixed (list rows keyed by record id;
  the confirm dialog names the record).
- Store information + shipping rate saved by the owner (Ahsan Mart,
  Lahore address; shipping later moved to the PKR values in Phase A).

## 2026-12-03 — Finalization round

- Unit/integration/system testing pass; per-module analytics on every
  admin module; chart restyle (bars+line / donut, owner-picked).
- Real PayPal refunds; security hardening (rate limits, CORS
  allowlist, security headers, SSRF guard, mass-assignment strips).

## 2026-12-01 / 2026-12-02

- PayPal became a real second gateway (session + capture verified
  server-side); core-flows audit (55/55 API, 17/17 browser checks).
- Stripe paid-status defect found and fixed: new
  `POST /api/storefront/orders/:id/stripe-verify` settles orders from
  Stripe directly (webhook is a backstop, no longer the only path);
  intent creation made idempotent per order+amount. Live-proven
  2026-12-02 (order auto-marked Paid within ~a minute).
- Courier auto-booking on order confirm (tracking number stored only
  when the courier's API returns one); Reports/Activity date ordering
  fixed.

## 2026-11-30 — Admin completion programme

- Bulk selection on every list (batch actions + export selected);
  coupon distribution flags (storefront-visible + welcome coupons).
- 15-phase fix programme: full i18n, invoice/packing-slip printing,
  Activity page, scheduled backups, real Stripe refunds, coupon types
  (min-order / first-order / free-shipping), review replies, product
  import, variants, returns/RMA, reports module, unpaid-order expiry
  job, customer anonymisation, server-side pagination.

## 2026-11-26 — Industry-standard programme + Claude review loop

- Customer password recovery (hashed single-use tokens), pay-later
  coherence, default-deny route sweep (130 routes classified), auth
  throttling, 2FA recovery codes, pre-restore safety backups,
  storefront policy pages + config-driven contact surfaces.

## 2026-11-24 / 2026-11-25

- Shipping centre with courier profiles (TCS, Leopards, PostEx, Call
  Courier, Trax) and forward-only tracking sync; category system
  became Main → Sub → Product; Settings lock (unlock + per-save
  password); universal login-time 2FA; soft/hard delete system with
  delete-impact warnings; backup & recovery.
