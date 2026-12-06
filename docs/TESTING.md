# TESTING — Ahsan Mart E-Commerce Platform

Three layers: backend unit/API tests (Jest + Supertest), storefront
end-to-end tests (Playwright), and the manual QA checklist from the
Phase C audit. Phase C baseline (2026-12-06): **Jest 55/55 green**,
**Playwright 7 passed / 5 skipped / 0 failed**, fix-wave re-test 19/19.
Full results: [AUDIT_REPORT.md](AUDIT_REPORT.md).

## 1. Backend tests (Jest + Supertest)

```bash
cd ecommerce-platform/backend
npm test            # jest --runInBand
```

- Suites live in `backend/tests/` (auth incl. 2FA, authorization
  matrix, products, orders + totals/coupons, concurrency — 10 parallel
  orders for the last item, guest tracking, validation).
- **Self-contained:** the harness starts its own single-node MongoDB
  **replica set** (order creation uses transactions). It uses, in
  order: `MONGO_URI` if set, a local portable `mongod` if present, or
  `mongodb-memory-server` (one-time binary download). Every test file
  gets its own database, so suites are independent.
- A green run ends with `Test Suites: 7 passed` / `Tests: 55 passed`
  (counts grow as suites are added — what matters is 0 failed).

## 2. Storefront E2E tests (Playwright)

```bash
cd storefront
npm run test:e2e    # playwright test
```

- Specs in `storefront/e2e/`: COD checkout flow (desktop **and**
  mobile 360 px), guest order tracking, admin sign-in → create product
  → process an order, smoke tests.
- Playwright boots the **whole local stack itself** (see
  `playwright.config.ts`): a private replica-set mongod (port 27025),
  the real backend (5975), production builds of the storefront (3100)
  and the admin (3200), seeded by `e2e/seed.mjs`. First run therefore
  includes two production builds — allow several minutes.
- One-time browser download if Playwright browsers are missing:
  `npx playwright install chromium`.
- The 5 "skipped" in the baseline are desktop-only specs running under
  the mobile project — by design, not failures.
- The E2E boot scripts expect the two repos cloned **side by side**
  (the admin build is taken from the sibling platform repo;
  `E2E_BACKEND_DIR` / `E2E_ADMIN_DIR`-style env overrides are
  documented at the top of `e2e/boot-*.sh`).

## 3. CI

GitHub Actions workflows for both repos (install → lint/type-check →
test → build on every PR and push to main) were written in Phase C.
**They are not on `main` yet:** the GitHub token used for pushes lacks
the `workflow` scope, so `.github/workflows/*` commits cannot be
pushed until the owner refreshes the token
(`gh auth refresh -h github.com -s workflow`). Until then, run §1 + §2
locally before merging — the workflows run exactly these commands.
When CI is live: a red run blocks merge; read the failing job's log
top-down — the first failure is the real one, later steps are skipped
dependents.

## 4. Manual QA checklist (from Phase C — re-run before big releases)

Customer journey (storefront):

- [ ] Home loads with real counts; every link works; categories menu works
- [ ] Search: partial word, no results, special characters, very long text
- [ ] Filters + sort + pagination; URL sharing and back button keep state
- [ ] Product: gallery, variants, out-of-stock behaviour, quantity capped at stock, reviews, related products
- [ ] Cart: add/update/remove, survives refresh and login/logout, guest cart merges on login
- [ ] Coupon: valid, invalid, expired, minimum amount, usage limit, per-customer limit
- [ ] Checkout: guest and logged-in, validation errors, bad phone format, double-click Place Order (must create ONE order), refresh mid-submit
- [ ] Success page totals in PKR match the order in the admin
- [ ] Track order: right details → status timeline; wrong details → the same generic error
- [ ] Account: register, wrong password, forgot/reset (expired + reused token), addresses, returns request
- [ ] 404 and error pages show the house pages, not framework defaults

Admin:

- [ ] Login/logout; 2FA enrolment and recovery-code login; logged-out deep link shows no data
- [ ] Dashboard numbers equal the database (orders, revenue, customers)
- [ ] Product create/edit/delete incl. image limits, variants, draft vs published, slug uniqueness
- [ ] Order lifecycle incl. cancel (stock + coupon restored), courier + tracking, invoice/packing-slip print
- [ ] Reviews approve/reject/reply; product rating recalculates
- [ ] Returns lifecycle incl. restock at Mark Received
- [ ] Reports totals + Excel export match the screen
- [ ] A Settings change (e.g. phone number) appears on the storefront within ~a minute, no redeploy

Security spot-checks (full suite: [AUDIT_REPORT.md](AUDIT_REPORT.md) §C3):

- [ ] Staff route without a token → 401; customer token on a staff route → 403/401
- [ ] Another customer's order id → the same generic error as a wrong one (no IDOR)
- [ ] Register with a `role` field → account is still a Customer
- [ ] Login brute force → 429 after the throttle limit
