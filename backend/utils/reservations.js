const StockReservation = require('../models/StockReservation');
const Product = require('../models/Product');

// Cart stock holds (30 minutes, refreshed on every cart sync).
// Availability for a holder = real stock − other shoppers' active
// holds. Sync replaces the holder's whole set with what their cart
// asks for, capped at availability, and reports the granted quantity
// per line so the storefront can clamp the cart honestly instead of
// failing at checkout.
const HOLD_MS = 30 * 60 * 1000;

const stockOf = (product, variantLabel) => {
    if (variantLabel) {
        const item = (product.variantItems || []).find(
            (entry) => entry.label === variantLabel,
        );
        return item ? Number(item.stock) || 0 : 0;
    }
    return Number(product.stock) || 0;
};

const syncReservations = async (holderKey, items) => {
    const now = new Date();
    const wanted = (Array.isArray(items) ? items : [])
        .filter((item) => item && item.productId && Number(item.qty) > 0)
        .slice(0, 100)
        .map((item) => ({
            productId: String(item.productId),
            variantLabel: String(item.variantLabel || ''),
            qty: Math.min(Math.floor(Number(item.qty)), 999),
        }));

    const productIds = [...new Set(wanted.map((item) => item.productId))];
    const [products, others] = await Promise.all([
        Product.find({ _id: { $in: productIds } })
            .select('stock variantItems status deletedAt')
            .lean(),
        StockReservation.find({
            product: { $in: productIds },
            holderKey: { $ne: holderKey },
            expiresAt: { $gt: now },
        }).lean(),
    ]);
    const productById = new Map(products.map((p) => [String(p._id), p]));
    const heldByOthers = new Map();
    for (const hold of others) {
        const key = `${hold.product}|${hold.variantLabel || ''}`;
        heldByOthers.set(key, (heldByOthers.get(key) || 0) + hold.qty);
    }

    const granted = [];
    const expiresAt = new Date(now.getTime() + HOLD_MS);
    for (const item of wanted) {
        const product = productById.get(item.productId);
        const sellable =
            product && !product.deletedAt && product.status === 'published'
                ? stockOf(product, item.variantLabel)
                : 0;
        const available = Math.max(
            0,
            sellable -
                (heldByOthers.get(`${item.productId}|${item.variantLabel}`) || 0),
        );
        granted.push({ ...item, grantedQty: Math.min(item.qty, available), available });
    }

    // Replace the holder's set with the granted holds.
    await StockReservation.deleteMany({ holderKey });
    const holds = granted
        .filter((item) => item.grantedQty > 0)
        .map((item) => ({
            holderKey,
            product: item.productId,
            variantLabel: item.variantLabel,
            qty: item.grantedQty,
            expiresAt,
        }));
    if (holds.length > 0) await StockReservation.insertMany(holds);

    return { granted, expiresAt };
};

const releaseReservations = async (holderKey) => {
    if (!holderKey) return;
    await StockReservation.deleteMany({ holderKey }).catch(() => {});
};

module.exports = { syncReservations, releaseReservations, HOLD_MS };
