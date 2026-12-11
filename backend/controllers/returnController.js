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
const { isStripePaymentMethod } = require('../utils/stripePay');
const { isPaypalPaymentMethod } = require('../utils/paypalPay');
const { executeGatewayRefund } = require('../utils/gatewayRefund');
const { withTransaction } = require('../utils/transactions');
const { runExclusive } = require('../utils/keyedMutex');
const { remainingRefundable, capRefundAmount } = require('../utils/refundSettlement');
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
const claimedByLine = async (orderId, session) => {
    const query = Return.find({ order: orderId, status: { $in: ACTIVE_STATUSES } });
    if (session) query.session(session);
    const returns = await query.lean();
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

        // The claimed-quantity check and the insert are ONE unit:
        // serialized per order in-process, and inside a transaction
        // (where supported) the order's returnsVersion bump makes a
        // concurrent request from another process conflict and
        // retry against the fresh claimed quantities — two parallel
        // requests can never both claim the last returnable unit.
        let created;
        try {
            created = await runExclusive(`return-create:${String(order._id)}`, () =>
                withTransaction(async (session) => {
                    if (session) {
                        await Order.updateOne(
                            { _id: order._id },
                            { $inc: { returnsVersion: 1 } },
                            { session },
                        );
                    }
                    const claimed = await claimedByLine(order._id, session);
                    const items = [];
                    const seen = new Set();
                    for (const entry of requested) {
                        const lineIndex = Number(entry?.lineIndex);
                        const quantity = Number(entry?.quantity);
                        const line = Number.isInteger(lineIndex) ? order.items[lineIndex] : undefined;
                        if (!line || !Number.isInteger(quantity) || quantity < 1) {
                            const e = new Error('One of the selected items is not valid for this order.');
                            e.statusCode = 400;
                            throw e;
                        }
                        if (seen.has(lineIndex)) {
                            const e = new Error('Each item can be selected only once.');
                            e.statusCode = 400;
                            throw e;
                        }
                        seen.add(lineIndex);
                        const already = claimed.get(lineIndex) || 0;
                        if (quantity + already > line.quantity) {
                            const e = new Error(`You can return at most ${line.quantity - already} of "${line.name}" — ${already} already returned or in another return request.`);
                            e.statusCode = 400;
                            throw e;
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
                    const doc = new Return({
                        order: order._id,
                        orderNumber: order.orderNumber,
                        user: req.user._id,
                        items,
                        reason,
                        note,
                        refundAmount: round2(items.reduce((sum, i) => sum + i.price * i.quantity, 0)),
                        history: [{ status: 'requested', at: new Date(), by: 'customer', note: reason }],
                    });
                    await doc.save(session ? { session } : undefined);
                    return { ret: doc, items };
                }));
        } catch (error) {
            if (error.statusCode === 400) return res.status(400).json({ message: error.message });
            throw error;
        }
        const { ret, items } = created;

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

const CLAIM_STALE_MS = 2 * 60 * 1000;

/**
 * Finalizes a claimed return settlement as ONE unit: the return
 * flips received → completed (only under its settlement key) and
 * the order's returnsRefundedTotal rises by the settled amount,
 * capped at the order total, in the same transaction where the
 * deployment supports one. A replay finds the return already
 * completed and moves nothing — the order counter can never be
 * incremented twice for one return.
 */
const finalizeSettlement = async ({ ret, order, amount, refundMethod, refundNote, note, staffName, settledViaGateway = false }) => {
    const settlementKey = `return:${String(ret._id)}`;
    return withTransaction(async (session) => {
        const opts = session ? { session } : {};
        if (session) {
            // Shared write: a concurrent settlement against this
            // order conflicts and retries against fresh totals.
            await Order.updateOne({ _id: order._id }, { $inc: { returnsVersion: 1 } }, opts);
        }
        const freshOrder = await Order.findOne({ _id: order._id, ...NOT_DELETED }, null, opts);
        // Re-cap against the freshest order state: another door may
        // have refunded since this settlement was planned.
        // A gateway settlement already sent its capped amount, so
        // the fresh order state includes that money — re-capping
        // here would zero the record. Manual settlements re-cap.
        const settledAmount = refundMethod === 'none'
            ? 0
            : settledViaGateway
              ? round2(Math.max(0, Number(amount) || 0))
              : capRefundAmount(freshOrder || order, amount);
        const completed = await Return.findOneAndUpdate(
            { _id: ret._id, status: 'received', refundSettlementKey: settlementKey },
            {
                $set: {
                    status: 'completed',
                    completedAt: new Date(),
                    refundSettledAt: new Date(),
                    refundAmount: settledAmount,
                    refundMethod,
                    refundNote,
                    ...(note ? { adminNote: note } : {}),
                },
                $push: { history: { status: 'completed', at: new Date(), by: staffName, note: note || refundNote || '' } },
            },
            { new: true, ...opts },
        );
        if (!completed) {
            const current = await Return.findById(ret._id, null, opts);
            return { ret: current, settledAmount: current?.refundAmount || 0, replayed: true };
        }
        if (settledAmount > 0 && freshOrder) {
            const newReturnsTotal = round2(Math.min(
                Number(freshOrder.total) || 0,
                (Number(freshOrder.returnsRefundedTotal) || 0) + settledAmount,
            ));
            const orderUpdates = { returnsRefundedTotal: newReturnsTotal };
            if (newReturnsTotal >= round2(freshOrder.total) - 0.005
                || remainingRefundable({ ...freshOrder.toObject(), returnsRefundedTotal: newReturnsTotal }) <= 0) {
                orderUpdates.paymentStatus = 'refunded';
            }
            await Order.updateOne({ _id: freshOrder._id }, { $set: orderUpdates }, opts);
        }
        return { ret: completed, settledAmount, replayed: false };
    });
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
            // Completing an already-completed return is an idempotent
            // replay (double-click / retry after success): answer with
            // the settled record and move no money again.
            if (action === 'complete' && ret.status === 'completed') {
                return res.json(presentReturn(ret));
            }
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
            const paypalPaid = isPaypalPaymentMethod(order.paymentMethod) && Boolean(String(order.paymentId || '').trim());
            const full = await isFullReturn(order, ret);
            const remaining = remainingRefundable(order);
            // The settled amount is capped at what is still
            // refundable: a coupon-discounted order never refunds
            // more than was paid, and a prior partial refund shrinks
            // this settlement instead of stacking on top of it.
            const amount = wasPaid ? capRefundAmount(order, ret.refundAmount) : 0;
            const manualNote = String(req.body?.refundNote || '').trim();

            // Decide the settlement door BEFORE claiming, so a
            // validation refusal never leaves a claim behind.
            let plan;
            if (!wasPaid) {
                plan = { method: 'none', refundNote: '', refundLine: 'No refund was due: this order was not paid.' };
            } else if (remaining <= 0) {
                plan = {
                    method: stripePaid ? 'stripe' : paypalPaid ? 'paypal' : 'internal',
                    refundNote: `Already fully refunded (${order.refundId || 'recorded'}).`,
                    refundLine: 'This order was already fully refunded, so no further refund was made.',
                };
            } else if (stripePaid && full && req.body?.refundViaStripe === true) {
                plan = { method: 'stripe', gateway: 'stripe', gatewayAmount: remaining };
            } else if (paypalPaid && full && req.body?.refundViaPaypal === true) {
                plan = { method: 'paypal', gateway: 'paypal', gatewayAmount: remaining };
            } else if (stripePaid || paypalPaid) {
                if (!manualNote) {
                    const gatewayName = stripePaid ? 'Stripe' : 'PayPal';
                    return res.status(400).json({
                        message: full
                            ? `This is a ${gatewayName}-paid order. Either refund through ${gatewayName}, or record a manual-refund note describing how the customer was refunded.`
                            : `A partial return on a ${gatewayName}-paid order cannot be refunded automatically (${gatewayName} refunds here are full-order only). Refund the amount in ${gatewayName} yourself, then complete with a note recording it.`,
                    });
                }
                plan = {
                    method: stripePaid ? 'stripe-manual' : 'paypal-manual',
                    refundNote: manualNote,
                    refundLine: `A refund of ${amount} was recorded as refunded manually (see the store's note on your return).`,
                };
            } else {
                plan = {
                    method: 'internal',
                    refundNote: manualNote,
                    refundLine: `A refund of ${amount} has been recorded for this return.`,
                };
            }

            // Atomic settlement claim: only one completion attempt
            // owns this return. A claim abandoned by a crash goes
            // stale and may be re-claimed under the same key.
            const settlementKey = `return:${String(ret._id)}`;
            const claimed = await Return.findOneAndUpdate(
                {
                    _id: ret._id,
                    status: 'received',
                    $or: [
                        { refundClaimedAt: { $exists: false } },
                        { refundClaimedAt: null },
                        { refundClaimedAt: { $lt: new Date(Date.now() - CLAIM_STALE_MS) } },
                    ],
                },
                { $set: { refundClaimedAt: new Date(), refundSettlementKey: settlementKey } },
                { new: true },
            );
            if (!claimed) {
                const current = await Return.findById(ret._id);
                if (current?.status === 'completed') return res.json(presentReturn(current));
                return res.status(409).json({ message: 'This return is already being completed — the refund was not made twice.', return: current ? presentReturn(current) : null });
            }
            ret = claimed;

            try {
                let refundNote = plan.refundNote || '';
                let refundLine = plan.refundLine || '';
                if (plan.gateway) {
                    // Full-return gateway settlement sends the whole
                    // remaining balance (items + shipping/tax not yet
                    // refunded), capped by the shared rule and
                    // idempotent under this return's settlement key.
                    const result = await executeGatewayRefund(order, plan.gateway, {
                        amount: plan.gatewayAmount,
                        settlementKey,
                    });
                    if (result.outcome === 'busy') {
                        const e = new Error(`A ${plan.gateway === 'stripe' ? 'Stripe' : 'PayPal'} refund for this order is already in progress.`);
                        e.statusCode = 409;
                        throw e;
                    }
                    const settledOrder = result.order;
                    refundNote = result.outcome === 'already'
                        ? `Already refunded through ${plan.gateway === 'stripe' ? 'Stripe' : 'PayPal'} (${settledOrder.refundId || 'recorded'}).`
                        : `${plan.gateway === 'stripe' ? 'Stripe' : 'PayPal'} refund ${settledOrder.refundId} (${settledOrder.refundStatus}).`;
                    refundLine = settledOrder.refundStatus === 'succeeded' || result.outcome === 'already'
                        ? `A refund of ${amount} was made through ${plan.gateway === 'stripe' ? 'Stripe' : 'PayPal'}.`
                        : `A ${plan.gateway === 'stripe' ? 'Stripe' : 'PayPal'} refund of ${amount} is ${settledOrder.refundStatus} and will settle shortly.`;
                }

                // Manual/internal/already settlements serialize
                // against gateway settlements on the same order key,
                // so the cap is recomputed against settled state.
                const finalize = () => finalizeSettlement({
                    ret, order, amount, refundMethod: plan.method, refundNote, note, staffName, settledViaGateway: Boolean(plan.gateway),
                });
                const { ret: completed, settledAmount } = plan.gateway
                    ? await finalize()
                    : await runExclusive(`refund-order:${String(order._id)}`, finalize);
                ret = completed;
                if (settledAmount !== amount && plan.method !== 'none') {
                    refundLine = `A refund of ${settledAmount} has been recorded for this return.`;
                }
                await logActivity('STATUS_CHANGE', `Return for order ${ret.orderNumber} completed — refund ${ret.refundAmount} via ${ret.refundMethod}`, { orderId: order._id, customerId: ret.user }, actorExtra(req, 'Returns', 'Return', ret._id));
                await emailCustomer(ret, order, refundLine);
                return res.json(presentReturn(ret));
            } catch (error) {
                // Release the claim (only ours) so the completion can
                // be retried; the settlement key keeps any gateway
                // replay idempotent.
                await Return.updateOne(
                    { _id: ret._id, status: 'received', refundSettlementKey: settlementKey },
                    { $set: { refundClaimedAt: null } },
                ).catch(() => {});
                if (error.statusCode === 409) return res.status(409).json({ message: error.message });
                return sendError(res, error, error.statusCode || 400);
            }
        }

        // approve / reject — atomic claim from the expected status,
        // so a racing cancel/approve pair produces exactly one winner.
        const claimed = await Return.findOneAndUpdate(
            { _id: ret._id, status: { $in: spec.from } },
            {
                $set: { status: spec.to, ...(note ? { adminNote: note } : {}) },
                $push: { history: { status: spec.to, at: new Date(), by: staffName, note } },
            },
            { new: true },
        );
        if (!claimed) {
            const current = await Return.findById(ret._id);
            return res.status(409).json({
                message: `A return that is ${current?.status || 'changed'} cannot be ${spec.to}.`,
                return: current ? presentReturn(current) : null,
            });
        }
        ret = claimed;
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
