// models/Return.js — Returns / RMA (Phase 11).
//
// One return request against one delivered order. The lifecycle is
//   requested → approved → received → completed
// with `rejected` (staff, from requested/approved) and `cancelled`
// (customer, only while still requested) as exits.
//
// Money/stock truth rules:
//  - Stock moves ONLY on the received transition, exactly once —
//    `restockedAt` is claimed atomically with that transition, so a
//    re-click or retry can never restock twice.
//  - `refundAmount` is the value of the returned lines
//    (price × qty at order-time prices; shipping/tax are not
//    refunded through returns). It is RECORDED at completion; the
//    order's paymentStatus flips to 'refunded' only when the
//    cumulative completed-return refunds reach the order total —
//    a partial return never masquerades as a full refund.
//  - `refundMethod` says how the money actually moved:
//    'internal' (COD/internal bookkeeping), 'stripe' (a real Stripe
//    refund through the Phase 6 path — full-quantity returns only),
//    'stripe-manual' (staff refunded in Stripe by hand and recorded
//    the note here), or 'none' (the order was never paid).
const mongoose = require('mongoose');
const { addCodeSupport } = require('../utils/code');

const RETURN_REASONS = [
    'Damaged or defective',
    'Wrong item received',
    'Not as described',
    'Size or fit not right',
    'Arrived late',
    'Changed my mind',
    'Other',
];

const returnSchema = new mongoose.Schema(
    {
        order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', required: true },
        orderNumber: { type: String, required: true },
        user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
        items: [
            {
                lineIndex: { type: Number, required: true },
                product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
                name: { type: String, required: true },
                sku: { type: String },
                variant: { type: String },
                price: { type: Number, required: true },
                quantity: { type: Number, required: true, min: 1 },
            },
        ],
        reason: { type: String, enum: RETURN_REASONS, required: true },
        note: { type: String, default: '' },
        status: {
            type: String,
            enum: ['requested', 'approved', 'received', 'completed', 'rejected', 'cancelled'],
            default: 'requested',
        },
        adminNote: { type: String, default: '' },
        refundAmount: { type: Number, required: true, default: 0 },
        refundMethod: {
            type: String,
            enum: ['', 'internal', 'stripe', 'stripe-manual', 'paypal', 'paypal-manual', 'none'],
            default: '',
        },
        refundNote: { type: String, default: '' },
        restockedAt: { type: Date },
        completedAt: { type: Date },
        // Refund settlement idempotency: completing a return first
        // CLAIMS it atomically (status still 'received', claim stamp
        // + deterministic settlement key land together), so a
        // double-click, a retry or a racing second completion can
        // never settle the same return twice. The claim is released
        // if the gateway refuses; a claim left behind by a crash
        // goes stale and a later completion re-claims it, replaying
        // the gateway call under the same settlement key.
        refundSettlementKey: { type: String },
        refundClaimedAt: { type: Date },
        refundSettledAt: { type: Date },
        history: [
            {
                status: { type: String, required: true },
                at: { type: Date, default: Date.now },
                by: { type: String, default: '' },
                note: { type: String, default: '' },
            },
        ],
    },
    { timestamps: true }
);

returnSchema.index({ order: 1 });
returnSchema.index({ user: 1 });
returnSchema.index({ status: 1 });
returnSchema.index({ createdAt: -1 });
// One settlement record per key, ever (partial: unclaimed returns
// carry no key and must not collide on a shared null).
returnSchema.index(
    { refundSettlementKey: 1 },
    { unique: true, partialFilterExpression: { refundSettlementKey: { $type: 'string' } } }
);

addCodeSupport(returnSchema);

module.exports = mongoose.model('Return', returnSchema);
module.exports.RETURN_REASONS = RETURN_REASONS;
