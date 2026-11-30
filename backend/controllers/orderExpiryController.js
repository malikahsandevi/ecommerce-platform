const { Setting, Order } = require('../models');
const { logActivity } = require('../utils/activity');
const { sendError } = require('../utils/apiError');
const { NOT_DELETED } = require('../utils/softDelete');
const { isStripePaymentMethod } = require('../utils/stripePay');
const { cronAuthorized, backupConfigOf, getSettingsDoc } = require('./autoBackupController');
const { cancelOrderForExpiry } = require('./orderController');

// ── Stripe unpaid-order auto-expiry (Phase 13) ──────────────────────
// A storefront order placed with Stripe reserves its stock and counts
// its coupon redemption at placement. When the shopper abandons
// payment, the order would sit "pending" forever holding both. This
// sweep — fired daily by Vercel Cron (backend vercel.json, 03:00 UTC,
// a sibling endpoint to the backup cron sharing its secret) — cancels
// every such order older than the Settings window through the REAL
// cancel path (orderController.cancelOrderForExpiry), so the side
// effects are a manual cancel's, exactly.
//
// SCOPE (deliberately narrow):
//   • payment method is Stripe (isStripePaymentMethod — the name is
//     the only link between a method and the Stripe entry);
//   • paymentStatus is still 'pending' AND no paymentDate is recorded
//     — the DB + webhook is this system's own truth for "paid";
//   • created longer ago than the configured window;
//   • status still pre-fulfilment ('pending' / 'processing').
// COD orders are never Stripe, so they are out by construction;
// admin-created orders carry whatever method the admin chose and a
// Stripe one is indistinguishable from — and behaves exactly like —
// a storefront Stripe order, so the payment fields are the scope.
//
// PAYMENT-IN-FLIGHT SAFETY: no live Stripe re-check (the webhook is
// the system's truth and a cron must not gain a network dependency
// that can fail it), but an order is cancelled only when NOTHING on
// the record suggests payment activity: paymentStatus 'pending', no
// paymentDate, no refund record. Eligibility is re-verified on a
// fresh read inside the cancel, whose atomic claim also filters on
// paymentStatus 'pending' — a webhook landing mid-sweep wins the
// race and the order is skipped. An order that somehow reached a
// fulfilment state (shipped/delivered) unpaid is a HUMAN problem:
// it is skipped and activity-logged, never auto-cancelled.
//
// Ships DISABLED (Setting.orderExpiry.enabled defaults false): the
// sweep cancels nothing until the owner enables it in
// Settings → Payment Methods.

const HOUR_MS = 60 * 60 * 1000;
const DEFAULT_HOURS = 24;
// One run never processes more than this many candidates — a backlog
// drains over successive daily runs instead of one unbounded sweep.
const SWEEP_LIMIT = 500;

const expiryConfigOf = (doc) => {
    const expiry = doc?.orderExpiry?.toObject ? doc.orderExpiry.toObject() : doc?.orderExpiry || {};
    const hours = Number(expiry.hours);
    return {
        enabled: Boolean(expiry.enabled),
        hours: Number.isFinite(hours) && hours > 0 ? Math.floor(hours) : DEFAULT_HOURS,
        lastRun: expiry.lastRun || { at: null, status: '', message: '', cancelled: 0, skipped: 0 },
    };
};

/** Records an actual sweep on the settings doc (best-effort, like
 *  the backup schedule's recordAutoRun). */
const recordRun = async (doc, status, message, cancelled, skipped) => {
    if (!doc) return;
    try {
        doc.set('orderExpiry.lastRun', { at: new Date(), status, message, cancelled, skipped });
        await doc.save();
    } catch (error) {
        console.error(`[order-expiry] could not record run result: ${error.message}`);
    }
};

/**
 * One sweep. Returns { cancelled, skipped, orders } — orders lists
 * the cancelled order numbers. Per-order failures are counted as
 * skips, never fatal: one bad record must not stop the run.
 */
const runOrderExpirySweep = async (config, now = new Date()) => {
    const cutoff = new Date(now.getTime() - config.hours * HOUR_MS);
    const candidates = await Order.find({
        ...NOT_DELETED,
        paymentStatus: 'pending',
        createdAt: { $lte: cutoff },
        status: { $in: ['pending', 'processing', 'shipped', 'delivered'] },
    })
        .sort({ createdAt: 1 })
        .limit(SWEEP_LIMIT)
        .select('_id orderNumber paymentMethod paymentDate refundId status')
        .lean();

    let cancelled = 0;
    let skipped = 0;
    const cancelledNumbers = [];
    for (const candidate of candidates) {
        // The method name decides Stripe-ness (checked in JS — the
        // stored names are free text, e.g. "Stripe").
        if (!isStripePaymentMethod(candidate.paymentMethod)) continue;
        // Any recorded sign of payment activity → hands off.
        if (candidate.paymentDate || candidate.refundId) {
            skipped += 1;
            continue;
        }
        if (candidate.status === 'shipped' || candidate.status === 'delivered') {
            // Unpaid but already fulfilled: never auto-cancel; leave
            // a trail for a human.
            skipped += 1;
            await logActivity(
                'STATUS_CHANGE',
                `Order ${candidate.orderNumber} is ${candidate.status} but still unpaid past the ${config.hours}-hour window — skipped by auto-expiry for manual review (system)`,
                { orderId: candidate._id },
                { module: 'Orders', resource: 'order', resourceId: candidate._id }
            );
            continue;
        }
        try {
            const result = await cancelOrderForExpiry(candidate._id, config.hours);
            if (result.outcome === 'cancelled') {
                cancelled += 1;
                cancelledNumbers.push(result.order.orderNumber);
            } else {
                // 'paid' (webhook landed), 'state', 'gone', 'lost' —
                // the world moved; skip quietly.
                skipped += 1;
            }
        } catch (error) {
            console.error(`[order-expiry] cancel failed for order ${candidate._id}: ${error.message}`);
            skipped += 1;
        }
    }
    return { cancelled, skipped, orders: cancelledNumbers };
};

// GET|POST /api/cron/order-expiry — the scheduled entry point. Same
// secret auth and honest-JSON discipline as the backup cron: 401
// without the secret, a disabled sweep answers a skip and records
// nothing, a failed run answers 200 with status "failed".
const cronOrderExpiry = async (req, res) => {
    try {
        const doc = await getSettingsDoc();
        if (!cronAuthorized(req, backupConfigOf(doc))) {
            return res.status(401).json({ status: 'unauthorized', message: 'A valid cron secret is required.' });
        }
        const config = expiryConfigOf(doc);
        if (!config.enabled) {
            return res.json({
                status: 'skipped',
                reason: 'disabled',
                message: 'Unpaid-order auto-expiry is disabled in Settings → Payment Methods.',
            });
        }
        try {
            const result = await runOrderExpirySweep(config);
            const message = result.cancelled > 0
                ? `Auto-expired ${result.cancelled} unpaid Stripe order(s); ${result.skipped} skipped.`
                : `No unpaid Stripe orders past the ${config.hours}-hour window; ${result.skipped} skipped.`;
            await recordRun(doc, 'success', message, result.cancelled, result.skipped);
            await logActivity(
                'STATUS_CHANGE',
                `Unpaid-order auto-expiry sweep: ${result.cancelled} cancelled, ${result.skipped} skipped (window ${config.hours}h, system).`,
                {},
                { module: 'Orders', resource: 'order-expiry' }
            );
            return res.json({
                status: 'completed',
                cancelled: result.cancelled,
                skipped: result.skipped,
                orders: result.orders,
                windowHours: config.hours,
            });
        } catch (runError) {
            console.error(`[order-expiry] sweep failed: ${runError.message}`);
            await recordRun(doc, 'failed', String(runError.message || 'Unknown error').slice(0, 300), 0, 0);
            await logActivity(
                'STATUS_CHANGE',
                `Unpaid-order auto-expiry sweep FAILED: ${String(runError.message || 'Unknown error').slice(0, 200)}`,
                {},
                { module: 'Orders', resource: 'order-expiry' }
            );
            return res.json({ status: 'failed', message: 'The auto-expiry sweep failed; the failure was recorded in Settings → Payment Methods.' });
        }
    } catch (error) {
        console.error(`[order-expiry] cron endpoint error: ${error.message}`);
        return res.json({ status: 'failed', message: 'The auto-expiry sweep could not run.' });
    }
};

// ── Settings → Payment Methods panel endpoints (Super Admin +
// Settings Lock gates live on the routes, mirroring the backup
// schedule's) ─────────────────────────────────────────────────────

const presentExpiryState = (doc) => {
    const config = expiryConfigOf(doc);
    return {
        enabled: config.enabled,
        hours: config.hours,
        lastRun: config.lastRun?.at
            ? {
                at: config.lastRun.at,
                status: config.lastRun.status || '',
                message: config.lastRun.message || '',
                cancelled: Number(config.lastRun.cancelled) || 0,
                skipped: Number(config.lastRun.skipped) || 0,
            }
            : null,
    };
};

// GET /api/settings/order-expiry
const getOrderExpiry = async (req, res) => {
    try {
        const doc = await getSettingsDoc();
        return res.json(presentExpiryState(doc));
    } catch (error) {
        return sendError(res, error, 500);
    }
};

// PUT /api/settings/order-expiry — enable/disable + window hours
// (1–720; the window is meaningless outside a sane range).
const updateOrderExpiry = async (req, res) => {
    try {
        const { enabled, hours } = req.body || {};
        if (hours !== undefined) {
            const value = Number(hours);
            if (!Number.isFinite(value) || value < 1 || value > 720) {
                return res.status(400).json({ message: 'The expiry window must be between 1 and 720 hours.' });
            }
        }
        let doc = await getSettingsDoc();
        if (!doc) doc = await Setting.create({});
        if (enabled !== undefined) doc.set('orderExpiry.enabled', Boolean(enabled));
        if (hours !== undefined) doc.set('orderExpiry.hours', Math.floor(Number(hours)));
        await doc.save();
        return res.json(presentExpiryState(doc));
    } catch (error) {
        return sendError(res, error, 500);
    }
};

module.exports = {
    cronOrderExpiry,
    getOrderExpiry,
    updateOrderExpiry,
    // Exported for the verification suite.
    runOrderExpirySweep,
    expiryConfigOf,
};
