// Online payment automation — gateway webhooks (Part 2; the COD
// half, auto-paid on delivery, lives in the order controller).
//
// A verified Stripe success event marks its order Paid by itself:
// the shop owner pastes this endpoint's URL into their Stripe
// dashboard (Settings → Payments shows it on the Stripe entry) and
// from then on Stripe calls POST /api/payments/webhook/stripe for
// every payment. The signature check (utils/stripeWebhook) is the
// ONLY credential this route answers to — there is no staff session
// on a gateway callback — so an unsigned or wrongly-signed call is
// refused (400) and changes nothing, ever.
//
// Behaviour contract (a system sold to a real customer):
//   - No active Stripe entry / no webhook secret stored → 503 with
//     a plain sentence; nothing changes (the courier-sync pattern).
//   - Verified non-success events → 200, no action.
//   - Verified success for an unknown order → 200 acknowledged,
//     server-side log only (gateways retry on non-200, and the
//     event may belong to another system sharing the account).
//   - Already-paid order → 200, no further change, no second log
//     line: Stripe retries and replays must never double-apply.
//   - Trashed, cancelled or refunded order → never flipped to paid;
//     logged server-side for a human to look at; 200.
//   - Marking paid touches ONLY the payment fields — no stock, no
//     coupon accounting (those follow the order's lifecycle, which
//     a payment does not change).
const mongoose = require('mongoose');
const Order = require('../models/Order');
const { logActivity } = require('../utils/activity');
const { sendError } = require('../utils/apiError');
const { verifyStripeSignature, resolveStripeWebhookSecret } = require('../utils/stripeWebhook');

const SUCCESS_EVENT_TYPES = new Set([
    'payment_intent.succeeded',
    'checkout.session.completed',
    'checkout.session.async_payment_succeeded',
]);

// Refund events (Phase 6): a refund made directly in the Stripe
// dashboard — or the settlement of one started from the admin —
// reconciles the order's refund record. charge.refunded carries
// the charge (with its refunds list); refund.* events carry the
// refund object itself. Both resolve their order through the same
// matcher (the refund/charge's payment_intent).
const REFUND_EVENT_TYPES = new Set(['charge.refunded', 'refund.created', 'refund.updated']);

const { fromMinorUnits } = require('../utils/stripePay');

/**
 * Applies one Stripe refund object to its order, idempotently.
 * Truth rules mirror the success path: trashed or cancelled orders
 * are never touched (logged for a human); an already-recorded
 * succeeded refund for the same refund id changes nothing; the
 * order's paymentStatus becomes 'refunded' ONLY when Stripe's
 * refund status is 'succeeded' AND the refund covers the order
 * total (a partial dashboard refund is recorded but the order
 * stays Paid — the admin's own refund action is full-only).
 * The fulfilment status is never changed by money movement.
 */
const reconcileRefund = async (event, refund, object) => {
    const { order } = await findOrderForEvent(object);
    if (!order) {
        console.log(
            `Stripe webhook: ${event.type} (${event.id || 'no event id'}) matched no order — acknowledged without changes.`,
        );
        return;
    }
    if (order.deletedAt || order.status === 'cancelled') {
        console.log(
            `Stripe webhook: ${event.type} (${event.id || 'no event id'}) names order ${order.orderNumber}, which is ${order.deletedAt ? 'in Deleted Items' : order.status} — refund NOT recorded; a human needs to look at this.`,
        );
        return;
    }
    if (!refund?.id) return;

    const status =
        refund.status === 'succeeded'
            ? 'succeeded'
            : refund.status === 'failed' || refund.status === 'canceled'
              ? 'failed'
              : 'pending';
    const amount = refund.amount !== undefined
        ? fromMinorUnits(refund.amount, refund.currency)
        : null;
    const when = refund.created ? new Date(refund.created * 1000) : new Date();

    // ONE atomic conditional update — never read-modify-save, so
    // concurrent deliveries of the same event cannot both
    // accumulate. Guards encoded in the filter:
    //   • the same refund id already succeeded → replay, no match;
    //   • a succeeded record never regresses to pending/failed;
    //   • trashed/cancelled orders are never touched.
    // Accumulation (pipeline): a NEW succeeded refund adds to the
    // prior succeeded total, capped at the order total; the same
    // refund settling pending → succeeded replaces its own amount;
    // a pending/failed leg never erases a prior partial success.
    const isSameRefund = { $eq: ['$refundId', refund.id] };
    const priorSucceeded = {
        $cond: [{ $eq: ['$refundStatus', 'succeeded'] }, { $ifNull: ['$refundAmount', 0] }, 0],
    };
    const cumulative = amount === null
        ? { $ifNull: ['$refundAmount', 0] }
        : status === 'succeeded'
          ? {
                $min: [
                    '$total',
                    {
                        $add: [
                            { $cond: [isSameRefund, 0, priorSucceeded] },
                            amount,
                        ],
                    },
                ],
            }
          : priorSucceeded;
    const updated = await Order.findOneAndUpdate(
        {
            _id: order._id,
            deletedAt: null,
            status: { $ne: 'cancelled' },
            $nor: [
                { refundId: refund.id, refundStatus: 'succeeded' },
                ...(status !== 'succeeded' ? [{ refundStatus: 'succeeded' }] : []),
            ],
        },
        [{
            $set: {
                refundId: refund.id,
                refundAmount: cumulative,
                refundCurrency: String(refund.currency || order.refundCurrency || order.currency || '').toUpperCase(),
                refundStatus: status,
                refundSource: { $cond: [{ $in: [{ $ifNull: ['$refundSource', ''] }, ['']] }, 'stripe-dashboard', '$refundSource'] },
                refundRequestedAt: { $ifNull: ['$refundRequestedAt', when] },
                ...(status === 'succeeded'
                    ? {
                        refundedAt: when,
                        paymentStatus: {
                            $cond: [
                                { $gte: [cumulative, { $subtract: ['$total', 0.005] }] },
                                'refunded',
                                '$paymentStatus',
                            ],
                        },
                    }
                    : {}),
            },
        }],
        { new: true, updatePipeline: true },
    );
    if (!updated) return; // replay / regression guard — already recorded

    await logActivity(
        'STATUS_CHANGE',
        `Order ${updated.orderNumber}: Stripe refund ${status} — reconciled from Stripe (${refund.id})`,
        { orderId: updated._id, customerId: updated.user || undefined },
    );
};

/**
 * A Checkout Session event only proves the money arrived when the
 * session itself says so: for card payments `checkout.session.completed`
 * lands with payment_status 'paid', but with a delayed method (bank
 * debit and friends) the same event fires while the payment is still
 * processing ('unpaid') — the money settles later and Stripe then
 * sends `checkout.session.async_payment_succeeded`. Flipping on the
 * bare event type would mark an unpaid order Paid, so session events
 * are gated on the session's own payment_status; PaymentIntent
 * events need no such gate ('succeeded' IS the settlement).
 */
const sessionProvesPayment = (object) =>
    object.object !== 'checkout.session' || object.payment_status === 'paid';

/**
 * Finds the order a success event belongs to. First by the gateway
 * payment id already stored on the order (the PaymentIntent id; the
 * event object's own id is tried too — a Checkout Session id an
 * order recorded instead matches the same way), then by the order
 * id / order number carried in the event metadata (a Checkout
 * Session's client_reference_id is tried as both).
 */
const findOrderForEvent = async (object) => {
    const paymentIntentId =
        typeof object.payment_intent === 'string' && object.payment_intent
            ? object.payment_intent
            : object.object === 'payment_intent'
              ? object.id
              : null;
    const paymentIdCandidates = [paymentIntentId, object.id].filter(
        (value, index, list) => typeof value === 'string' && value && list.indexOf(value) === index,
    );
    for (const candidate of paymentIdCandidates) {
        // eslint-disable-next-line no-await-in-loop
        const byPaymentId = await Order.findOne({ paymentId: candidate });
        if (byPaymentId) return { order: byPaymentId, paymentIntentId };
    }

    const metadata = object.metadata && typeof object.metadata === 'object' ? object.metadata : {};
    const orderId = metadata.orderId || metadata.order_id || null;
    if (orderId && mongoose.isValidObjectId(String(orderId))) {
        const byId = await Order.findById(String(orderId));
        if (byId) return { order: byId, paymentIntentId };
    }
    const orderNumber =
        metadata.orderNumber || metadata.order_number || object.client_reference_id || null;
    if (orderNumber) {
        const byNumber = await Order.findOne({ orderNumber: String(orderNumber) });
        if (byNumber) return { order: byNumber, paymentIntentId };
    }
    if (object.client_reference_id && mongoose.isValidObjectId(String(object.client_reference_id))) {
        const byReference = await Order.findById(String(object.client_reference_id));
        if (byReference) return { order: byReference, paymentIntentId };
    }
    return { order: null, paymentIntentId };
};

// @desc    Stripe webhook — a verified payment success marks its order Paid
// @route   POST /api/payments/webhook/stripe
// @access  Public (the Stripe signature is the credential)
const stripeWebhook = async (req, res) => {
    try {
        const signature = req.headers['stripe-signature'];
        if (!signature) {
            return res.status(400).json({ message: 'Missing Stripe signature.' });
        }

        const webhookSecret = await resolveStripeWebhookSecret();
        if (!webhookSecret) {
            return res.status(503).json({
                message:
                    'Stripe is not configured — add the Stripe entry with its webhook secret in Settings → Payments to receive payment confirmations.',
            });
        }

        const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (!verifyStripeSignature(rawBody, signature, webhookSecret)) {
            return res.status(400).json({ message: 'Invalid Stripe signature.' });
        }

        let event;
        try {
            event = JSON.parse(rawBody.toString('utf8'));
        } catch {
            return res.status(400).json({ message: 'Invalid Stripe event payload.' });
        }

        const object = event.data?.object;
        if (!object || typeof object !== 'object') {
            return res.status(200).json({ received: true });
        }

        if (REFUND_EVENT_TYPES.has(event?.type)) {
            // charge.refunded: the refunds ride on the charge;
            // refund.*: the object IS the refund.
            const refund =
                event.type === 'charge.refunded'
                    ? (Array.isArray(object.refunds?.data) ? object.refunds.data[0] : null)
                    : object;
            if (refund) await reconcileRefund(event, refund, object);
            return res.status(200).json({ received: true });
        }

        if (!SUCCESS_EVENT_TYPES.has(event?.type)) {
            return res.status(200).json({ received: true });
        }

        if (!sessionProvesPayment(object)) {
            console.log(
                `Stripe webhook: ${event.type} (${event.id || 'no event id'}) — session not yet paid (payment_status: ${object.payment_status || 'unknown'}); acknowledged without changes.`,
            );
            return res.status(200).json({ received: true });
        }

        const { order, paymentIntentId } = await findOrderForEvent(object);
        if (!order) {
            console.log(
                `Stripe webhook: ${event.type} (${event.id || 'no event id'}) matched no order — acknowledged without changes.`,
            );
            return res.status(200).json({ received: true });
        }

        if (order.deletedAt || order.status === 'cancelled' || order.status === 'refunded') {
            console.log(
                `Stripe webhook: ${event.type} (${event.id || 'no event id'}) names order ${order.orderNumber}, which is ${order.deletedAt ? 'in Deleted Items' : order.status} — NOT marked paid; a human needs to look at this payment.`,
            );
            return res.status(200).json({ received: true });
        }

        // Idempotent: a retry or replay of an event whose order is
        // already paid is acknowledged with no change and no log.
        if (order.paymentStatus === 'paid') {
            return res.status(200).json({ received: true });
        }

        // Amount + currency must match the order total: a cheaper
        // payment from another flow on the same Stripe account
        // must never settle this order.
        const paidMinor = object.amount_total ?? object.amount_received ?? object.amount;
        if (paidMinor != null && Math.abs(paidMinor - Math.round((order.total || 0) * 100)) > 1) {
            console.log(`Stripe webhook: amount mismatch for order ${order.orderNumber} — NOT marked paid.`);
            return res.status(200).json({ received: true });
        }
        if (object.currency && order.currency && object.currency.toUpperCase() !== order.currency.toUpperCase()) {
            console.log(`Stripe webhook: currency mismatch for order ${order.orderNumber} — NOT marked paid.`);
            return res.status(200).json({ received: true });
        }
        // Atomic claim: only a still-unpaid, live, non-cancelled,
        // non-refunded order flips to paid — a racing cancel/refund
        // or a replayed event simply finds nothing to claim.
        const claimedPaid = await Order.findOneAndUpdate(
            {
                _id: order._id,
                deletedAt: null,
                status: { $nin: ['cancelled', 'refunded'] },
                paymentStatus: { $ne: 'paid' },
            },
            {
                $set: {
                    paymentStatus: 'paid',
                    paymentDate: event.created ? new Date(event.created * 1000) : new Date(),
                    ...(!order.paymentId && paymentIntentId ? { paymentId: paymentIntentId } : {}),
                },
            },
            { new: true },
        );
        if (!claimedPaid) return res.status(200).json({ received: true });

        await logActivity(
            'STATUS_CHANGE',
            `Order ${order.orderNumber}: Payment marked Paid automatically — Stripe payment confirmed`,
            { orderId: order._id, customerId: order.user || undefined },
        );

        return res.status(200).json({ received: true });
    } catch (error) {
        return sendError(res, error, 500);
    }
};


// @desc    PayPal webhook — a verified capture marks its order Paid
// @route   POST /api/payments/webhook/paypal
// @access  Public (PayPal's signature verification is the credential)
// The owner registers this URL in the PayPal dashboard and saves the
// Webhook ID on the PayPal entry; without it the endpoint answers
// 503 and changes nothing. Amount must match the order total.
const paypalWebhook = async (req, res) => {
    try {
        const { resolvePaypalCheckout, verifyPaypalWebhook } = require('../utils/paypalPay');
        const config = await resolvePaypalCheckout();
        if (!config || !config.webhookId) {
            return res.status(503).json({
                message:
                    'PayPal webhook is not configured — save the Webhook ID on the PayPal entry in Settings → Payments.',
            });
        }
        // app.js keeps webhook bodies raw (Stripe needs the bytes);
        // PayPal verification takes the parsed event object.
        let event = req.body;
        if (Buffer.isBuffer(event)) {
            try {
                event = JSON.parse(event.toString('utf8'));
            } catch {
                return res.status(400).json({ message: 'Invalid PayPal event payload.' });
            }
        }
        if (!event || typeof event !== 'object') {
            return res.status(400).json({ message: 'Invalid PayPal event payload.' });
        }
        const verified = await verifyPaypalWebhook(config, req.headers, event).catch(() => false);
        if (!verified) {
            return res.status(400).json({ message: 'Invalid PayPal signature.' });
        }
        const resource = event.resource || {};
        if (event.event_type === 'PAYMENT.CAPTURE.COMPLETED') {
            const orderId = String(resource.custom_id || '');
            if (!mongoose.isValidObjectId(orderId)) {
                return res.status(200).json({ received: true });
            }
            const order = await Order.findById(orderId);
            if (!order || order.deletedAt || order.status === 'cancelled' || order.status === 'refunded') {
                return res.status(200).json({ received: true });
            }
            if (order.paymentStatus === 'paid') {
                return res.status(200).json({ received: true });
            }
            const paidAmount = Number(resource.amount?.value);
            if (!Number.isFinite(paidAmount) || Math.abs(paidAmount - Number(order.total)) > 0.01) {
                console.log(
                    `PayPal webhook: capture for order ${order.orderNumber} amount ${paidAmount} does not match total ${order.total} — NOT marked paid.`,
                );
                return res.status(200).json({ received: true });
            }
            const claimedPaid = await Order.findOneAndUpdate(
                {
                    _id: order._id,
                    deletedAt: null,
                    status: { $nin: ['cancelled', 'refunded'] },
                    paymentStatus: { $ne: 'paid' },
                },
                {
                    $set: {
                        paymentStatus: 'paid',
                        paymentDate: new Date(),
                        ...(!order.paymentId && resource.id ? { paymentId: String(resource.id) } : {}),
                    },
                },
                { new: true },
            );
            if (!claimedPaid) return res.status(200).json({ received: true });
            await logActivity(
                'STATUS_CHANGE',
                `Order ${order.orderNumber}: Payment marked Paid automatically — PayPal payment confirmed`,
                { orderId: order._id, customerId: order.user || undefined },
            );
        }
        return res.status(200).json({ received: true });
    } catch (error) {
        return sendError(res, error, 500);
    }
};

module.exports = {
    paypalWebhook, stripeWebhook };
