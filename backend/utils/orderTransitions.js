// utils/orderTransitions.js — the ONE order lifecycle matrix.
//
// Every path that changes an order's fulfilment status (admin edit,
// batch status, courier tracking sync, unpaid-order expiry) checks
// this matrix server-side; an invalid jump is rejected and changes
// nothing. Same-status saves (the edit form's echo) are always
// allowed — they are not transitions.
//
// Shape of the lifecycle, matching how the store actually works:
//   • Forward fulfilment may skip stages (pending → delivered is
//     the manual/COD fast path the panel uses), but never goes
//     backwards: shipped cannot return to pending/processing, and
//     delivered cannot be cancelled or un-delivered — a delivered
//     order exits only through refunded (returns handle the rest).
//   • cancelled/refunded are not dead ends: staff may reopen either
//     to pending (the stock/coupon crossing rules in orderController
//     re-reserve exactly once), or move between the two. Reopening
//     lands on pending only — never straight back to shipped or
//     delivered, so the order re-enters fulfilment honestly.
// Order CREATION is not a transition: a manual/historical order may
// be born in any enum status (storefront orders are always born
// pending); the matrix governs every change after birth.
const ORDER_TRANSITIONS = {
    pending: ['processing', 'shipped', 'delivered', 'cancelled', 'refunded'],
    processing: ['shipped', 'delivered', 'cancelled', 'refunded'],
    shipped: ['delivered', 'cancelled', 'refunded'],
    delivered: ['refunded'],
    cancelled: ['pending', 'refunded'],
    refunded: ['pending', 'cancelled'],
};

const canTransitionOrder = (from, to) =>
    from === to || (ORDER_TRANSITIONS[from] || []).includes(to);

// Payment status follows the same discipline on manual edits:
// money can be marked paid/failed, a paid order can be refunded,
// and a refund can be reversed back to paid (mirroring the
// fulfilment reopen). It cannot jump refunded → pending/failed or
// pending → refunded (nothing was paid to refund).
const PAYMENT_TRANSITIONS = {
    pending: ['paid', 'failed'],
    paid: ['refunded'],
    failed: ['pending', 'paid'],
    refunded: ['paid'],
};

const canTransitionPayment = (from, to) =>
    from === to || (PAYMENT_TRANSITIONS[from] || []).includes(to);

module.exports = {
    ORDER_TRANSITIONS,
    PAYMENT_TRANSITIONS,
    canTransitionOrder,
    canTransitionPayment,
};
