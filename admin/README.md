# Admin Panel — Ahsan Mart

The Next.js admin dashboard for the e-commerce platform (this repo's
`backend/` provides its API). Dashboard, products, orders, customers,
categories, brands, coupons, reviews, returns, media, reports,
activity and settings — with role permissions, bulk actions,
per-module analytics and a settings-locked configuration area.

**Live:** https://ecommerce-admin-teal.vercel.app

## Run locally

```bash
cp .env.example .env.local   # NEXT_PUBLIC_API_URL=http://localhost:5000/api
npm install
npm run dev -- -p 3001       # http://localhost:3001
```

The backend must be running first (see the repo
[README](../README.md#quick-start)). Sign-in is a popup over the
dashboard shell — there is no separate login page. The first login
with the backend's `ADMIN_EMAIL` / `ADMIN_PASSWORD` creates the Super
Admin and starts the mandatory 2FA enrolment.

## Notes

- All data comes from the backend API (`services/api.ts`, axios +
  Bearer JWT). Nothing is hard-coded.
- User-visible strings go through the i18n dictionary
  (`services/i18n-dict.ts`, 9 languages, always LTR).
- Theme palettes in `services/palettes.ts` mirror
  `backend/config/palettes.js` — never change one without the other.
- Owner's how-to for daily work: [docs/ADMIN_USER_GUIDE.md](../docs/ADMIN_USER_GUIDE.md).
