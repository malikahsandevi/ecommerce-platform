// Hardening — variant mirror consistency + variant quote/coupon pricing.
const mongoose = require('mongoose');
const { api, seedIds, bearer, staffLogin, guestOrderBody } = require('./helpers');

let sa;
beforeAll(async () => { sa = await staffLogin('sa@test.local', seedIds().password); });
const Product = () => mongoose.model('Product');
const pv = async () => Product().findById(seedIds().pv).lean();
const mirrors = (doc) => ({
    price: Math.min(...doc.variantItems.map((v) => v.price)),
    stock: doc.variantItems.reduce((s, v) => s + v.stock, 0),
});

test('a partial product update cannot diverge the variant mirrors', async () => {
    const before = await pv();
    expect(before.price).toBe(mirrors(before).price);
    // Price/stock only, no variant payload: mirrors are derived and
    // must ignore the authored values.
    const res = await api().put(`/api/products/${seedIds().pv}`).set(bearer(sa))
        .send({ price: 1, stock: 999 });
    expect(res.status).toBe(200);
    const after = await pv();
    expect(after.price).toBe(mirrors(after).price);
    expect(after.stock).toBe(mirrors(after).stock);
    expect(after.price).not.toBe(1);
    expect(after.stock).not.toBe(999);
});

test('a variantItems-only update keeps the stored option groups and re-derives mirrors', async () => {
    const before = await pv();
    const items = before.variantItems.map((v) => ({
        label: v.label, selections: v.selections, sku: v.sku,
        price: v.label === 'Size: M' ? 1599 : v.price,
        stock: v.label === 'Size: M' ? 7 : v.stock,
    }));
    const res = await api().put(`/api/products/${seedIds().pv}`).set(bearer(sa))
        .send({ variantItems: items });
    expect(res.status).toBe(200);
    const after = await pv();
    expect(after.variants).toHaveLength(1);
    expect(after.price).toBe(mirrors(after).price);
    expect(after.stock).toBe(mirrors(after).stock);
    // Restore the seed combination pricing/stock for later probes.
    await api().put(`/api/products/${seedIds().pv}`).set(bearer(sa)).send({
        variantItems: before.variantItems.map((v) => ({
            label: v.label, selections: v.selections, sku: v.sku, price: v.price, stock: v.stock,
        })),
    });
});

test('ordering and cancelling a variant keeps mirrors equal to the combinations', async () => {
    // Diverge the mirror directly in the DB (legacy bad write), then
    // prove the next stock move self-heals it.
    await Product().updateOne({ _id: seedIds().pv }, { $set: { price: 1, stock: 999 } });
    const placed = await api().post('/api/storefront/orders')
        .send(guestOrderBody([{ product: seedIds().pv, quantity: 2, variant: 'Size: M' }]));
    expect(placed.status).toBe(201);
    expect(placed.body.subtotal).toBe(2798); // 2 × 1399 variant price
    let doc = await pv();
    expect(doc.price).toBe(mirrors(doc).price);
    expect(doc.stock).toBe(mirrors(doc).stock);

    const cancel = await api().put(`/api/orders/${placed.body._id}`).set(bearer(sa))
        .send({ status: 'cancelled' });
    expect(cancel.status).toBe(200);
    doc = await pv();
    expect(doc.price).toBe(mirrors(doc).price);
    expect(doc.stock).toBe(mirrors(doc).stock);
});

test('shipping quote and coupon validation price the chosen variant, not the mirror', async () => {
    const quote = await api().post('/api/orders/shipping-quote').set(bearer(sa)).send({
        items: [{ product: seedIds().pv, quantity: 2, variant: 'Size: M' }],
        shippingMethodId: 'std', city: 'Lahore',
    });
    expect(quote.status).toBe(200);
    expect(quote.body.subtotal).toBe(2798);

    const noVariant = await api().post('/api/orders/shipping-quote').set(bearer(sa)).send({
        items: [{ product: seedIds().pv, quantity: 1 }],
        shippingMethodId: 'std', city: 'Lahore',
    });
    expect(noVariant.status).toBe(400);

    const coupon = await api().post('/api/coupons/validate').set(bearer(sa)).send({
        code: 'PUBLIC10',
        items: [{ product: seedIds().pv, quantity: 2, variant: 'Size: M' }],
    });
    expect(coupon.status).toBe(200);
    expect(coupon.body.discount).toBeCloseTo(279.8, 2);

    const storefrontQuote = await api().post('/api/storefront/quote').send({
        items: [{ product: seedIds().pv, quantity: 2, variant: 'Size: M' }],
        couponCode: 'PUBLIC10', shippingMethodId: 'std', city: 'Lahore',
    });
    expect(storefrontQuote.status).toBe(200);
    expect(storefrontQuote.body.subtotal).toBe(2798);
    expect(storefrontQuote.body.discount).toBeCloseTo(279.8, 2);
});
