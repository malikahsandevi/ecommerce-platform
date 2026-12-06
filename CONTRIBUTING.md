# Contributing

This is a single-owner production system (it runs a real store), so the
rules are about not breaking the live shop.

## Workflow

1. Branch from `main` (`phase-x-…`, `fix/…`, `feat/…`). `main` is the
   deploy branch for both repos — Vercel ships whatever lands there.
2. Keep commits scoped to one concern. Stage files **by explicit
   path** — never `git add -A` (the tree can carry unrelated scratch
   folders that must not be committed).
3. Commit messages: short imperative summary with a type prefix
   (`feat:`, `fix:`, `docs:`, `test:`, `chore:`); the body explains
   *why* when it isn't obvious.
4. Before merging, all of these must be green:
   - `cd backend && npm test`
   - `cd admin && npm run build` (type-check included)
   - storefront repo: `npm run build`, and `npm run test:e2e` when a
     customer flow changed
5. Merge to `main`, then verify the Vercel deployment status on the
   commit and run the smoke test in `docs/DEPLOYMENT.md` §8.

## Code rules

- Follow `docs/DEVELOPER_GUIDE.md` §2 (conventions): English UI text,
  house components only in the admin, server-side money truth,
  default-deny staff routes, soft delete, mirrored files kept in sync
  (palettes, services catalogue).
- New API route → update `docs/API_ROUTES.md` and regenerate the
  OpenAPI spec (`node backend/scripts/generate-openapi.js`).
- New admin string → add the i18n key in all 9 languages
  (`admin/services/i18n-dict.ts`).
- Never commit a real `.env`, a key, or a password — `.env.example`
  files carry names + placeholders only.
- Behaviour changes to orders, payments, coupons or stock need a test
  (backend Jest suite or a Playwright spec) in the same change.
