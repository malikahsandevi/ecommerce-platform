// One-time, idempotent backfill: orders placed before the currency
// snapshot existed have no Order.currency. Stamp them with the
// store's CURRENT currency setting — only where missing, never
// overwriting a stamped order. Runs once per process from the API
// gate (same pattern as ensureReviewIndex); safe to run repeatedly,
// a second run matches zero documents.
const Order = require('../models/Order');
const Setting = require('../models/Setting');

let done = false;

const backfillOrderCurrency = async () => {
    if (done) return 0;
    done = true;
    try {
        const settings = await Setting.findOne().sort({ createdAt: 1 }).lean();
        const currency = settings?.general?.currency || 'PKR';
        const result = await Order.updateMany(
            { $or: [{ currency: { $exists: false } }, { currency: null }, { currency: '' }] },
            { $set: { currency } },
        );
        return result.modifiedCount || 0;
    } catch {
        done = false; // retry on a later request
        return 0;
    }
};

module.exports = { backfillOrderCurrency };
