# E-Commerce Platform — Ahsan Mart

A complete e-commerce system: a REST API backend (Express + MongoDB),
a Next.js **admin panel** for running the store, and a separate
customer **storefront** (its own repo). Products, orders, customers,
coupons, reviews, returns, reports, backups and settings — with real
role permissions, mandatory staff 2FA, and a settings-driven services
catalogue (payments, couriers, storage, email).

**Live**

| App | URL |
|---|---|
| Storefront | https://storefront-gilt-xi.vercel.app |
| Admin panel | https://ecommerce-admin-teal.vercel.app |
| Backend API | https://ecommerce-backend-eta-one.vercel.app (`GET /api/health`) |
| API docs (Swagger) | https://ecommerce-backend-eta-one.vercel.app/api/docs/ui |

> The storefront lives in its own repository:
> [malikahsandevi/storefront](https://github.com/malikahsandevi/storefront)

## Architecture

```mermaid
flowchart LR
    A[Admin panel<br/>Next.js] -->|REST + staff JWT| B[Backend API<br/>Express + Mongoose]
    S[Storefront<br/>Next.js] -->|REST + customer JWT / public| B
    B --> D[(MongoDB Atlas)]
    B --> C[Cloudinary<br/>media]
    B --> P[Stripe / PayPal<br/>flag-gated]
    B --> K[Courier APIs<br/>TCS / Leopards / PostEx / Trax]
    B --> M[SMTP mailer]
```

How the pieces talk, data models and the order/auth/upload flows:
[docs/SYSTEM_MAP.md](docs/SYSTEM_MAP.md).

## Features

- **Catalogue** — products (variants, galleries up to 7 images, import
  from CSV/Excel), main → sub categories, brands; products live in
  subcategories
- **Orders** — server-side totals, atomic stock, coupon engine
  (percentage / fixed / free-shipping, limits, welcome coupons),
  courier auto-booking + tracking sync, COD auto-paid on delivery,
  Stripe/PayPal with gateway-verified settlement and real refunds,
  invoices + packing slips
- **Customers** — accounts, server-side cart/wishlist, returns (RMA)
  with restock, anonymisation (PII scrub) for privacy requests
- **Admin** — EzMart-style dashboard with per-module analytics,
  reports (Excel export), activity log, global search, bulk actions,
  7 theme palettes × dark/light, 9 UI languages, soft-delete with
  Deleted Items restore
- **Security** — JWT + mandatory TOTP 2FA for staff, role-permission
  matrix, Settings lock + per-save password, login throttling,
  default-deny routes (audited in Phase C: 0 Critical / 0 High)
- **Storefront API** — public catalogue, guest checkout, guest +
  signed-in order tracking, offers, quote-before-order pricing

## Tech stack

- **Backend:** Node.js, Express 5, MongoDB + Mongoose, JWT, Cloudinary, Stripe, ExcelJS
- **Admin:** Next.js 16, React 19, TypeScript, Tailwind CSS 4, Recharts
- **Storefront:** Next.js (separate repo)

## Quick start

Full walkthrough: [docs/DEVELOPER_GUIDE.md](docs/DEVELOPER_GUIDE.md)
(verified to bring all three apps up in under 30 minutes).

```bash
# 1) MongoDB running locally (or use an Atlas URI)
mongod --dbpath ~/mongo-data --bind_ip 127.0.0.1 --port 27017

# 2) Backend — http://localhost:5000
cd backend
cp .env.example .env        # set MONGO_URI, JWT_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD
npm install
npm run dev
node scripts/seed-demo.js   # optional demo catalogue (safe to re-run)

# 3) Admin — http://localhost:3001
cd ../admin
cp .env.example .env.local
npm install
npm run dev -- -p 3001
```

The first login with `ADMIN_EMAIL` / `ADMIN_PASSWORD` creates the
Super Admin account and starts the mandatory 2FA enrolment.

## Environment variables

Backend (`backend/.env.example` — names only; on Vercel only
`MONGO_URI` is required, everything else lives in the DB Settings
store with env as fallback):

| Variable | Required? | Used for |
|---|---|---|
| `MONGO_URI` | **Yes** | MongoDB connection |
| `PORT` | No (5000) | Local server port |
| `JWT_SECRET` | Fallback | JWT signing (Settings store wins) |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | First run | Seeds the first Super Admin |
| `CLOUDINARY_CLOUD_NAME` / `CLOUDINARY_API_KEY` / `CLOUDINARY_API_SECRET` | Fallback | Media storage (Settings store wins) |
| `CRON_SECRET` | Jobs only | Backup / order-expiry cron auth |
| `STOREFRONT_URL` / `ADMIN_URL` | No | Links in emails, payment returns |
| `AUTH_THROTTLE_LOCK_MINUTES` | No | Login lock duration |

Admin (`admin/.env.example`): `NEXT_PUBLIC_API_URL` — the backend URL
**with** the `/api` suffix.

## Scripts

| Where | Command | Does |
|---|---|---|
| backend | `npm run dev` | Watch-mode server on :5000 |
| backend | `npm start` | Plain server (also the Vercel entry via `api/index.js`) |
| backend | `npm test` | Jest + Supertest suites (self-contained Mongo replica set) |
| backend | `node scripts/seed-demo.js` | Idempotent demo catalogue |
| backend | `node scripts/generate-openapi.js` | Regenerates `docs/openapi.json` from `docs/API_ROUTES.md` |
| admin | `npm run dev` / `npm run build` / `npm run start` | Next.js admin |
| admin | `npm run lint` | ESLint |

## Folder structure

```
ecommerce-platform/
├── backend/    Express API — routes/, controllers/, models/, utils/, config/, tests/
├── admin/      Next.js admin — app/, components/, config/, services/
└── docs/       SYSTEM_MAP, DEVELOPER_GUIDE, DEPLOYMENT, ADMIN_USER_GUIDE,
                API, API_ROUTES, TESTING, SECURITY, LAUNCH_CHECKLIST, AUDIT_REPORT
```

## Documentation

- [System map](docs/SYSTEM_MAP.md) · [Developer guide](docs/DEVELOPER_GUIDE.md) · [Deployment](docs/DEPLOYMENT.md)
- [Admin user guide (owner)](docs/ADMIN_USER_GUIDE.md) · [API](docs/API.md) · [API routes](docs/API_ROUTES.md)
- [Testing](docs/TESTING.md) · [Security](docs/SECURITY.md) · [Launch checklist](docs/LAUNCH_CHECKLIST.md) · [Audit report](docs/AUDIT_REPORT.md)

## Author

**Ahsan Ali** — MERN Stack Developer
- Portfolio: https://ahsan-ali-protfolio.vercel.app
- GitHub: https://github.com/malikahsandevi
- LinkedIn: https://www.linkedin.com/in/ahsan-ali-468453440

## License

[MIT](LICENSE)
