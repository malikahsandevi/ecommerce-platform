# SECURITY — Ahsan Mart E-Commerce Platform

What protects the store, how secrets are handled, and what to do when
something goes wrong. Audit evidence: [AUDIT_REPORT.md](AUDIT_REPORT.md)
(Phase C — 71/75 attack cases blocked, 0 Critical / 0 High open).

## 1. What is protected, and how

- **Authentication:** passwords hashed with bcrypt; JWT (HS256)
  sessions; the signing secret lives in the database Settings store
  with an env fallback. Staff and customer accounts are separate
  worlds — a customer token never opens a staff route, and the admin
  login refuses Customer accounts.
- **Two-factor (staff):** TOTP 2FA is **mandatory for every staff
  account**, including the Super Admin — enrolment happens at first
  login and cannot be skipped. 10 one-time recovery codes (SHA-256
  hashed, shown once) cover a lost phone.
- **Authorization:** default-deny. Every staff router requires
  `protect` + `requireStaff`, then a per-route permission from the
  role matrix (Settings → Users & Roles). Anything a role can't use is
  shown locked, never silently hidden — and the API refuses it anyway.
- **Settings lock:** reading Settings needs a 15-minute unlock with
  your own password; **every Settings write re-verifies your password
  per save**. Backup and order-expiry controls are Super-Admin-only.
- **Throttling:** login/register locks (5 fails/account, 20/IP →
  15 min, HTTP 429); rate limits on storefront order/payment/tracking
  endpoints. Error messages are generic — no account enumeration.
- **Orders:** the server re-prices everything (client-sent prices and
  totals are ignored), decrements stock atomically inside a
  transaction, and dedupes double-submits with an idempotency key.
  Guest tracking answers a byte-identical generic 404 for any mismatch
  and only ever shows a masked phone number.
- **Payments:** Stripe webhooks verified by HMAC-SHA256 over the raw
  body; "paid" is only ever set after the backend re-reads the payment
  from the gateway (Stripe verify / PayPal capture) with an exact
  amount + order match. Gateways are **flag-disabled by default**
  (COD-only) until the owner enables them in Settings.
- **Media:** catalogue images are public; return photos, invoices,
  customer uploads and avatars are stored as Cloudinary
  *authenticated* assets — the stored URL answers 401 anywhere, and API
  responses carry freshly signed URLs. Script-bearing SVGs are
  rejected on upload.
- **Data hygiene:** API responses never contain password hashes, TOTP
  secrets, recovery-code hashes or reset-token hashes (Phase C scanned
  108 captured responses). Password-reset tokens are hashed,
  single-use, 1-hour. Customer deletion (anonymisation) scrubs PII
  behind a password gate while keeping order totals for the books.
- **Transport/headers:** HTTPS on Vercel; the API sets HSTS,
  `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: no-referrer`, CSP `frame-ancestors 'none'`, and
  CORS is an allowlist (the two production origins + localhost).
  Deletes are soft (Settings → Deleted Items) with delete-impact
  warnings — orders are never hard-deleted by the UI.

## 2. Secrets handling

- **Where secrets live:** production secrets live in exactly two
  places — (a) Vercel env: **`MONGO_URI` only** (+ `CRON_SECRET` when
  the scheduled jobs are enabled), and (b) the **database Settings
  store** (Cloudinary, JWT secret, Stripe/PayPal keys, SMTP, courier
  keys), entered in the admin panel, **masked on read**, Super-Admin
  territory behind the Settings lock.
- **Never** commit a real `.env` (git-ignored in every app), never put
  a key in code, docs, screenshots shared publicly, or chat messages.
  `.env.example` files list names + placeholders only.
- **Rotation:**
  - *Settings-store keys* (gateways, Cloudinary, SMTP, couriers):
    generate the new key at the provider → paste it in Settings →
    use the built-in **Test** button → the old key can be revoked at
    the provider.
  - *JWT secret:* change it in Settings; all existing sessions are
    invalidated (everyone logs in again — expected).
  - *`MONGO_URI`:* rotate the Atlas database user's password, update
    the Vercel env var, redeploy the backend.
  - *`CRON_SECRET`:* regenerate in Settings → Backup and set the same
    new value on the Vercel backend project.
  - *Staff passwords / 2FA:* each user changes their own in the panel;
    a Super Admin can reset access for a locked-out staff member.

## 3. If a secret leaks

1. **Revoke first, investigate second.** Rotate the leaked key at its
   provider (see §2) — a rotated key makes the leak worthless.
2. If a **staff account** may be compromised: deactivate it
   (Settings → Users), force a password change, and review the
   **Activity** log for actions under that account.
3. If **`MONGO_URI`** leaked: rotate the Atlas user password
   immediately (the database is the whole store).
4. Check the Activity log + provider dashboards (Stripe/Cloudinary)
   for misuse in the exposure window; note times and affected records.
5. Restore from a backup snapshot if data was tampered with (§4).

## 4. Backup and restore

- Admin → **Settings → Backup**: manual snapshots, scheduled backups
  (daily/weekly — needs `CRON_SECRET` set on the backend project and
  the schedule enabled), restore.
- Every restore first takes a **pre-restore safety snapshot** (newest
  3 kept) and **aborts if that snapshot fails** — a restore can always
  be undone.
- A backup file is **complete**: it carries every collection (settings,
  products, orders, returns, the activity log, stored snapshots, …)
  AND the account credential material (password hashes, two-factor
  secrets and recovery-code hashes), so a restore — even onto an
  empty database — brings back a store its owner can actually sign
  into and run. That makes the file as sensitive as the store's keys:
  creating and restoring backups is Super-Admin-only behind the
  per-save password check, and the file must be kept private. The one
  deliberate exclusion is the transient login-throttle counters; a
  restored system starts with clean throttles. Every restore is
  written to the activity log.
- Atlas keeps its own snapshots per its tier policy; the app-level
  backup is the one you can restore from the panel without Atlas
  access.
- **Practice:** after any restore, run the smoke test in
  [DEPLOYMENT.md](DEPLOYMENT.md) §8.

## 5. Incident checklist

- [ ] Identify what is affected (storefront down? wrong prices? suspicious orders?)
- [ ] `GET /api/health` — is the API up, is the DB connected?
- [ ] Vercel dashboards: latest deployments, function errors
- [ ] Activity log: recent staff/system actions around the start time
- [ ] If money is involved: pause the affected gateway in Settings → Payments (COD keeps the store running)
- [ ] If data was changed wrongly: restore the newest good snapshot (§4)
- [ ] If a secret or account is involved: §3
- [ ] Write down what happened, when, and what you changed — while it is fresh
