# AUDIT REPORT — Phase C: Full System Audit

**Date:** 2026-12-06 · **Scope:** platform repo (Express/Mongoose backend + Next.js admin) and storefront repo (Next.js), at Phase A + Phase B completion (platform `1cfed19`, storefront `3d187c7`).
**Method:** all dynamic testing ran on private local stacks (local mongod replica sets + the real backend/admin/storefront production builds, seeded to mirror the live Phase A state: PKR, COD only, Standard Delivery Rs 250 / free above Rs 5,000). **No live data was mutated**; live checks were read-only (status, headers, public endpoints). Fixes were developed on the `phase-c-integration` branches and re-tested before merge.
**Companion document:** `docs/API_ROUTES.md` — all 183 routes (method, path, auth, role/permission, validation, notes), generated from the route files and verified against a running backend (31/31 sampled).

---

## 1. Headline results

| Workstream | Result |
|---|---|
| C1 Customer journeys | **101/103** checks passed |
| C2 Admin | **64/65** (the one FAIL was a test-harness artefact; the underlying behaviour was probe-verified — see PC2-02) |
| C3 Security attack suite | **71/75** attacks blocked / configs confirmed; 0 Critical, 0 High |
| C4 Consistency | **22/22** |
| C5 Non-functional | Lighthouse + axe + SEO + versions — see §6 |
| C6 Automated tests | Backend Jest **55/55**; Playwright E2E **7 passed, 5 skipped (desktop-only specs under the mobile project), 0 failed**; after the fix wave the Jest suites were re-run against the fixed code: **55/55** |
| Fix-wave re-test | **19/19** targeted re-tests pass (one initial failure found and fixed during the wave — see PC1-04 note) |
| **Open Critical / High** | **0 / 0** |

Every Critical/High found was fixed. Every Medium was fixed except PC5-02 (needs an owner account) and PC5-06 (a bundle-optimisation project, not a quick fix). Remaining Lows are fixed or in the backlog (§8) with reasons.

---

## 2. Findings register (bug-record format)

### C1 — Customer journeys

| ID | Sev | Area | Steps → Expected vs Actual | Fix (commit) | Status |
|---|---|---|---|---|---|
| PC1-01 | Low | Seed field mapping | Seed wrote `general.email`; the Setting model field is `general.storeEmail`, so the seeded contact email never surfaced. **Test-harness artefact, not a product bug** (the admin Settings flow uses the correct field). | Seed corrected in the audit harness (`general.storeEmail`) | Closed — not a product defect |
| PC1-02 | Low | Seed field mapping | Seed wrote `compareAtPrice`; the Product model field is `comparePrice`. Same class as PC1-01. | Seed corrected (`comparePrice`) | Closed — not a product defect |
| PC1-03 | Medium | Checkout validation | Guest order with phone missing, or `phone: "abc"` → expected 400; actual **201, order created** (a COD order the courier cannot call). | `ff600d0` — `placeOrder` validates the phone (digits/spaces/`+`/`-`/parentheses, 10–15 digits) → 400 "Please enter a valid phone number." Re-test: missing → 400, `"abc"` → 400, valid numbers pass | **Fixed** |
| PC1-04 | Medium | Checkout idempotency | Double-submit (double-click / retry / refresh mid-submit) with the same customer → expected one order; actual **two distinct orders, stock decremented twice**. | `ff600d0` + `2773bae` — `Order.idempotencyKey` (partial unique index over string keys), `placeOrder` dedupes per customer and returns the existing order in the normal 201 shape; the storefront checkout mints one key per attempt (sessionStorage, cleared on success — storefront `6ba0269`). Re-test: repeat submit → same order number, stock −1 exactly; different key → new order. **Note:** the first implementation used a sparse unique index, which still indexes stored `null`s and rejected every second *keyless* order — caught by the Jest orders suite during the fix wave and corrected to a partial index in `2773bae` | **Fixed** |
| PC1-05 | Low | Guest double-submit | Two rapid guest submits with a new email → one order + a spurious 400 "email already in use" from the guest-account creation race. | Resolved by the PC1-04 idempotency path (the repeat submit now returns the placed order before account creation is re-attempted) | **Fixed** (via PC1-04) |

Passed highlights: full coupon matrix with exact money math (PUBLIC10, WELCOME15 incl. the per-customer grant verified in the response **and** the DB record, MIN10000 threshold, FIRST20 first-order-only, FREESHIP, EXPIRED10, LIMIT1, PERCUST1); totals parity (Lahore zone override Rs 200, pickup Rs 0, free ≥ Rs 5,000, Express Rs 600); stale/injected client prices ignored; byte-identical generic errors for tracking and login (no enumeration); reset-token lifecycle (expired / reused / superseded all rejected, only the SHA-256 hash stored); returns lifecycle with DB-verified restock; search edge cases (partial, no-result, `<script>`, `%`, 500-char) all sane.

### C2 — Admin

| ID | Sev | Area | Steps → Expected vs Actual | Fix (commit) | Status |
|---|---|---|---|---|---|
| PC2-01 | Low | Auth — logout / token invalidation | `POST /api/auth/logout` → **404; no server-side invalidation exists** (stateless JWT; logout is a client-side token discard). | — | **Backlog** (accepted risk; a token denylist is a larger change — see §8) |
| PC2-02 | Low | Activity log attribution | Order status-change entries carried `actor: null` (the customer was recorded as the entry's person, not the acting staff member). | `ff600d0` — staff status-change logging (incl. auto-assign / COD-paid / refund-flip consequences) now passes the staff actor. Re-test verified at API **and** DB level (entry carries the Super Admin's id). Pure system entries (e.g. courier auto-booking notes) correctly stay actor-less | **Fixed** |
| PC2-03 | Info | Admin list filters | Bare `?status=` / `?search=` params are ignored by design; the paginated contract (`?page&filters=&search=&from=&to=`) is the supported one and was verified working. | — | Closed — by design, documented here |

Passed highlights: dashboard and reports figures equal independently computed DB truth; settings lock flow (403 `SETTINGS_LOCKED` / `SETTINGS_PASSWORD_REQUIRED`) with changes reflected on the storefront **without a restart**; Excel export is a real .xlsx (spreadsheetml type + PK magic); cancel restores stock **and** releases the coupon; courier auto-assign invents **no** tracking number; anonymise scrubs PII only with the security password.

### C3 — Security

Attack suite: **71/75 blocked**. Blocked outright: no-token access on all 22 protected route groups sampled; IDOR on orders/returns/tracking (byte-identical errors); role escalation (register with `role:"Super Admin"` → Customer); NoSQL injection on 5 surfaces; mass assignment on orders; price/total tampering (server recomputed Rs 4,999 + Rs 200 Lahore shipping = Rs 5,199 over the client's injected figures); quantity tampering; 16 MB body → 413 (the JSON limit is deliberately 15 MB for base64 media uploads); coupon replay matrix; last-stock race (exactly 1 of 10 parallel orders won, stock never negative); brute force → 429 on both logins (AuthThrottle 5/account + 20/IP, 15-min lock); enumeration (identical responses); JWT tamper / wrong secret / expired / `alg:none` → 401; CORS (evil origin not echoed); XSS (API is JSON-only); open redirect. Config confirmed: manual security headers, no stack traces, no password hashes / TOTP secrets / reset secrets in any of 108 captured responses, pagination on list endpoints, indexes, transactions on order creation.

| ID | Sev | Area | Steps → Expected vs Actual | Fix (commit) | Status |
|---|---|---|---|---|---|
| PC3-01 | Medium | Mass assignment — products | Staff `POST /api/products` with `averageRating: 5, reviewCount: 9999` → stored verbatim (a staff session could fake a product's displayed rating). | `901f3bb` — `normalizeProductInput` strips `averageRating`/`reviewCount` (review-flow-owned). Re-test: create and update both leave them at server values | **Fixed** |
| PC3-02 | Medium | File upload | Script-bearing SVG accepted by `POST /api/media/upload` and stored (delivery is Cloudinary `authenticated`, which mitigates but does not remove the risk). | `901f3bb` — SVGs carrying `<script`, `on*=` handlers, `javascript:` or `<foreignObject` are rejected with 400. Re-test: script SVG → 400, clean SVG → 201. **Residual:** the direct-upload *register* path (asset already on Cloudinary) has no content scan — staff-authenticated signed uploads + authenticated delivery only; noted in §8 | **Fixed** (one residual noted) |
| PC3-03 | Low | Fingerprinting | `X-Powered-By: Express` sent on API responses. | `10e7093` — `app.disable('x-powered-by')`. Re-test: header absent | **Fixed** |
| PC3-04 | Low | Error shape | Unknown non-`/api` route → Express default HTML 404 instead of the JSON shape. | `10e7093` — JSON 404 catch-all. Re-test: `{"message":"Route not found: …"}` | **Fixed** |
| PC3-05 | Low | NoSQL robustness | Admin login with `{"email":{"$gt":""}}` → attack blocked but answered **500** instead of 401. | `37d8b33` — non-string credentials rejected with the generic 401 before any query. Re-test: 401 "Invalid email or password" | **Fixed** |
| PC3-06 | Low | Payment-session endpoints | `stripe-session` / `paypal-session` are public by design with no ownership check. **Inert today** (COD only; gateways flag-disabled, endpoints answer before any session can be created; the amount always comes from the stored order and cannot be altered). | — | **Backlog** — must be revisited *before* any gateway is enabled (§8) |
| PC3-07 | Low | Secrets scan | Full-history scan of both repos: **0 real secrets**, no tracked `.env`. 15 credential-shaped literals, all in `admin/services/serviceCatalogue.ts`, are placeholder/example strings per that file's own header. | — | Closed — owner confirmation note only |

### C4 — Consistency: **22/22**

One order's numbers compared at every surface — product → quote → placement response → DB record → admin detail → customer detail → tracking payload: subtotal/discount/shipping/total **identical everywhere**, arithmetic exact (`total = subtotal − discount + shipping`); stock drops on placement and restores on cancel at every surface simultaneously; status names identical (`cancelled` in DB, admin, tracking, and the backend enum); `createdAt` is UTC ISO everywhere (Asia/Karachi conversion is display-only, frontend-side); settings changes reflect on the storefront without a redeploy/restart.

### C5 — Non-functional (detail in §6)

| ID | Sev | Area | Finding | Fix (commit) | Status |
|---|---|---|---|---|---|
| PC5-01 | Medium | Health endpoint | No `/api/health` existed (live + local 404) — nothing for uptime monitoring to poll. | `10e7093` + `c04c1ec` — `GET /api/health` mounted before the DB-wait middleware; it opens the lazy connection itself and reports `{status, db, timestamp}` (200 connected / 503 not). Re-test: `{status:"ok", db:"connected"}` | **Fixed** |
| PC5-02 | Medium | Error monitoring | No error monitoring anywhere (no Sentry/equivalent). | — | **Backlog** — needs an owner account/DSN (§8) |
| PC5-03 | Medium | Frontend security headers | Both Next.js apps sent HSTS only (no nosniff / frame / referrer / permissions headers); the backend's set is strong. | Platform `0794717`, storefront `6ba0269` — `headers()` in both `next.config.ts` files (nosniff, `X-Frame-Options: DENY`, Referrer-Policy, Permissions-Policy, DNS-Prefetch). Verified on the built apps' responses. No CSP — deliberate (Cloudinary media + inline theme styles; a CSP is a separate tested change) | **Fixed** |
| PC5-04 | Medium | Accessibility — contrast | Axe: 0 critical; 73 nodes, of which 62 were one rule — `color-contrast` on muted text in both apps. | Storefront `6ba0269` + `a750691` — the faintest text tier (`--sf-muted-2`) raised from a 50% to a 65% mix in **both** places it is defined (`globals.css` and the runtime generator `lib/theme.ts`, which had silently overridden the CSS fix — caught on re-measurement); holds ≥ 4.78:1 across all 7 palettes × light/dark. Platform `0794717` — admin sidebar/mobile-nav section labels lost their `/80` opacity. Re-measured (Lighthouse, shop): failing contrast nodes **20 → 6**, and the 6 remaining are the owner's chosen brand palette itself (white text on the primary-orange buttons, 2.8:1; the gradient logo wordmark, 3.74:1) — a design decision, in §8 | **Fixed** (brand-palette remainder → backlog) |
| PC5-05 | Medium | Shop CLS 0.304 | One large shift of the product grid on `/shop` in the audit run. | Re-measured twice on the fixed production build: **CLS 0** on shop and home. The original shift did not reproduce against the warm local stack; recorded as environment-sensitive (cold backend responses delaying the grid's first paint) with the re-measurements as evidence | **Closed — not reproduced** (CLS 0 on re-test) |
| PC5-06 | Medium | Admin bundle / performance | Admin chunks total 2,665 KB (largest 911 KB); local Lighthouse Performance 44, LCP ≈ 7 s. | — | **Backlog** — code-splitting optimisation project (§8) |
| PC5-07 | Low | Admin `<title>` | The admin had no `<title>` anywhere (also live). | `0794717` — root-layout metadata ("Store Admin", generic on purpose: the tenant's name comes from Settings at runtime). Verified in the built app's HTML | **Fixed** |
| PC5-08 | Low | Storefront JSON-LD | Home page had no structured data (product pages already carry Product JSON-LD). | `6ba0269` — Organization + WebSite (with SearchAction) JSON-LD on the home page, fully config-derived. Verified in the served HTML | **Fixed** |

### C6 — Test infrastructure

| ID | Sev | Area | Finding | Status |
|---|---|---|---|---|
| PC6-01 | Low | Index build race | Unique slug/SKU indexes build asynchronously (`Model.init()` never awaited) — a fresh database has a brief window where duplicates could slip in. Production already has its indexes. | **Fixed** — `10e7093`: `connectDB` now awaits every model's `init()` after connecting |
| PC6-02 | Low | Observation | Under load, the checkout quote effect (450 ms debounce) starved once and kept Place Order disabled > 60 s in the browser; the API itself answered in < 1 s. | Backlog — observation only |

---

## 3. C1/C2 coverage notes

Suites: `journey-c1.mjs`, `admin-c2.mjs`, `consist-c4.mjs` (audit harness, local stacks only). Not verifiable locally, with reasons: **email content** (no SMTP in the local stack — the reset flow was verified to the DB: only the token hash is stored; expired/reused/superseded tokens were exercised against the real endpoint); **invoice/packing-slip endpoint** (none exists — the admin order detail is the only invoice-data surface, and its numbers were verified in C4); **real courier booking** (no courier credentials — auto-assign verified, and it invents no tracking number); **gateway flows** (COD-only by the owner's Phase A decision).

## 4. C3 coverage notes

Full attack list and config confirmations in §2/C3. Not verifiable: **stored-XSS rendering inside the frontends** (the API serves JSON only; React escaping is the frontend's layer — no raw-HTML API surface exists); **2FA-verify brute force separately** (it shares the verified AuthThrottle). Configuration fact: the JSON body limit is **15 MB** by design (base64 media), so the brief's ">10 MB" probe is parsed, not rejected; a 16 MB body is rejected with 413.

## 5. C4 coverage notes

See §2/C4 — 22/22, no findings. Orders carry no `currency` field; totals are implicitly the store-config currency (PKR, verified).

## 6. C5 numbers

Lighthouse (mobile, local production builds, pre-fix → post-fix where re-measured):

| Page | Perf | A11y | Best Practices | SEO | Notes |
|---|---|---|---|---|---|
| Storefront Home | 59 → 63 | 96 | 100 | 100 | CLS 0 post-fix |
| Storefront Shop | 55 → 74 | 94 | 100 | 100 | CLS 0.304 → **0**; contrast nodes 20 → 6 |
| Storefront Product | 59 | 96 | 100 | 100 | Product JSON-LD valid |
| Admin Login | 44 | 89 | 96 | 80 | `<title>` + headers fixed post-measurement |
| Admin Dashboard | 44 | 89 | 100 | 80 | Bundle = PC5-06 backlog |

Performance scores on this shared VM/local stack sit in a wide noise band and are LCP-bound by local image serving; Accessibility / Best Practices / SEO are the stable signals. SEO: sitemap well-formed, robots sane, per-page canonical/OG (Phase A A9 fix), unique titles. Versions current: Node 24.22.1, Next 16.4.6 (storefront) / 16.3.2 (admin), Express 5.3.0, Mongoose 9.12.2 — nothing end-of-life. Live uptime probe: all three apps HTTP 200.

**Not verified, honestly:** `npm audit` could not run — this VM's egress returns `403 policy_denied` for the npm audit endpoint in all three apps (payloads saved in the audit workspace); the route is an unrestricted network or GitHub Dependabot. **Cross-browser** (Safari/Firefox/Samsung Internet) is not testable in this environment (Chromium only) — the substitute pass (360 px + 768 px) showed zero horizontal overflow on five storefront pages.

## 7. C6 — tests and CI

- **Backend (Jest + Supertest), `backend/tests/` — 55 tests, 7 suites, all green** (and green again against the fixed code): auth 11 (incl. 2FA enrolment, reset valid/reuse/expired), authorization matrix 9 (incl. a custom role), products 7, orders 11 (totals, free-shipping threshold, coupon set, cancel-restores), concurrency 1 (10 parallel → exactly 1 order), guest tracking 3 (identical 404s + rate limit), validation 14. Each suite runs against its own database on a self-contained replica set.
- **Playwright E2E (storefront repo `e2e/`) — 7 passed, 5 skipped, 0 failed** of 12: COD flow (desktop + mobile 360 px), guest tracking, admin sign-in → create product → appears on storefront → order processing reflected. The 5 skips are desktop-only specs under the mobile project, by design.
- **CI (GitHub Actions)** — workflow files for both repos are written and every job was **simulated locally with the exact workflow steps: green** (install, backend tests, both production builds, E2E). Lint is deliberately not a gate: both repos carry pre-existing lint debt (admin 84 errors, storefront 17) that predates this phase; the new test code is lint-clean. **The workflow files themselves cannot be pushed yet:** the `malikahsandevi` GitHub token's scopes are `gist, read:org, repo` — GitHub rejects pushes containing `.github/workflows/*` without the `workflow` scope. The two `ci:` commits sit as the local tips of the `phase-c-tests` branches (platform `c916d8d`, storefront `8cd7a7e`), one push away once the owner runs `gh auth refresh -h github.com -s workflow`. This is the single owner action outstanding from Phase C (see §9).

## 8. Backlog (unfixed, with reasons)

| ID | Item | Why it waits |
|---|---|---|
| PC2-01 | No logout endpoint / server-side token invalidation (stateless JWT) | A denylist is a real design change; risk accepted and recorded |
| PC3-06 | Payment-session endpoints have no ownership check | Inert under COD-only; **must be fixed before Stripe/PayPal (or any gateway) is enabled** |
| PC3-02 residual | Media *register* path (direct Cloudinary upload) has no SVG content scan | Staff-authenticated signed uploads + authenticated delivery only; add the same scan if direct uploads are ever opened wider |
| PC5-02 | No error monitoring | Needs an owner account + DSN for the chosen provider |
| PC5-04 remainder | White-on-primary button text (2.8:1) and the gradient logo wordmark (3.74:1) fail AA for small text | These are the owner-picked Marketplace palette itself; the remedy (filled buttons in the palette's dark shade, accents stay primary) is an owner design call |
| PC5-06 | Admin bundle 2,665 KB / Performance 44 | Code-splitting project, not a quick fix |
| PC6-02 | Checkout quote debounce can starve under load (observation) | Seen once, API-side healthy; watch |
| — | Pre-existing lint debt (admin 84, storefront 17 errors) | Predates Phase C; CI lint gate stays off until cleaned |

## 9. Phase A + Phase B exit checklists — re-run

### Phase A
- [x] Homepage numbers equal `/shop` numbers; categories section renders — C1 catalog parity (totals and category counts identical on every surface)
- [x] Product rating count equals visible reviews — C1 (count == approved list length; pending reviews neither listed nor counted); PC3-01 fix stops staff-side count forgery
- [x] Guest can place a COD order and track it with order number + email/phone — C1 + Jest guest-tracking + E2E tracking spec; live read-only re-check: generic error byte-identical
- [x] All prices in `Rs …` style; currency from settings — C1/C4; live config re-check: `currency: "PKR"`
- [x] Admin/API protection: no-token `curl /api/orders`, `/api/users` → 401; customer token → 403 — C3 no-token sweep 22/22 + C2. (The brief's "admin URLs redirect to /login" half remains the Phase A recorded deviation: the shell is gated by the login flow and every API call is 401/403-protected; no `middleware.ts` redirect was built, by the Phase A decision.)
- [x] Register with `role:"admin"` does NOT create an admin — C3 (account created as Customer, staff routes 403)
- [x] Two buyers, last item: only one order succeeds; stock never negative — C3 race (1/10 won) + Jest concurrency
- [x] Order confirmation email sent without blocking checkout — verified by construction: with **no SMTP configured at all**, checkout succeeds end-to-end in every local suite, so mail can never block placement; the send itself is fire-and-forget in code. (Inbox content remains unverifiable without an SMTP sink — §3.)

### Phase B
- [x] Every route exists, works with real API data, correct on mobile + desktop — Phase B regression (44/44) + C1/C2 journeys + E2E on the current code
- [ ] **Lighthouse mobile ≥ 90 in all 4 categories on Home, Shop, Product — NOT MET for Performance only.** Accessibility 94–96, Best Practices 100, SEO 100 pass; Performance measures 55–74 on the local stack/VM (was already the position at Phase B sign-off). Tracked as PC5-06; the honest blocker is bundle/image weight, not correctness
- [x] Full flow: browse → filter → product → cart → coupon → checkout (guest, COD) → success → track — C1 + Playwright COD/tracking specs
- [x] No console errors, no hydration warnings, no layout shift — Phase B hydration crawl (16 routes, zero errors) stands; CLS re-measured **0** on home and shop post-fix
- [x] Old unused components/styles removed — as delivered in Phase B; Phase C added no new components (fixes only) and removed none

### Phase C exit criteria
- [x] `docs/AUDIT_REPORT.md` and `docs/API_ROUTES.md` delivered
- [x] 0 Critical, 0 High open (0 Critical and 0 High were found at all; all Mediums fixed except the two recorded exceptions in §8)
- [ ] All tests green in CI — **blocked on one owner action**: the suites are green locally and the CI jobs were simulated green step-for-step, but the workflow files cannot be pushed until the owner refreshes the GitHub token's `workflow` scope (§7)
- [x] Phase A + B checklists re-run — above; the single unmet item is Phase B's Lighthouse Performance ≥ 90 (PC5-06 backlog)

---

## Appendix — evidence

Audit harness + raw outputs: `~/workspace/phaseC-check/` (`SEC-REPORT.md`, `JRN-REPORT.md`, `NFR-REPORT.md`, `TST-REPORT.md`, attack/journey suites, Lighthouse JSON, fix re-test suite `fix-retest.mjs` 19/19). Fix commits: platform `phase-c-integration` — `10e7093`, `901f3bb`, `37d8b33`, `ff600d0`, `2773bae`, `c04c1ec`, `0794717`; storefront `phase-c-integration` — `6ba0269`, `a750691`. Live state was only ever read, never mutated, during this audit.
