# Revenue definition

One definition governs every money surface — dashboard, analytics,
reports (and the report export, which renders the same object).
The implementation is `backend/utils/revenue.js`; this note is the
plain-language contract.

## Which orders count

An order contributes revenue only when **both** hold:

1. Its fulfilment status is neither `cancelled` nor `refunded`.
2. The money is real — **paid or completed**:
   - `paymentStatus` is `paid` (money collected, whatever the
     fulfilment stage), **or**
   - the order is `delivered` (a completed sale; a delivered COD
     order counts even before staff mark it paid).

An unpaid `pending` / `processing` / `shipped` order is a booking,
not revenue, and contributes **0** on every surface.

## How much counts

The contribution is **net of settled refunds**:

```
net revenue of an order = max(0, order total − refunds already settled)
```

"Refunds already settled" is the larger of the completed-return
refunds (`returnsRefundedTotal`) and succeeded gateway refunds
(`refundAmount` when `refundStatus` is `succeeded`), capped at the
order total — the same money can appear in both counters, so they
are never added together (`backend/utils/refundSettlement.js`).
A partial return therefore reduces revenue by exactly the refunded
amount everywhere, including category/product sales, where the
refund is allocated across the order's lines by fraction.

Reports show the reconciliation explicitly:
`Net Revenue = Gross Revenue − Refunds`, where gross sums the
revenue orders' totals and refunds sums the settled refunds against
those same orders. A fully refunded order (status `refunded`)
contributes 0 gross and 0 refunds — it is never subtracted twice.

## Which period

Revenue is attributed to the **order's date** (store-timezone day)
on every surface — dashboard charts, analytics series and report
buckets alike. A refund nets against the period its order belongs
to, not the day the refund completed, so dashboard, analytics and
reports agree for any window.

## What did not change

- **Order counts**: every order except `cancelled` counts as an
  order (a refunded order still happened). Only the money rule
  changed.
- **Coupon analytics**: redemptions/discounts count while the order
  carrying the coupon is live (not cancelled/refunded), paid or not —
  that is a redemption count, not revenue.
- **COD reconciliation** in reports: expected/collected/outstanding
  over delivered COD orders, as before.
