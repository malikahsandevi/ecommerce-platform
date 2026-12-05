# Deployment Guide — Vercel + MongoDB Atlas

Three pieces: database (MongoDB Atlas, free), backend API (Vercel
serverless), admin dashboard (Vercel). Both code parts deploy from this
one repo as two separate Vercel projects.

## 1. Database — MongoDB Atlas (free)

1. Create a free M0 cluster at https://cloud.mongodb.com
2. Database Access: create a user (this project uses `ahsan`) with
   read/write access.
3. Network Access: allow `0.0.0.0/0` (Vercel functions run from changing
   IPs, so the API can only connect with open network access).
4. Your connection string looks like:
   `mongodb+srv://ahsan:<password>@<cluster>.mongodb.net/ecommerce?retryWrites=true&w=majority`

## 2. Backend API — Vercel

- Import this repo as a new Vercel project, **Root Directory: `backend`**
- No build command needed — `backend/vercel.json` routes every request to
  the serverless entry `backend/api/index.js` (the Express app in
  `backend/app.js`). `backend/server.js` remains for local use.
- The MongoDB connection is cached across warm invocations
  (`backend/config/db.js` — a module-level cached promise), so serverless
  requests reuse one connection instead of reconnecting per request.
- Environment variables:
  - `MONGO_URI` — the Atlas string from step 1. **This is the only
    variable the backend needs on Vercel**: it is the bootstrap
    credential the API must have before it can read anything else.
  - Every other credential (Cloudinary, JWT signing secret, payment
    gateways, …) lives in the database **Settings store** and is managed
    from the admin panel (Settings → Integrations / service entries).
    Environment values (`CLOUDINARY_*`, `JWT_SECRET`, …) are only a
    fallback for fields the Settings store doesn't hold.
  - `ADMIN_EMAIL` / `ADMIN_PASSWORD` — **seed-only**: on the first admin
    login attempt they create the first Super Admin account; after that
    the password lives hashed in the database and these variables are no
    longer read for logins.
- Verify: opening the project URL shows `Server live hai!`. Staff API
  routes such as `/api/products` answer `401` without a login token —
  that is the expected, correct behaviour.

## 3. Admin dashboard — Vercel

- Import this repo again as a second project, **Root Directory: `admin`**
- Environment variable (needed before the first build):
  - `NEXT_PUBLIC_API_URL = https://<backend-project-domain>/api`
- Verify: the project URL shows the **Admin Sign In** screen. The first
  login with the `ADMIN_EMAIL` / `ADMIN_PASSWORD` from step 2 seeds the
  Super Admin account; later logins check the hashed password in the
  database.

## Local development

See the main [README](README.md#getting-started). Locally the backend runs
the classic way (`node server.js`) — the serverless entry is only used by
Vercel.
