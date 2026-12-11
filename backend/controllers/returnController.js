// controllers/returnController.js — Returns / RMA (Phase 11).
//
// Customer side (storefront routes, login-first, own orders only):
//   POST /api/storefront/me/orders/:id/returns   — request a return
//   GET  /api/storefront/me/orders/:id/returns   — this order's returns + eligibility
//   GET  /api/storefront/me/returns              — all my returns
//   POST /api/storefront/me/returns/:id/cancel   — cancel while still requested
//
// Admin side (/api/returns, Returns module permissions):
//   GET /api/returns, GET /api/returns/:id
//   PUT /api/returns/:id/transition { action, note, refundViaStripe, refundNote }
//
// Lifecycle: requested → approved → received → completed, plus
// rejected (staff) and cancelled (customer, from requested only).
// Restock happens on `received`, claimed atomically with the
// transition so it can never run twice. Refund representation on
// completion is documented on models/Return.js.
const mongoose = require('mongoose');
const Return = require('../models/Return');
const { RETURN_REASONS } = require('../models/Return');
const Order = require('../models/Order');
const User = require('../models/User');
const Setting = require('../models/Setting');
const { NOT_DELETED } = require('../utils/softDelete');
const { sendError } = require('../utils/apiError');
const { logActivity, actorExtra } = require('../utils/activity');
const { adjustStock } = require('./orderController');
const { sendReturnStatusEmail } = require('../utils/emailTemplates');
const { isStripePaymentMethod, resolveStripeCheckout, createRefund, fromMinorUnits } = require('../utils/stripePay');
const { isPaypalPaymentMethod } = require('../utils/paypalPay');
const { executeGatewayRefund } = require('../utils/gatewayRefund');
const { wantsPagination, parsePageParams, pageMeta } = require('../utils/listQuery');

const ACTIVE_STATUSES = ['requested', 'approved', 'received', 'completed'];
const round2 = (n) => Math.round(Number(n || 0) * 100) / 100;

const getReturnWindowDays = async () => {
    try {
        const settings = await Setting.findOne().sort({ createdAt: 1 }).select('general').lean();
        const days = Number(settings?.general?.returnWindowDays);
        return Number.isFinite(days) && days > 0 ? days : 14;
    } catch {
        return 14;
    }
};

/** Why this order can(not) take a new return request right now. */
const eligibility = (order, windowDays) => {
    if (!order) return { ok: false, message: 'Order not found.' };
    if (order.status === 'cancelled') return { ok: false, message: 'This order was cancelled, so it cannot be returned.' };
    if (order.status === 'refunded') return { ok: false, message: 'This order has already been refunded, so it cannot be returned.' };
    if (order.status !== 'delivered') return { ok: false, message: 'Only delivered orders can be returned.' };
    if (!order.deliveredAt) return { ok: false, message: 'Only delivered orders can be returned.' };
    const deadline = new Date(new Date(order.deliveredAt).getTime() + windowDays * 24 * 60 * 60 * 1000);
    if (Date.now() > deadline.getTime()) {
        return {
            ok: false,
            message: `The return window for this order closed on ${deadline.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })} (${windowDays} days after delivery).`,
            deadline,
        };
    }
    return { ok: true, deadline };
};

/** Quantities already claimed per order-line index by live returns. */
const claimedByLine = async (orderId) => {
    const returns = await Return.find({ order: orderId, status: { $in: ACTIVE_STATUSES } }).lean();
    const claimed = new Map();
    for (const ret of returns) {
        for (const item of ret.items || []) {
            claimed.set(item.lineIndex, (claimed.get(item.lineIndex) || 0) + Number(item.quantity || 0));
        }
    }
    return claimed;
};

const presentReturn = (ret) => {
    const obj = ret.toObject ? ret.toObject() : { ...ret };
    const user = obj.user && typeof obj.user === 'object' ? obj.user : null;
    obj.customer = user
        ? {
              id: String(user._id),
              name: [user.firstName, user.lastName].filter(Boolean).join(' ') || user.username || user.email || '',
              email: user.email || '',
              avatar: user.avatar && user.avatar !== 'default-avatar.png' ? user.avatar : undefined,
          }
        : null;
    return obj;
};

const emailCustomer = async (ret, order, refundLine) => {
    try {
        const customer = await User.findById(ret.user).select('email firstName lastName').lean();
        if (!customer?.email) return;
        await sendReturnStatusEmail({
            to: customer.email,
            customerName: [customer.firstName, customer.lastName].filter(Boolean).join(' '),
            ret,
            orderNumber: order?.orderNumber || ret.orderNumber,
            refundLine,
        });
    } catch {
        /* email is fail-soft by contract */
    }
};

// ── Customer ────────────────────────────────────────────────────────

const createReturn = async (req, res) => {
    try {
        const order = await Order.findOne({ _id: req.params.id, user: req.user._id, ...NOT_DELETED });
        if (!order) return res.status(404).json({ message: 'Order not found.' });

        const windowDays = await getReturnWindowDays();
        const gate = eligibility(order, windowDays);
        if (!gate.ok) return res.status(400).json({ message: gate.message });

        const reason = String(req.body?.reason || '').trim();
        if (!RETURN_REASONS.includes(reason)) {
            return res.status(400).json({ message: 'Please choose a reason for the return.' });
        }
        const note = String(req.body?.note || '').trim().slice(0, 1000);
        const requested = Array.isArray(req.body?.items) ? req.body.items : [];
        if (!requested.length) return res.status(400).json({ message: 'Choose at least one item to return.' });

        const claimed = await claimedByLine(order._id);
        const items = [];
        const seen = new Set();
        for (const entry of requested) {
            const lineIndex = Number(entry?.lineIndex);
            const quantity = Number(entry?.quantity);
            const line = Number.isInteger(lineIndex) ? order.items[lineIndex] : undefined;
            if (!line || !Number.isInteger(quantity) || quantity < 1) {
                return res.status(400).json({ message: 'One of the selected items is not valid for this order.' });
            }
            if (seen.has(lineIndex)) return res.status(400).json({ message: 'Each item can be selected only once.' });
            seen.add(lineIndex);
            const already = claimed.get(lineIndex) || 0;
            if (quantity + already > line.quantity) {
                return res.status(400).json({
                    message: `You can return at most ${line.quantity - already} of "${line.name}" — ${already} already returned or in another return request.`,
                });
            }
            items.push({
                lineIndex,
                product: line.product,
                name: line.name,
                sku: line.sku,
                variant: line.variant,
                price: line.price,
                quantity,
            });
        }

        const ret = await Return.create({
            order: order._id,
            orderNumber: order.orderNumber,
            user: req.user._id,
            items,
            reason,
            note,
            refundAmount: round2(items.reduce((sum, i) => sum + i.price * i.quantity, 0)),
            history: [{ status: 'requested', at: new Date(), by: 'customer', note: reason }],
        });

        await logActivity(
            'STATUS_CHANGE',
            `Return ${ret.code || ''} requested for order ${order.orderNumber} (${items.reduce((s, i) => s + i.quantity, 0)} item(s))`,
            { orderId: order._id, customerId: req.user._id },
            { module: 'Returns', resource: 'Return', resourceId: String(ret._id) }
        );
        await emailCustomer(ret, order, '');
        return res.status(201).json(presentReturn(ret));
    } catch (error) {
        return sendError(res, error, 400);
    }
};

const getOrderReturns = async (req, res) => {
    try {
        const order = await Order.findOne({ _id: req.params.id, user: req.user._id, ...NOT_DELETED }).lean();
        if (!order) return res.status(404).json({ message: 'Order not found.' });
        const windowDays = await getReturnWindowDays();
        const gate = eligibility(order, windowDays);
        const claimed = await claimedByLine(order._id);
        const returns = await Return.find({ order: order._id, user: req.user._id }).sort({ createdAt: -1 });
        return res.json({
            returns: returns.map(presentReturn),
            returnable: gate.ok,
            returnMessage: gate.ok ? '' : gate.message,
            windowDays,
            deadline: gate.deadline || null,
            reasons: RETURN_REASONS,
            lines: (order.items || []).map((line, lineIndex) => ({
                lineIndex,
                name: line.name,
                variant: line.variant || '',
                price: line.price,
                ordered: line.quantity,
                alreadyReturned: claimed.get(lineIndex) || 0,
                remaining: line.quantity - (claimed.get(lineIndex) || 0),
            })),
        });
    } catch (error) {
        return sendError(res, error, 500);
    }
};

const getMyReturns = async (req, res) => {
    try {
        const returns = await Return.find({ user: req.user._id }).sort({ createdAt: -1 });
        return res.json(returns.map(presentReturn));
    } catch (error) {
        return sendError(res, error, 500);
    }
};

const cancelReturn = async (req, res) => {
    try {
        const ret = await Return.findOneAndUpdate(
            { _id: req.params.id, user: req.user._id, status: 'requested' },
            {
                $set: { status: 'cancelled' },
                $push: { history: { status: 'cancelled', at: new Date(), by: 'customer', note: '' } },
            },
            { new: true }
        );
        if (!ret) {
            const existing = await Return.findOne({ _id: req.params.id, user: req.user._id }).lean();
            if (!existing) return res.status(404).json({ message: 'Return not found.' });
            return res.status(400).json({ message: 'Only a return that is still requested can be cancelled.' });
        }
        await logActivity(
            'STATUS_CHANGE',
            `Return for order ${ret.orderNumber} cancelled by the customer`,
            { orderId: ret.order, customerId: req.user._id },
            { module: 'Returns', resource: 'Return', resourceId: String(ret._id) }
        );
        return res.json(presentReturn(ret));
    } catch (error) {
        return sendError(res, error, 400);
    }
};

// ── Admin ───────────────────────────────────────────────────────────

const getReturns = async (req, res) => {
    try {
        const filter = {};
        if (req.query.status) filter.status = String(req.query.status);
        // Server-side pagination only when `page` is asked for — the
        // default answer keeps its exact legacy shape ({ returns },
        // newest 500) for the panel's client-side list.
        if (wantsPagination(req)) {
            const { page, pageSize } = parsePageParams(req);
            const [total, returns] = await Promise.all([
                Return.countDocuments(filter),
                Return.find(filter)
                    .sort({ createdAt: -1 })
                    .skip((page - 1) * pageSize)
                    .limit(pageSize)
                    .populate('user', 'firstName lastName email avatar username'),
            ]);
            return res.json({ returns: returns.map(presentReturn), ...pageMeta(total, page, pageSize) });
        }
        const returns = await Return.find(filter)
            .sort({ createdAt: -1 })
            .limit(500)
            .populate('user', 'firstName lastName email avatar username');
        return res.json({ returns: returns.map(presentReturn) });
    } catch (error) {
        return sendError(res, error, 500);
    }
};

const getReturnById = async (req, res) => {
    try {
        const ret = await Return.findById(req.params.id).populate('user', 'firstName lastName email avatar username');
        if (!ret) return res.status(404).json({ message: 'Return not found' });
        return res.json(presentReturn(ret));
    } catch (error) {
        return sendError(res, error, 500);
    }
};

const TRANSITIONS = {
    approve: { from: ['requested'], to: 'approved' },
    reject: { from: ['requested', 'approved'], to: 'rejected' },
    received: { from: ['approved'], to: 'received' },
    complete: { from: ['received'], to: 'completed' },
};

/** True when, counting this return, every order line is fully returned. */
const isFullReturn = async (order, ret) => {
    const completed = await Return.find({ order: order._id, status: 'completed' }).lean();
    const totals = new Map();
    for (const done of completed) {
        for (const item of done.items || []) totals.set(item.lineIndex, (totals.get(item.lineIndex) || 0) + item.quantity);
    }
    for (const item of ret.items || []) totals.set(item.lineIndex, (totals.get(item.lineIndex) || 0) + item.quantity);
    return (order.items || []).every((line, idx) => (totals.get(idx) || 0) >= line.quantity);
};

const transitionReturn = async (req, res) => {
    try {
        const action = String(req.body?.action || '');
        const spec = TRANSITIONS[action];
        if (!spec) return res.status(400).json({ message: 'Unknown return action.' });
        const note = String(req.body?.note || '').trim().slice(0, 1000);
        const staffName = [req.user?.firstName, req.user?.lastName].filter(Boolean).join(' ') || req.user?.email || 'Staff';

        let ret = await Return.findById(req.params.id);
        if (!ret) return res.status(404).json({ message: 'Return not found' });
        if (!spec.from.includes(ret.status)) {
            return res.status(400).json({ message: `A return that is ${ret.status} cannot be ${spec.to}.` });
        }
        const order = await Order.findOne({ _id: ret.order, ...NOT_DELETED });
        if (!order) return res.status(404).json({ message: 'The order for this return no longer exists.' });

        if (action === 'received') {
            // Atomic claim: the status flip + restock stamp land only
            // from `approved`, so a double-click/retry finds nothing
            // to claim and stock moves exactly once.
            const claimed = await Return.findOneAndUpdate(
                { _id: ret._id, status: 'approved', $or: [{ restockedAt: { $exists: false } }, { restockedAt: null }] },
                {
                    $set: { status: 'received', restockedAt: new Date(), ...(note ? { adminNote: note } : {}) },
                    $push: { history: { status: 'received', at: new Date(), by: staffName, note } },
                },
                { new: true }
            );
            if (!claimed) {
                const current = await Return.findById(ret._id);
                return res.status(409).json({ message: 'This return was already marked received — stock was not changed again.', return: current ? presentReturn(current) : null });
            }
            await adjustStock(claimed.items, +1, null);
            ret = claimed;
            await logActivity('STATUS_CHANGE', `Return for order ${ret.orderNumber} marked received — items restocked`, { orderId: order._id, customerId: ret.user }, actorExtra(req, 'Returns', 'Return', ret._id));
            await emailCustomer(ret, order, '');
            return res.json(presentReturn(ret));
        }

        if (action === 'complete') {
            const wasPaid = order.paymentStatus === 'paid' || order.paymentStatus === 'refunded';
            const stripePaid = isStripePaymentMethod(order.paymentMethod) && Boolean(String(order.paymentId || '').trim());
            let refundLine = '';

            if (!wasPaid) {
                ret.refundMethod = 'none';
                refundLine = 'No refund was due: this order was not paid.';
            } else if (stripePaid) {
                const full = await isFullReturn(order, ret);
                if (full && req.body?.refundViaStripe === true) {
                    if (order.refundStatus === 'succeeded') {
                        ret.refundMethod = 'stripe';
                        ret.refundNote = `Already refunded through Stripe (${order.refundId || 'recorded'}).`;
                        refundLine = `Refund of ${ret.refundAmount} was already made through Stripe for this order.`;
                    } else {
                        // Phase 6 path, verbatim claim + createRefund.
                        const stripe = await resolveStripeCheckout();
                        if (!stripe) {
                            return res.status(503).json({ message: 'Stripe is not configured — add the Stripe entry with its secret key in Settings → Payments, or complete with a manual-refund note instead.' });
                        }
                        const claimedOrder = await Order.findOneAndUpdate(
                            { _id: order._id, ...NOT_DELETED, $or: [{ refundStatus: { $exists: false } }, { refundStatus: '' }, { refundStatus: 'failed' }] },
                            { $set: { refundStatus: 'pending', refundRequestedAt: new Date(), refundSource: 'admin' } },
                            { new: true }
                        );
                        if (!claimedOrder) {
                            return res.status(409).json({ message: 'A Stripe refund for this order is already in progress.' });
                        }
                        const settings = await Setting.findOne().sort({ createdAt: 1 }).select('general').lean();
                        const currency = settings?.general?.currency || 'USD';
                        let refund;
                        try {
                            refund = await createRefund({ config: stripe, order: claimedOrder, currency });
                        } catch (error) {
                            await Order.updateOne({ _id: claimedOrder._id }, { $set: { refundStatus: '', refundSource: '' }, $unset: { refundRequestedAt: 1 } });
                            return sendError(res, error, 400);
                        }
                        claimedOrder.refundId = refund.id;
                        claimedOrder.refundAmount = fromMinorUnits(refund.amount, refund.currency);
                        claimedOrder.refundCurrency = String(refund.currency || currency).toUpperCase();
                        if (refund.status === 'succeeded') {
                            claimedOrder.refundStatus = 'succeeded';
                            claimedOrder.refundedAt = new Date();
                            claimedOrder.paymentStatus = 'refunded';
                        } else if (refund.status === 'failed' || refund.status === 'canceled') {
                            claimedOrder.refundStatus = 'failed';
                        } else {
                            claimedOrder.refundStatus = 'pending';
                        }
                        claimedOrder.returnsRefundedTotal = round2((claimedOrder.returnsRefundedTotal || 0) + ret.refundAmount);
                        await claimedOrder.save();
                        ret.refundMethod = 'stripe';
                        ret.refundNote = `Stripe refund ${refund.id} (${refund.status}).`;
                        refundLine = refund.status === 'succeeded'
                            ? `A refund of ${ret.refundAmount} was made through Stripe.`
                            : `A Stripe refund of ${ret.refundAmount} is ${refund.status} and will settle shortly.`;
                    }
                } else {
                    // Phase 6 refunds are full-only: a partial Stripe
                    // return completes on a recorded manual refund.
                    const manualNote = String(req.body?.refundNote || '').trim();
                    if (!manualNote) {
                        return res.status(400).json({
                            message: full
                                ? 'This is a Stripe-paid order. Either refund through Stripe, or record a manual-refund note describing how the customer was refunded.'
                                : 'A partial return on a Stripe-paid order cannot be refunded automatically (Stripe refunds here are full-order only). Refund the amount in Stripe yourself, then complete with a note recording it.',
                        });
                    }
                    ret.refundMethod = 'stripe-manual';
                    ret.refundNote = manualNote;
                    refundLine = `A refund of ${ret.refundAmount} was recorded as refunded manually (see the store's note on your return).`;
                    order.returnsRefundedTotal = round2((order.returnsRefundedTotal || 0) + ret.refundAmount);
                    if (order.returnsRefundedTotal >= round2(order.total)) order.paymentStatus = 'refunded';
                    await order.save();
                }
            } else if (isPaypalPaymentMethod(order.paymentMethod) && Boolean(String(order.paymentId || '').trim()) && await isFullReturn(order, ret) && req.body?.refundViaPaypal === true) {
                if (order.refundStatus === 'succeeded') {
                    ret.refundMethod = 'paypal';
                    ret.refundNote = `Already refunded through PayPal (${order.refundId || 'recorded'}).`;
                    refundLine = `Refund of ${ret.refundAmount} was already made through PayPal for this order.`;
                } else {
                    let result;
                    try { result = await executeGatewayRefund(order, 'paypal'); } catch (e) { return sendError(res, e, e.statusCode || 400); }
                    const claimedOrder = result.order;
                    claimedOrder.returnsRefundedTotal = round2((claimedOrder.returnsRefundedTotal || 0) + ret.refundAmount);
                    await claimedOrder.save();
                    ret.refundMethod = 'paypal';
                    ret.refundNote = `PayPal refund ${claimedOrder.refundId} (${claimedOrder.refundStatus}).`;
                    refundLine = claimedOrder.refundStatus === 'succeeded' ? `A refund of ${ret.refundAmount} was made through PayPal.` : `A PayPal refund of ${ret.refundAmount} is ${claimedOrder.refundStatus} and will settle shortly.`;
                }
            } else if (isPaypalPaymentMethod(order.paymentMethod) && Boolean(String(order.paymentId || '').trim())) {
                const manualNote = String(req.body?.refundNote || '').trim();
                if (!manualNote) return res.status(400).json({ message: 'This is a PayPal-paid order. Either refund through PayPal (full returns), or record a manual-refund note describing how the customer was refunded.' });
                ret.refundMethod = 'paypal-manual';
                ret.refundNote = manualNote;
                refundLine = `A refund of ${ret.refundAmount} was recorded as refunded manually (see the store's note on your return).`;
                order.returnsRefundedTotal = round2((order.returnsRefundedTotal || 0) + ret.refundAmount);
                if (order.returnsRefundedTotal >= round2(order.total)) order.paymentStatus = 'refunded';
                await order.save();
            } else {
                ret.refundMethod = 'internal';
                ret.refundNote = String(req.body?.refundNote || '').trim();
                refundLine = `A refund of ${ret.refundAmount} has been recorded for this return.`;
                order.returnsRefundedTotal = round2((order.returnsRefundedTotal || 0) + ret.refundAmount);
                if (order.returnsRefundedTotal >= round2(order.total)) order.paymentStatus = 'refunded';
                await order.save();
            }

            ret.status = 'completed';
            ret.completedAt = new Date();
            if (note) ret.adminNote = note;
            ret.history.push({ status: 'completed', at: new Date(), by: staffName, note: note || ret.refundNote || '' });
            await ret.save();
            await logActivity('STATUS_CHANGE', `Return for order ${ret.orderNumber} completed — refund ${ret.refundAmount} via ${ret.refundMethod}`, { orderId: order._id, customerId: ret.user }, actorExtra(req, 'Returns', 'Return', ret._id));
            await emailCustomer(ret, order, refundLine);
            return res.json(presentReturn(ret));
        }

        // approve / reject
        ret.status = spec.to;
        if (note) ret.adminNote = note;
        ret.history.push({ status: spec.to, at: new Date(), by: staffName, note });
        await ret.save();
        await logActivity('STATUS_CHANGE', `Return for order ${ret.orderNumber} ${spec.to}${note ? ` — ${note}` : ''}`, { orderId: order._id, customerId: ret.user }, actorExtra(req, 'Returns', 'Return', ret._id));
        await emailCustomer(ret, order, '');
        return res.json(presentReturn(ret));
    } catch (error) {
        return sendError(res, error, 400);
    }
};

module.exports = {
    createReturn,
    getOrderReturns,
    getMyReturns,
    cancelReturn,
    getReturns,
    getReturnById,
    transitionReturn,
    RETURN_REASONS,
};
