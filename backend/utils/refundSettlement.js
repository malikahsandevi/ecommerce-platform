// utils/refundSettlement.js — the ONE refund-cap rule.
//
// An order can be refunded through several doors (a completed
// return, the admin gateway-refund buttons, a refund made in the
// gateway dashboard and reconciled by webhook). Two counters record
// what already went back:
//   • returnsRefundedTotal — completed-return refunds (manual,
//     internal and gateway alike);
//   • refundAmount — the cumulative gateway refund, only once the
//     gateway says it succeeded.
// The same money can appear in BOTH (a full return refunded through
// Stripe increments the first and sets the second), so the amount
// already refunded is the LARGER of the two, never their sum — and
// never more than the order total. Every settlement caps its amount
// at `remainingRefundable(order)` so cumulative refunds can never
// exceed what was paid (the order total is the captured amount).
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const priorRefunded = (order) => {
    const total = Math.max(0, Number(order?.total) || 0);
    const fromReturns = Math.max(0, Number(order?.returnsRefundedTotal) || 0);
    const fromGateway = order?.refundStatus === 'succeeded'
        ? Math.max(0, Number(order?.refundAmount) || 0)
        : 0;
    return round2(Math.min(total, Math.max(fromReturns, fromGateway)));
};

const remainingRefundable = (order) => {
    const total = Math.max(0, Number(order?.total) || 0);
    return round2(Math.max(0, total - priorRefunded(order)));
};

/** Cap a proposed refund at what is still refundable. */
const capRefundAmount = (order, amount) =>
    round2(Math.min(Math.max(0, Number(amount) || 0), remainingRefundable(order)));

module.exports = { round2, priorRefunded, remainingRefundable, capRefundAmount };
