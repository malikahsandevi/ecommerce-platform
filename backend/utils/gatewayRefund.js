// utils/gatewayRefund.js — shared gateway-refund execution for
// Stripe + PayPal: atomic claim, amount-capped settlement, settle.
//
// Double-refund defence, in layers:
//   1. The amount is capped at the order's remaining refundable
//      balance (utils/refundSettlement) — a prior partial refund
//      (return, manual or gateway) shrinks what this call may send,
//      and a fully-refunded order sends nothing at all.
//   2. The order is CLAIMED atomically (refundStatus → 'pending')
//      only from a claimable state, so racing clicks produce one
//      gateway call. A claim abandoned by a crash (pending, no
//      refund id, older than the stale window) may be re-claimed;
//      the gateway call then replays under the same settlement key,
//      so the gateway itself returns the original refund instead of
//      creating a second one.
//   3. The gateway idempotency key is the caller's settlement key
//      (deterministic per return / per order-remainder), stable
//      across retries.
//   4. Settlement accumulates refundAmount and flips paymentStatus
//      to 'refunded' only when cumulative refunds reach the total —
//      a partial gateway refund leaves the order Paid.
//
// Returns { outcome: 'done'|'already'|'busy', order, refund } or
// throws (config missing / gateway refusal) with the claim released.
const Order = require('../models/Order');
const Setting = require('../models/Setting');
const { NOT_DELETED } = require('./softDelete');
const { resolveStripeCheckout, createRefund, fromMinorUnits } = require('./stripePay');
const { resolvePaypalCheckout, refundPaypalCapture } = require('./paypalPay');
const { round2, priorRefunded, remainingRefundable } = require('./refundSettlement');
const { runExclusive } = require('./keyedMutex');

const CLAIM_STALE_MS = 2 * 60 * 1000;

const executeGatewayRefundLocked = async (order, gateway, options = {}) => {
    const remaining = remainingRefundable(order);
    if (remaining <= 0) return { outcome: 'already', order };
    // The caller may ask for less than the remainder (a return's
    // line value); it may never ask for more.
    const amount = round2(Math.min(
        options.amount != null ? Math.max(0, Number(options.amount) || 0) : remaining,
        remaining,
    ));
    if (amount <= 0) return { outcome: 'already', order };
    const settlementKey = options.settlementKey
        || `refund-${String(order._id)}-${Math.round(amount * 100)}`;

    const resolver = gateway === 'paypal' ? resolvePaypalCheckout : resolveStripeCheckout;
    const config = await resolver();
    if (!config) {
        const e = new Error(gateway === 'paypal'
            ? 'PayPal is not configured — add the PayPal entry in Settings → Payments to refund through PayPal.'
            : 'Stripe is not configured — add the Stripe entry with its secret key in Settings → Payments to refund through Stripe.');
        e.statusCode = 503;
        throw e;
    }

    const staleBefore = new Date(Date.now() - CLAIM_STALE_MS);
    const claimed = await Order.findOneAndUpdate(
        {
            _id: order._id,
            ...NOT_DELETED,
            $or: [
                { refundStatus: { $exists: false } },
                { refundStatus: '' },
                { refundStatus: 'failed' },
                // A prior PARTIAL gateway refund succeeded but money
                // remains refundable — claimable for the remainder.
                {
                    refundStatus: 'succeeded',
                    $expr: { $lt: [{ $ifNull: ['$refundAmount', 0] }, '$total'] },
                },
                // Crash-abandoned claim: pending with no refund id
                // recorded and old enough that no live request can
                // still own it. The settlement key makes the replay
                // safe at the gateway.
                {
                    refundStatus: 'pending',
                    $and: [
                        { $or: [{ refundId: { $exists: false } }, { refundId: '' }, { refundId: null }] },
                        { refundRequestedAt: { $lt: staleBefore } },
                    ],
                },
            ],
        },
        [{
            $set: {
                refundPriorAmount: {
                    $cond: [{ $eq: ['$refundStatus', 'succeeded'] }, { $ifNull: ['$refundAmount', 0] }, 0],
                },
                refundStatus: 'pending',
                refundRequestedAt: new Date(),
                refundSource: 'admin',
            },
        }],
        { new: true, updatePipeline: true },
    );
    if (!claimed) {
        const current = await Order.findOne({ _id: order._id, ...NOT_DELETED });
        // A racing settlement may have finished the job meanwhile.
        if (current && remainingRefundable(current) <= 0) return { outcome: 'already', order: current };
        return { outcome: 'busy', order: current };
    }

    const settings = await Setting.findOne().sort({ createdAt: 1 }).select('general').lean();
    const currency = claimed.currency || settings?.general?.currency || 'USD';
    // Only a below-total amount is sent explicitly; a full-remainder
    // refund keeps the gateway's own full-refund shape.
    const explicitAmount = amount < round2(claimed.total) - 0.005 ? amount : undefined;
    let refund;
    try {
        if (gateway === 'paypal') {
            const r = await refundPaypalCapture({ config, order: claimed, currency, amount: explicitAmount, settlementKey });
            refund = {
                id: r.id,
                // Never record more than this settlement was allowed
                // to send, whatever the gateway echoes back.
                amount: round2(Math.min(Number(r.amount) || amount, amount)),
                currency: r.currency,
                status: r.status === 'COMPLETED' ? 'succeeded' : r.status === 'PENDING' ? 'pending' : 'failed',
            };
        } else {
            const r = await createRefund({ config, order: claimed, currency, amount: explicitAmount, settlementKey });
            refund = {
                id: r.id,
                amount: round2(Math.min(fromMinorUnits(r.amount, r.currency), amount)),
                currency: r.currency,
                status: r.status,
            };
        }
    } catch (error) {
        // The refund did not settle — release the claim so a retry
        // (same settlement key) can replay safely. A prior partial
        // success is restored to 'succeeded', not erased.
        const priorGateway = Number(claimed.refundPriorAmount) || 0;
        await Order.updateOne(
            { _id: claimed._id, refundStatus: 'pending' },
            priorGateway > 0
                ? { $set: { refundStatus: 'succeeded' } }
                : { $set: { refundStatus: '', refundSource: '' }, $unset: { refundRequestedAt: 1 } },
        );
        throw error;
    }

    const priorGatewayAmount = Number(claimed.refundPriorAmount) || 0;
    claimed.refundId = refund.id;
    claimed.refundCurrency = String(refund.currency || currency).toUpperCase();
    if (refund.status === 'succeeded') {
        claimed.refundStatus = 'succeeded';
        claimed.refundAmount = round2(Math.min(
            Number(claimed.total) || 0,
            priorGatewayAmount + refund.amount,
        ));
        claimed.refundedAt = new Date();
        if (priorRefunded(claimed) >= round2(claimed.total) - 0.005) {
            claimed.paymentStatus = 'refunded';
        }
    } else if (refund.status === 'failed' || refund.status === 'canceled') {
        claimed.refundStatus = priorGatewayAmount > 0 ? 'succeeded' : 'failed';
        if (priorGatewayAmount > 0) claimed.refundAmount = priorGatewayAmount;
    } else {
        claimed.refundStatus = 'pending';
        // Keep any prior partial visible while this leg settles; the
        // webhook accumulation is guarded by refund id.
        if (priorGatewayAmount > 0) claimed.refundAmount = priorGatewayAmount;
    }
    await claimed.save();
    return { outcome: 'done', order: claimed, refund: { ...refund, amount } };
};

// Serialized per order against every other settlement door (the
// return controller's manual finalize takes the same key), so the
// remaining-refundable cap is always computed against settled state
// within this process; the atomic claim covers other processes.
const executeGatewayRefund = (order, gateway, options = {}) =>
    runExclusive(`refund-order:${String(order._id)}`, async () => {
        // Re-read inside the lock: the caller's copy may predate a
        // settlement that just finished.
        const fresh = await Order.findOne({ _id: order._id, ...NOT_DELETED });
        return executeGatewayRefundLocked(fresh || order, gateway, options);
    });

module.exports = { executeGatewayRefund };
