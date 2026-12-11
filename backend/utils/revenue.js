// utils/revenue.js — THE revenue definition (see docs/REVENUE.md).
//
// Revenue is PAID/COMPLETED money, net of refunds:
//
//   An order contributes revenue only when
//     • its fulfilment status is neither 'cancelled' nor 'refunded', AND
//     • the money is real: paymentStatus is 'paid' (collected), OR
//       the order is 'delivered' (completed — a delivered COD order
//       is a completed sale even before staff mark it paid).
//   An unpaid pending/processing/shipped order is a booking, not
//   revenue, and contributes 0 everywhere.
//
//   The amount contributed is NET: order total minus refunds already
//   settled against it (utils/refundSettlement.priorRefunded — the
//   larger of completed-return refunds and succeeded gateway
//   refunds, capped at the total). A partial return therefore
//   reduces revenue by exactly the refunded amount on every surface.
//
//   Period attribution is by ORDER date on every surface (dashboard
//   charts, analytics series, report buckets): a refund nets against
//   the period its order belongs to, so the three surfaces agree
//   for any window. Reports additionally show the gross figures and
//   the refund split that reconcile gross → net.
//
// Order COUNTS are a separate, older rule and unchanged: every order
// except cancelled counts as an order (a refunded order happened).
const { priorRefunded, round2 } = require('./refundSettlement');

const isRevenueOrder = (order) =>
    Boolean(order)
    && !['cancelled', 'refunded'].includes(order.status)
    && (order.paymentStatus === 'paid' || order.status === 'delivered');

const grossRevenueOf = (order) =>
    isRevenueOrder(order) ? round2(Number(order.total) || 0) : 0;

const netRevenueOf = (order) =>
    isRevenueOrder(order)
        ? round2(Math.max(0, (Number(order.total) || 0) - priorRefunded(order)))
        : 0;

/** Fraction of an order's line value that is net revenue (0..1) —
 *  allocates a partial refund across category/product sales. */
const netRevenueFactor = (order) => {
    const total = Number(order?.total) || 0;
    if (!isRevenueOrder(order) || total <= 0) return 0;
    return netRevenueOf(order) / total;
};

// ── MongoDB aggregation equivalents (dashboard) ───────────────────
const revenueOrderMatch = {
    status: { $nin: ['cancelled', 'refunded'] },
    $or: [{ paymentStatus: 'paid' }, { status: 'delivered' }],
};

const priorRefundedExpr = {
    $min: [
        { $ifNull: ['$total', 0] },
        {
            $max: [
                { $ifNull: ['$returnsRefundedTotal', 0] },
                {
                    $cond: [
                        { $eq: ['$refundStatus', 'succeeded'] },
                        { $ifNull: ['$refundAmount', 0] },
                        0,
                    ],
                },
            ],
        },
    ],
};

const isRevenueExpr = {
    $and: [
        { $not: [{ $in: ['$status', ['cancelled', 'refunded']] }] },
        {
            $or: [
                { $eq: ['$paymentStatus', 'paid'] },
                { $eq: ['$status', 'delivered'] },
            ],
        },
    ],
};

/** $sum-ready expression: this order's net revenue contribution. */
const netRevenueExpr = {
    $cond: [
        isRevenueExpr,
        { $max: [0, { $subtract: [{ $ifNull: ['$total', 0] }, priorRefundedExpr] }] },
        0,
    ],
};

const netRevenueSum = { $sum: netRevenueExpr };

module.exports = {
    isRevenueOrder,
    grossRevenueOf,
    netRevenueOf,
    netRevenueFactor,
    revenueOrderMatch,
    netRevenueExpr,
    netRevenueSum,
    priorRefundedExpr,
};
