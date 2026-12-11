# Staging — test before live

Every push to `main` deploys straight to production. For anything
risky, use a branch: Vercel builds a **preview deployment** for
every branch push, with its own URL, and production is untouched
until the branch merges.

## Workflow

1. Create a branch and push it:
   `git checkout -b staging/<change>` → commit → `git push origin staging/<change>`
2. Open the preview URL Vercel reports on the commit (GitHub →
   commit → Vercel check → Details). Admin, backend and storefront
   each get their own preview.
3. Test on the preview. **Caution:** previews share the production
   database and settings unless separate env vars are configured —
   a preview is safe for UI/layout checks, NOT for destructive
   data experiments. For data work use a local stack
   (`docs/DEVELOPER_GUIDE.md`) or a separate Atlas database wired
   through the preview environment's `MONGO_URI` in Vercel
   (Project → Settings → Environment Variables → Preview).
4. Happy with it → merge the branch into `main`; production
   deploys from the merge. Not happy → delete the branch; nothing
   reached production.

## Full staging (separate database)

To make previews fully isolated, once:

- Create a second Atlas database (e.g. `ecommerce-staging`) with
  its own user.
- In each Vercel project, add Preview-only env vars:
  backend `MONGO_URI` (staging DB), admin/storefront API URL
  pointing at the backend preview domain.
- Seed it with `backend/scripts/seed-demo.js`.

Until that is set up, treat previews as UI staging only.
