const mongoose = require('mongoose');

// A cart stock hold: while a shopper has an item in their cart, that
// quantity is reserved for them for 30 minutes (refreshed whenever
// their cart syncs), so two shoppers cannot both take the last piece
// to checkout and one fails at the end. Holds expire on their own
// (TTL index) — an abandoned cart never locks stock forever.
// holderKey is `user:<id>` for signed-in shoppers, `guest:<uuid>`
// for guests. variantLabel '' = the plain product.
const stockReservationSchema = new mongoose.Schema({
    holderKey: { type: String, required: true, index: true },
    product: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Product',
        required: true,
        index: true,
    },
    variantLabel: { type: String, default: '' },
    qty: { type: Number, required: true, min: 1 },
    expiresAt: { type: Date, required: true },
});

stockReservationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
stockReservationSchema.index(
    { holderKey: 1, product: 1, variantLabel: 1 },
    { unique: true },
);

module.exports = mongoose.model('StockReservation', stockReservationSchema);
