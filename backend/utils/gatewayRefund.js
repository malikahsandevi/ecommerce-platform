// Shared gateway-refund execution for Stripe + PayPal (claim + settle).
// Returns { outcome: 'done'|'already'|'busy', order, refund, gateway } or throws handled by caller via result.error.
const Order = require('../models/Order');
const Setting = require('../models/Setting');
const { NOT_DELETED } = require('./softDelete');
const { resolveStripeCheckout, createRefund, fromMinorUnits } = require('./stripePay');
const { resolvePaypalCheckout, refundPaypalCapture } = require('./paypalPay');

const executeGatewayRefund = async (order, gateway) => {
    if (order.refundStatus === 'succeeded' || order.refundStatus === 'pending') return { outcome: 'already', order };
    const resolver = gateway === 'paypal' ? resolvePaypalCheckout : resolveStripeCheckout;
    const config = await resolver();
    if (!config) { const e = new Error(gateway === 'paypal' ? 'PayPal is not configured — add the PayPal entry in Settings → Payments to refund through PayPal.' : 'Stripe is not configured.'); e.statusCode = 503; throw e; }
    const claimed = await Order.findOneAndUpdate(
        { _id: order._id, ...NOT_DELETED, $or: [{ refundStatus: { $exists: false } }, { refundStatus: '' }, { refundStatus: 'failed' }] },
        { $set: { refundStatus: 'pending', refundRequestedAt: new Date(), refundSource: 'admin' } }, { new: true });
    if (!claimed) { const cur = await Order.findOne({ _id: order._id, ...NOT_DELETED }); return { outcome: 'busy', order: cur }; }
    const settings = await Setting.findOne().sort({ createdAt: 1 }).select('general').lean();
    const currency = settings?.general?.currency || 'USD';
    let refund;
    try {
        if (gateway === 'paypal') { const r = await refundPaypalCapture({ config, order: claimed, currency }); refund = { id: r.id, amount: r.amount, currency: r.currency, status: r.status === 'COMPLETED' ? 'succeeded' : r.status === 'PENDING' ? 'pending' : 'failed', rawAmount: true }; }
        else { const r = await createRefund({ config, order: claimed, currency }); refund = { id: r.id, amount: fromMinorUnits(r.amount, r.currency), currency: r.currency, status: r.status }; }
    } catch (error) {
        await Order.updateOne({ _id: claimed._id }, { $set: { refundStatus: '', refundSource: '' }, $unset: { refundRequestedAt: 1 } });
        throw error;
    }
    claimed.refundId = refund.id;
    claimed.refundAmount = refund.amount;
    claimed.refundCurrency = String(refund.currency || currency).toUpperCase();
    if (refund.status === 'succeeded') { claimed.refundStatus = 'succeeded'; claimed.refundedAt = new Date(); claimed.paymentStatus = 'refunded'; }
    else if (refund.status === 'failed' || refund.status === 'canceled') claimed.refundStatus = 'failed';
    else claimed.refundStatus = 'pending';
    await claimed.save();
    return { outcome: 'done', order: claimed, refund };
};
module.exports = { executeGatewayRefund };
