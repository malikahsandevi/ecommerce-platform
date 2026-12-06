# ADMIN USER GUIDE — Running Your Store (Ahsan Mart)

This guide is for the **shop owner**. No technical knowledge needed.
Everything below is done in the admin panel:

**Admin panel:** https://ecommerce-admin-teal.vercel.app
**Your store (what customers see):** https://storefront-gilt-xi.vercel.app

A short summary in Roman Urdu is at the end of this guide.

---

## 1. Logging in

1. Open the admin panel link above. A **Sign In** box appears on top of
   the dashboard.
2. Enter your email and password, press **Sign In**.
3. **Two-factor check:** enter the 6-digit code from your
   authenticator app. (If you lose the app, use one of your 10
   recovery codes — each works once. Keep them somewhere safe.)
4. The first time you ever log in, the panel walks you through setting
   up the authenticator app. This is compulsory for every staff
   account — it protects your store.

**Logging out:** use the profile menu (top corner) → Sign Out.

> **Settings password rule:** the Settings area is extra-protected.
> Opening it asks for your password once (it stays unlocked for 15
> minutes), and **every Save inside Settings asks for your password
> again**. This is normal — it stops anyone else from changing your
> store's money settings on your computer.

## 2. Adding a product

1. Go to **Products** → **Add Product**.
2. Fill in:
   - **Name** — what the customer sees. The **Slug** (the link name,
     e.g. `basmati-rice-5-kg`) fills in automatically from the name —
     you can edit it if you want a different link.
   - **Sale Price** — what the customer pays. **Compare-at Price**
     (optional) — a higher old price, shown struck-through with a
     discount badge. **Cost Price** — what the item cost you; customers
     never see it (Sale − Cost = your profit).
   - **Stock** — how many you have. At 0 the store shows
     "Out of stock" and blocks buying.
   - **Category** — pick a **subcategory** (e.g. Grocery → Rice &
     Grains). Products always live in subcategories.
   - **Brand** — pick one, or leave as None.
   - **Description** — a few honest lines about the product.
3. **Images:** press the image area → pick from the Media library or
   upload a new photo. Up to **7 images**; the first one is the main
   photo customers see first.
4. **Variants (optional)** — for sizes/weights: add an option group
   (e.g. **Size**) with values (S, M, L), then set each combination's
   own price and stock.
5. Set status to **Published** (Draft hides it from the store) → **Save**.

Your product is now live on the store. To change price or stock later:
**Products** → click the product → edit → Save. To remove it: delete
(it moves to Settings → Deleted Items and can be restored — nothing is
lost immediately).

## 3. Processing an order (Placed → Delivered)

1. Go to **Orders**. New orders show status **Pending**.
2. Click the order to open its full detail (customer, address, items,
   totals — the same numbers the customer saw).
3. **Confirm it:** change status to **Processing**. Stock was already
   reserved when the order was placed.
4. **Courier + tracking:** in the order's shipment section, pick the
   courier and add the tracking number (if your courier account is
   connected in Settings → Shipping and auto-booking is on, the system
   books it and fills the number itself — never invent a number).
5. **Handed to the courier:** change status to **Shipped**.
6. **Delivered:** change status to **Delivered**. For **Cash on
   Delivery** orders, the payment is marked **Paid** automatically at
   delivery. (You can also mark payment manually from the order.)
7. Need a document? The order detail has **Print Invoice** and
   **Print Packing Slip** (the slip has no prices — safe for the parcel).

**Cancelling:** change status to **Cancelled** — stock goes back
automatically and any coupon the customer used is released. Orders are
never truly deleted by staff actions; deleted test orders sit in
Settings → Deleted Items and can be restored.

## 4. Coupons

1. **Coupons** → **Add Coupon**.
2. Set the **code** (customers type this, e.g. `WELCOME10`), the type
   (**percentage**, **fixed amount**, or **free shipping**) and value.
3. Limits — read carefully:
   - **Blank limit = unlimited.** A limit of **0 means the coupon can
     never be used** — don't enter 0 unless you want it dead.
   - You can also set a minimum order amount, valid dates, and
     "first order only".
4. **Show on storefront** — turn on if customers should see this offer
   on the cart/checkout pages. A **Welcome** coupon is special: it is
   given automatically to new customers when they register and is
   never listed publicly.

## 5. Returns and refunds

1. Go to **Returns**. A customer's request shows as **Requested**.
2. Open it → **Approve** (or Reject with a reason).
3. When the parcel comes back, press **Mark Received** — the items go
   **back into stock** at this moment.
4. **Complete** the return. For card/PayPal orders the refund goes
   through the real payment provider; for COD, note how you refunded
   the customer (the system asks for that note — it never pretends a
   refund happened).

## 6. Reviews

1. Go to **Reviews**. New reviews wait as **Pending** — customers only
   see **Approved** ones.
2. **Approve** or **Reject** each. You can **Reply** to a review; your
   reply shows under it on the product page.
3. A product's star rating is calculated only from approved reviews —
   it updates by itself.

## 7. Reading your reports

1. Go to **Reports** for sales, tax and COD summaries, or **Dashboard**
   for today's picture.
2. Every report and chart has the same date filter: **All Dates ·
   Last 7 Days · Last 30 Days · Last 90 Days · Custom**.
3. **Export** downloads an Excel (.xlsx) file of exactly what is on
   screen.
4. Each module page (Products, Orders, Customers…) also has its own
   small analytics section with charts for that module.

## 8. Changing store settings

Open **Settings** (password unlock first — see §1).

- **General:** store name, email, phone, WhatsApp, address, working
  hours, social links, **currency** (your store runs on **PKR**),
  timezone, logo and favicon. Changes appear on the store within about
  a minute — no technical help needed.
- **Shipping:** your delivery methods and charges (current: **Standard
  Delivery Rs 250, free above Rs 5,000**), delivery options, and
  courier accounts (TCS / Leopards / PostEx / Trax…). A courier only
  books real shipments once **your own courier account key** is saved
  here — without it, the system tells you plainly instead of guessing.
- **Payments:** Cash on Delivery is always available. Stripe/PayPal
  stay **off** until you add your keys and switch them on here.
- **Appearance:** pick from the 7 ready colour themes (dark/light) —
  preview first; nothing changes until you confirm.
- **Users & Roles:** add staff accounts and control what each role can
  see and do. People without permission see a lock note, not a blank.
- **Backup:** take a manual backup before big changes; restores are
  possible from the same screen (a safety copy is taken automatically
  before every restore).
- **Deleted Items:** everything you delete lands here — restore it or
  delete it forever.

## 9. Media library

**Media** holds every image in the store. Upload photos here once and
reuse them on products, categories and brands. Product photos are
public; private files (return photos, invoices, customer uploads) stay
protected automatically. If storage fills up, the library warns you at
80% / 90% / 98%.

## 10. Everyday tips

- The **bell icon** shows notifications (new orders, low stock). Click
  one and it takes you straight to that record.
- The **search box** at the top finds orders, products and customers
  across the whole panel.
- **Activity** (left menu) shows who did what, and when — your safety
  record if anything is ever disputed.
- Low stock: products at or below their low-stock level are flagged on
  the Dashboard so you can reorder in time.

---

## Khulasa (Roman Urdu)

- **Login:** admin panel kholen, email + password dalen, phir
  authenticator app ka 6-digit code. Pehli dafa app setup lazmi hai.
- **Product add karna:** Products → Add Product → naam likhen (link
  wala slug khud ban jata hai, chahen to badal len), qeemat, stock,
  subcategory aur brand chunen, photo Media se lagayen, Published
  karke Save. Product foran store par live ho jata hai.
- **Order process:** Orders → order kholen → Processing karen →
  courier/tracking add karen → Shipped → Delivered. COD ki payment
  delivery par khud Paid ho jati hai. Cancel karne se stock khud
  wapas aa jata hai.
- **Coupon:** Coupons → Add. Limit khaali = unlimited; 0 likhne se
  coupon bilkul band ho jata hai.
- **Returns:** Returns → Approve → parcel wapas aye to Mark Received
  (stock isi waqt wapas hota hai) → Complete.
- **Reviews:** naye reviews pehle Pending hote hain — Approve karne
  par hi store par nazar aate hain. Reply bhi wahi se hota hai.
- **Settings:** password dalna lazmi hai (yeh hifazat ke liye hai).
  General se store ka naam, rabta number, currency (PKR) badalte
  hain; Shipping se delivery charges (Rs 250, Rs 5,000 se upar free);
  Payments me COD hamesha on hai, card payment keys dalne ke baad on
  hota hai.
- **Reports:** Reports ya Dashboard se date filter (7/30/90 din ya
  Custom) laga kar sales dekhen; Export se Excel file milti hai.
- **Delete shuda cheezen** Settings → Deleted Items me hoti hain —
  wahan se wapas bhi la sakte hain.
