# DEPLOYMENT — Ahsan Mart E-Commerce Platform

Production runs on **Vercel** (all three apps) + **MongoDB Atlas**
(database) + **Cloudinary** (media). There are no servers to manage.

| Piece | Where | Live URL |
|---|---|---|
| Backend API | Vercel project `ecommerce-backend`, root directory `backend/` of the platform repo | https://ecommerce-backend-eta-one.vercel.app |
| Admin panel | Vercel project `ecommerce-admin`, root directory `admin/` of the platform repo | https://ecommerce-admin-teal.vercel.app |
| Storefront | Vercel project `storefront`, the storefront repo | https://storefront-gilt-xi.vercel.app |
| Database | MongoDB Atlas, cluster `Cluster0`, database `ecommerce` | — |
| Media | Cloudinary (keys in admin Settings → Storage) | — |

Deploying = pushing to `main` on GitHub. Vercel builds and deploys
automatically; verify the commit's deployment status on the GitHub
commit (Vercel posts a status) or in the Vercel dashboard. If a push
produces no deployment (a missed webhook), an empty commit
(`git commit --allow-empty -m "chore: trigger deploy"`) re-fires it.

---

## 1. MongoDB Atlas

1. Create a free M0 cluster at https://cloud.mongodb.com.
2. **Database Access:** create a user with read/write on the
   `ecommerce` database.
3. **Network Access:** allow `0.0.0.0/0` — Vercel functions run from
   changing IPs, so a fixed allowlist cannot work.
4. Connection string:
   `mongodb+srv://<user>:<password>@<cluster>.mongodb.net/ecommerce?retryWrites=true&w=majority`
5. **Backups:** Atlas free tier keeps automated snapshots per its
   policy; in addition the app has its own backup system
   (admin → Settings → Backup — manual snapshots + a scheduled job,
   see §5). Test a restore before you need one
   ([SECURITY.md](SECURITY.md)).

## 2. Backend API (Vercel)

- Import the platform repo, **Root Directory: `backend`**. No build
  command — `backend/vercel.json` routes every request to the
  serverless entry `backend/api/index.js` (the Express app in
  `backend/app.js`) and declares the two cron jobs
  (`/api/backup/cron` 02:00 UTC, `/api/cron/order-expiry` 03:00 UTC).
- Environment variables (Production):
  - `MONGO_URI` — **required, the only bootstrap secret.** Everything
    else (JWT secret, Cloudinary, gateway keys) lives in the database
    Settings store with env as fallback.
  - `CRON_SECRET` — only when the scheduled backup / order-expiry jobs
    are enabled: generate the secret in admin → Settings → Backup and
    set the same value here.
  - `ADMIN_EMAIL` / `ADMIN_PASSWORD` — seed-only for the very first
    Super Admin (see [DEVELOPER_GUIDE.md](DEVELOPER_GUIDE.md) §1.4).
- The Mongo connection is cached across warm invocations
  (`backend/config/db.js`), so serverless requests reuse it.
- Verify after deploy:
  - `GET /` → `Server live hai!`
  - `GET /api/health` → `{"status":"ok","db":"connected",...}`
  - `GET /api/products` without a token → `401` (correct — default-deny).

## 3. Admin panel (Vercel)

- Import the platform repo again as a second project,
  **Root Directory: `admin`** (framework preset: Next.js).
- Environment variable (set before the first build — `NEXT_PUBLIC_*`
  values are baked in at build time):
  - `NEXT_PUBLIC_API_URL = https://<backend-domain>/api`
- Verify: the project URL shows the **Admin Sign In** popup over the
  dashboard shell.

## 4. Storefront (Vercel)

- Import the storefront repo (framework preset: Next.js, no build
  settings to change).
- Environment variables (Production):
  - `NEXT_PUBLIC_API_URL = https://<backend-domain>` (no `/api` suffix —
    the storefront's `lib/api.ts` adds the paths itself)
  - `NEXT_PUBLIC_SITE_URL = https://<storefront-domain>` (canonical
    URLs, sitemap, social cards)
  - `NEXT_PUBLIC_STORE_NAME` — fallback only; the admin Settings value wins.
- Verify: home page loads with the real catalogue; submit
  `/sitemap.xml` in Google Search Console.

## 5. Cloudinary + Settings-side configuration

Media storage keys are NOT Vercel env vars in production: they live in
the admin **Settings** store (Settings → Storage / service entries),
entered by the Super Admin, masked on read. The same applies to Stripe,
PayPal, SMTP and courier credentials. Changing them needs no redeploy.

Owner setup items that live outside code (status tracked in
[LAUNCH_CHECKLIST.md](LAUNCH_CHECKLIST.md)): store logo + favicon,
real contact details, courier API key, backup cron secret + schedule
enable, Stripe webhook endpoint + secret in the Stripe dashboard.

## 6. Staging vs production

There is no separate staging deployment today. Vercel **Preview**
deployments (per branch/PR) exist automatically, but they share the
production backend unless you point their `NEXT_PUBLIC_API_URL` at a
test backend. Recommended pattern when you need staging: a second
Atlas database + a second backend Vercel project with its own
`MONGO_URI`, and preview env vars on the two frontends pointing at it.
Never point a preview frontend at the production backend for write
testing — it writes real data.

## 7. Rollback

- **Code:** in the Vercel project → Deployments → pick the last good
  deployment → **Promote to Production** (instant, no rebuild). Or
  `git revert` the bad commit on `main` and push (a normal deploy of
  the reverted code).
- **Data:** restore a backup snapshot in admin → Settings → Backup.
  Every restore first takes a **pre-restore safety snapshot** (newest 3
  kept), so a bad restore can itself be undone.
- **Settings mistake:** most Settings are single values — re-enter the
  previous value; appearance has a preview/confirm flow with a
  countdown before anything persists.

## 8. Post-deploy smoke test (5 minutes)

1. `GET /api/health` → `status: ok`, `db: connected`.
2. Storefront home loads; a category page and a product page load with
   images and PKR prices.
3. Add to cart → checkout → place a small COD order → order number
   (`ORD-…`) shown.
4. Track the order as a guest (order number + email) on /track-order.
5. Admin: the order appears in Orders; move it Placed → Processing →
   Shipped → Delivered.
6. Admin dashboard totals moved; the test order can be cancelled or
   left as a test record (delete it from Orders if the store is live
   for real customers — orders soft-delete to Settings → Deleted Items).

See also: [SECURITY.md](SECURITY.md) for secrets handling,
[TESTING.md](TESTING.md) for the automated suites.
