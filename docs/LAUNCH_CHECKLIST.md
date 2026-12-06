# LAUNCH CHECKLIST — Ahsan Mart

Work through this before calling the store "live" for real customers.
Status column reflects the live store on 2026-12-06 (Phase D review).

## Store identity & contact

- [x] Store name set — **Ahsan Mart** (Settings → General)
- [x] Store address saved (Settings → General)
- [ ] **Logo + favicon uploaded** (Settings → General) — still empty
- [ ] **Real contact details filled** — phone, email, WhatsApp, working
      hours, social links (Settings → General). Stand-in values were
      cleared in Phase A; the fields are waiting for the owner's real
      values

## Money

- [x] Currency set to **PKR** (Settings → General)
- [x] Shipping live: **Standard Delivery Rs 250, free above Rs 5,000** (Settings → Shipping)
- [x] COD enabled and tested end-to-end (Phase C)
- [ ] Payment gateway decision — currently **COD only** by the owner's
      choice (Phase A). Stripe/PayPal code is ready: add keys +
      enable the flag in Settings → Payments when a merchant account exists
- [ ] If Stripe is enabled: webhook endpoint in the Stripe dashboard
      subscribed to `payment_intent.succeeded`, signing secret saved
      in Settings → Payments (payments also settle via the built-in
      verify path, but the webhook should be healthy)
- [ ] Courier account connected — add your courier's API key in
      Settings → Shipping (PostEx recommended) so booking/tracking is
      automatic; until then tracking numbers are entered by hand

## Test the whole journey

- [x] Test order placed, paid (Stripe test) and auto-marked Paid (2026-12-02)
- [x] Full COD journey tested (Phase C: browse → cart → coupon →
      checkout → track → admin processing)
- [ ] One fresh test order on the **live** store after the final
      catalogue is loaded, then delete it (Orders → delete; it lands
      in Settings → Deleted Items)

## Catalogue

- [ ] Real products loaded with real photos, PKR prices and stock
      (demo/test data removed or clearly separated)
- [ ] Categories/subcategories final; every product sits in a subcategory
- [ ] At least one coupon decision made (e.g. a Welcome coupon for new
      customers — Coupons → mark **Welcome**)

## Email & notifications

- [ ] Mailer configured (Settings → Email/SMTP) so order confirmations
      and review-request emails actually send
- [ ] Place a test order with your own email and confirm the email arrives
- [ ] Staff 2FA recovery codes generated and saved safely
      (Settings → Security — 10 codes, shown once)

## Safety & operations

- [ ] Backup schedule enabled: generate `CRON_SECRET` in
      Settings → Backup, set it on the Vercel **ecommerce-backend**
      project, turn the schedule on
- [ ] Order-expiry job decision made (Settings → Payments — cancels
      unpaid card orders after N hours; ships **off**)
- [ ] Take one manual backup snapshot now (Settings → Backup)
- [ ] Admin password is strong and **not** shared anywhere in chat/docs

## Legal & discovery

- [x] Policy pages live: /privacy, /terms, /returns, /about
- [ ] Read the four pages once with owner eyes — names, address and
      return window (Settings → General → return window days) correct
- [x] Sitemap generated (`/sitemap.xml`) and robots rules in place
- [ ] Sitemap submitted in **Google Search Console**
- [ ] Analytics decision: none connected today — connect when wanted
      (Settings → Analytics)

## Known open items (not launch blockers)

- [ ] CI workflows go live: refresh the GitHub token scope
      (`gh auth refresh -h github.com -s workflow`, owner action) so
      the Phase C `.github/workflows/*` commits can be pushed
- [ ] Lighthouse Performance ≥ 90 on the storefront home/shop
      (Phase C backlog item PC5-06 — a bundle-optimisation pass)
- [ ] Media "Storage by Type" chart caption says "Assets" under a
      byte total (cosmetic label fix, one line)
