// Orders: storefront COD placement — totals math, shipping threshold,
// coupons, stock decrement, cancel-restores-stock + coupon release,
// guest orders, per-customer coupon limits.
const { api, seedIds, bearer, staffLogin, customerLogin, guestOrderBody } = require('./helpers');
const Product = require('../models/Product');
const Coupon = require('../models/Coupon');
const Order = require('../models/Order');

let saToken; let custAToken;
beforeAll(async () => {
    saToken = await staffLogin(seedIds().saEmail, seedIds().password);
    custAToken = await customerLogin(seedIds().custAEmail, seedIds().password);
});

const stockOf = async (id) => (await Product.findById(id).lean()).stock;

describe('COD order placement + totals', () => {
    test('guest order below the free-shipping threshold charges Rs 250 shipping', async () => {
        const before = await stockOf(seedIds().p1);
        const res = await api().post('/api/storefront/orders')
            .send(guestOrderBody([{ product: seedIds().p1, quantity: 1 }]));
        expect(res.status).toBe(201);
        expect(res.body.orderNumber).toBeTruthy();
        expect(res.body.subtotal).toBe(4999);
        expect(res.body.shippingCost).toBe(250);
        expect(res.body.discount || 0).toBe(0);
        expect(res.body.total).toBe(5249);
        expect(await stockOf(seedIds().p1)).toBe(before - 1);
    });

    test('order at/above Rs 5,000 ships free', async () => {
        const res = await api().post('/api/storefront/orders')
            .send(guestOrderBody([{ product: seedIds().p2, quantity: 1 }]));
        expect(res.status).toBe(201);
        expect(res.body.subtotal).toBe(5999);
        expect(res.body.shippingCost).toBe(0);
        expect(res.body.total).toBe(5999);
    });

    test('PUBLIC10 takes 10% off the subtotal', async () => {
        const res = await api().post('/api/storefront/orders')
            .send(guestOrderBody([{ product: seedIds().p2, quantity: 1 }], { couponCode: 'PUBLIC10' }));
        expect(res.status).toBe(201);
        expect(res.body.discount).toBeCloseTo(599.9, 2);
        expect(res.body.total).toBeCloseTo(5999 - 599.9, 2);
    });

    test('MIN10000 is rejected below its minimum order amount', async () => {
        const res = await api().post('/api/storefront/orders')
            .send(guestOrderBody([{ product: seedIds().p1, quantity: 1 }], { couponCode: 'MIN10000' }));
        expect(res.status).toBeGreaterThanOrEqual(400);
        expect(res.status).toBeLessThan(500);
        expect(res.body.message).toMatch(/at least/i);
    });

    test('MIN10000 applies at/above its minimum (Rs 1,500 fixed off)', async () => {
        const res = await api().post('/api/storefront/orders')
            .send(guestOrderBody([{ product: seedIds().p2, quantity: 2 }], { couponCode: 'MIN10000' }));
        expect(res.status).toBe(201);
        expect(res.body.discount).toBe(1500);
        expect(res.body.total).toBe(11998 - 1500);
    });

    test('EXPIRED10 is rejected', async () => {
        const res = await api().post('/api/storefront/orders')
            .send(guestOrderBody([{ product: seedIds().p2, quantity: 1 }], { couponCode: 'EXPIRED10' }));
        expect(res.status).toBeGreaterThanOrEqual(400);
        expect(res.status).toBeLessThan(500);
    });

    test('variant order prices from the chosen variant and decrements variant stock', async () => {
        const res = await api().post('/api/storefront/orders')
            .send(guestOrderBody([{ product: seedIds().pv, quantity: 1, variant: 'Size: M' }]));
        expect(res.status).toBe(201);
        expect(res.body.subtotal).toBe(1399);
        const doc = await Product.findById(seedIds().pv).lean();
        const m = doc.variantItems.find((v) => v.label === 'Size: M');
        expect(m.stock).toBe(5);
    });
});

describe('cancel restores stock and releases the coupon', () => {
    test('staff cancel returns the units and decrements coupon usedCount', async () => {
        const before = await stockOf(seedIds().p2);
        const placed = await api().post('/api/storefront/orders')
            .send(guestOrderBody([{ product: seedIds().p2, quantity: 1 }], { couponCode: 'PUBLIC10' }));
        expect(placed.status).toBe(201);
        expect(await stockOf(seedIds().p2)).toBe(before - 1);
        const usedBefore = (await Coupon.findOne({ code: 'PUBLIC10' }).lean()).usedCount || 0;
        expect(usedBefore).toBeGreaterThanOrEqual(1);

        const order = await Order.findById(placed.body._id).lean();
        const cancel = await api().put(`/api/orders/${order._id}`).set(bearer(saToken))
            .send({ ...order, status: 'cancelled' });
        expect(cancel.status).toBe(200);
        expect(await stockOf(seedIds().p2)).toBe(before);
        const usedAfter = (await Coupon.findOne({ code: 'PUBLIC10' }).lean()).usedCount || 0;
        expect(usedAfter).toBe(usedBefore - 1);
    });
});

describe('signed-in customer orders + first-order coupon', () => {
    test('FIRST20 applies to a signed-in customer\'s first order', async () => {
        const res = await api().post('/api/storefront/orders').set(bearer(custAToken))
            .send(guestOrderBody([{ product: seedIds().p2, quantity: 1 }], { couponCode: 'FIRST20' }));
        expect(res.status).toBe(201);
        expect(res.body.discount).toBeCloseTo(1199.8, 2);
    });

    test('PERCUST1 refuses a second use by the same customer', async () => {
        const first = await api().post('/api/storefront/orders').set(bearer(custAToken))
            .send(guestOrderBody([{ product: seedIds().p2, quantity: 1 }], { couponCode: 'PERCUST1' }));
        expect(first.status).toBe(201);
        const second = await api().post('/api/storefront/orders').set(bearer(custAToken))
            .send(guestOrderBody([{ product: seedIds().p2, quantity: 1 }], { couponCode: 'PERCUST1' }));
        expect(second.status).toBeGreaterThanOrEqual(400);
        expect(second.status).toBeLessThan(500);
    });
});
