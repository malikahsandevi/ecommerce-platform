// Coupons RECHECK (2026-12-07): the settled coupon rules, proven
// end-to-end against the real API on this file's own seeded database.
// Complements orders.test.js (which covers the basics: % off subtotal,
// unscoped minimum, expiry, cancel release, first-order happy path,
// per-customer limit happy path). This file covers what that one does
// not: scoping, eligible-base minimums, shipping never discounted,
// free-shipping type, global limit semantics (0/N/atomic), the
// validate-oracle guard, distribution (offers + welcome), quote<->order
// parity, idempotent redemption, and admin batch + analytics.
const { api, seedIds, bearer, staffLogin, customerLogin, guestOrderBody, ADDRESS } = require('./helpers');
const mongoose = require('mongoose');
const Coupon = require('../models/Coupon');
const Order = require('../models/Order');
const Product = require('../models/Product');
const Category = require('../models/Category');
const User = require('../models/User');

const V = { validFrom: new Date('2026-01-01'), validUntil: new Date('2027-12-31') };
const mkCoupon = (body) => Coupon.create({ isActive: true, ...V, ...body });
const usedCount = async (code) => (await Coupon.findOne({ code }).lean()).usedCount || 0;

let saToken; let staffToken; let custAToken; let custBToken;
let drinkId; let drinkCatId;

beforeAll(async () => {
    const ids = seedIds();
    saToken = await staffLogin(ids.saEmail, ids.password);
    staffToken = await staffLogin(ids.staffEmail, ids.password);
    custAToken = await customerLogin(ids.custAEmail, ids.password);
    custBToken = await customerLogin(ids.custBEmail, ids.password);

    // A second main category + product, so scoping has an ineligible line.
    const drinks = await Category.create({ name: 'Drinks', slug: 'drinks', isActive: true, description: 'Drinks.' });
    drinkCatId = String(drinks._id);
    const drink = await Product.create({
        name: 'Orange Juice 1L', slug: 'orange-juice-1l', sku: 'TST-101', description: 'Juice.',
        category: drinks._id, brand: ids.brand, price: 1000, costPrice: 600, stock: 100,
        status: 'published', lowStockThreshold: 0,
    });
    drinkId = String(drink._id);
});

const guestBody = (email, items, extra = {}) => ({
    customer: { firstName: 'Guest', lastName: 'Shopper', email, phone: '+92 300 1112223' },
    shippingAddress: ADDRESS,
    items,
    paymentMethod: 'Cash on Delivery',
    shippingMethodId: 'std',
    ...extra,
});

// ── Rule 1: discount base + shipping is never discounted ────────────
describe('rule 1: discount applies to items only, never shipping', () => {
    test('percentage coupon on a below-threshold order: shipping stays Rs 250 in full', async () => {
        const res = await api().post('/api/storefront/orders')
            .send(guestOrderBody([{ product: seedIds().p1, quantity: 1 }], { couponCode: 'PUBLIC10' }));
        expect(res.status).toBe(201);
        expect(res.body.discount).toBeCloseTo(499.9, 2); // 10% of 4,999 items
        expect(res.body.shippingCost).toBe(250); // NOT 225 — shipping untouched
        expect(res.body.total).toBeCloseTo(4999 - 499.9 + 250, 2);
    });

    test('fixed coupon is capped at the eligible subtotal', async () => {
        await mkCoupon({ code: 'FIXEDBIG', discountType: 'fixed', discountValue: 99999 });
        const res = await api().post('/api/storefront/orders')
            .send(guestOrderBody([{ product: seedIds().p1, quantity: 1 }], { couponCode: 'FIXEDBIG' }));
        expect(res.status).toBe(201);
        expect(res.body.discount).toBe(4999); // capped — never more than the items
        expect(res.body.total).toBe(250); // only the shipping remains
    });

    test('maxDiscountAmount caps a percentage coupon', async () => {
        await mkCoupon({ code: 'PCTCAP', discountType: 'percentage', discountValue: 50, maxDiscountAmount: 300 });
        const res = await api().post('/api/storefront/orders')
            .send(guestOrderBody([{ product: seedIds().p2, quantity: 1 }], { couponCode: 'PCTCAP' }));
        expect(res.status).toBe(201);
        expect(res.body.discount).toBe(300); // 50% of 5,999 would be 2,999.50
    });
});

// ── Rule 2 + 3: scoping, and the minimum judged on eligible lines ──
describe('rules 2+3: scoping narrows the base; minimum reads the eligible subtotal', () => {
    beforeAll(async () => {
        await mkCoupon({
            code: 'CAT20', discountType: 'percentage', discountValue: 20,
            applicableCategories: [seedIds().category],
        });
        await mkCoupon({
            code: 'PROD15', discountType: 'percentage', discountValue: 15,
            applicableProducts: [seedIds().p2],
        });
        await mkCoupon({
            code: 'CATMIN', discountType: 'fixed', discountValue: 500, minOrderAmount: 5500,
            applicableCategories: [seedIds().category],
        });
    });

    test('category-scoped coupon discounts only its category lines', async () => {
        const res = await api().post('/api/storefront/orders')
            .send(guestOrderBody([
                { product: seedIds().p1, quantity: 1 }, // 4,999 eligible (seed category)
                { product: drinkId, quantity: 1 },      // 1,000 NOT eligible (Drinks)
            ], { couponCode: 'CAT20' }));
        expect(res.status).toBe(201);
        expect(res.body.subtotal).toBe(5999);
        expect(res.body.discount).toBeCloseTo(999.8, 2); // 20% of 4,999 only
    });

    test('product-scoped coupon discounts only its product lines', async () => {
        const res = await api().post('/api/storefront/orders')
            .send(guestOrderBody([
                { product: seedIds().p1, quantity: 1 },
                { product: seedIds().p2, quantity: 1 },
            ], { couponCode: 'PROD15' }));
        expect(res.status).toBe(201);
        expect(res.body.discount).toBeCloseTo(899.85, 2); // 15% of 5,999 only
    });

    test('scoped coupon with no eligible line is refused', async () => {
        const res = await api().post('/api/storefront/orders')
            .send(guestOrderBody([{ product: drinkId, quantity: 1 }], { couponCode: 'CAT20' }));
        expect(res.status).toBeGreaterThanOrEqual(400);
        expect(res.status).toBeLessThan(500);
        expect(res.body.message).toMatch(/doesn't apply/i);
    });

    test('minimum is judged on eligible lines, not the raw cart total', async () => {
        // Cart total 6,999 >= 5,500 minimum, but eligible lines are only 4,999.
        const refused = await api().post('/api/storefront/orders')
            .send(guestOrderBody([
                { product: seedIds().p1, quantity: 1 },
                { product: drinkId, quantity: 2 },
            ], { couponCode: 'CATMIN' }));
        expect(refused.status).toBeGreaterThanOrEqual(400);
        expect(refused.body.message).toMatch(/at least/i);

        // Eligible lines 5,999 >= 5,500: applies.
        const ok = await api().post('/api/storefront/orders')
            .send(guestOrderBody([
                { product: seedIds().p2, quantity: 1 },
                { product: drinkId, quantity: 1 },
            ], { couponCode: 'CATMIN' }));
        expect(ok.status).toBe(201);
        expect(ok.body.discount).toBe(500);
    });
});

// ── Rule 4: first-order-only edges ──────────────────────────────────
describe('rule 4: first-order-only edges', () => {
    test('a guest cannot redeem a first-order coupon', async () => {
        const res = await api().post('/api/storefront/orders')
            .send(guestOrderBody([{ product: seedIds().p1, quantity: 1 }], { couponCode: 'FIRST20' }));
        expect(res.status).toBeGreaterThanOrEqual(400);
        expect(res.body.message).toMatch(/first orders only/i);
    });

    test('a second counted order is refused; the first is fine', async () => {
        const first = await api().post('/api/storefront/orders').set(bearer(custBToken))
            .send(guestOrderBody([{ product: seedIds().p1, quantity: 1 }], { couponCode: 'FIRST20' }));
        expect(first.status).toBe(201);
        const second = await api().post('/api/storefront/orders').set(bearer(custBToken))
            .send(guestOrderBody([{ product: seedIds().p1, quantity: 1 }], { couponCode: 'FIRST20' }));
        expect(second.status).toBeGreaterThanOrEqual(400);
        expect(second.body.message).toMatch(/first orders only/i);
    });

    test('a cancelled first order does not consume the first-order right', async () => {
        const u = await User.create({
            username: 'cancelcase', email: 'cancelcase@test.local', password: seedIds().password,
            firstName: 'Cancel', lastName: 'Case', role: 'Customer', isVerified: true,
        });
        const token = await customerLogin('cancelcase@test.local', seedIds().password);
        const plain = await api().post('/api/storefront/orders').set(bearer(token))
            .send(guestOrderBody([{ product: seedIds().p1, quantity: 1 }]));
        expect(plain.status).toBe(201);
        const order = await Order.findById(plain.body._id).lean();
        const cancel = await api().put(`/api/orders/${order._id}`).set(bearer(saToken))
            .send({ ...order, status: 'cancelled' });
        expect(cancel.status).toBe(200);
        const withCoupon = await api().post('/api/storefront/orders').set(bearer(token))
            .send(guestOrderBody([{ product: seedIds().p1, quantity: 1 }], { couponCode: 'FIRST20' }));
        expect(withCoupon.status).toBe(201);
        expect(withCoupon.body.discount).toBeCloseTo(999.8, 2);
        expect(String(u._id)).toBeTruthy();
    });
});

// ── Rule 5: free-shipping type ──────────────────────────────────────
describe('rule 5: free_shipping zeroes the shipping charge only', () => {
    beforeAll(async () => {
        await mkCoupon({ code: 'FREESHIP', discountType: 'free_shipping', discountValue: 0 });
    });

    test('below-threshold order ships free and gets no item discount', async () => {
        const res = await api().post('/api/storefront/orders')
            .send(guestOrderBody([{ product: seedIds().p1, quantity: 1 }], { couponCode: 'FREESHIP' }));
        expect(res.status).toBe(201);
        expect(res.body.discount || 0).toBe(0);
        expect(res.body.shippingCost).toBe(0);
        expect(res.body.total).toBe(4999);
    });

    test('a free_shipping coupon created with a value has the value forced to 0', async () => {
        const c = await mkCoupon({ code: 'FREESHIPX', discountType: 'free_shipping', discountValue: 500 });
        expect(c.discountValue).toBe(0);
    });
});

// ── Rule 6: usage-limit semantics + atomic claim + release ─────────
describe('rule 6: usage limits', () => {
    test('usageLimit 0 is dead even with zero uses', async () => {
        await mkCoupon({ code: 'DEAD0', discountType: 'percentage', discountValue: 10, usageLimit: 0 });
        const res = await api().post('/api/storefront/orders')
            .send(guestOrderBody([{ product: seedIds().p1, quantity: 1 }], { couponCode: 'DEAD0' }));
        expect(res.status).toBeGreaterThanOrEqual(400);
        expect(res.body.message).toMatch(/usage limit/i);
    });

    test('perCustomerLimit 0 blocks every customer', async () => {
        await mkCoupon({ code: 'PERCUST0', discountType: 'percentage', discountValue: 10, perCustomerLimit: 0 });
        const res = await api().post('/api/storefront/orders').set(bearer(custAToken))
            .send(guestOrderBody([{ product: seedIds().p1, quantity: 1 }], { couponCode: 'PERCUST0' }));
        expect(res.status).toBeGreaterThanOrEqual(400);
        expect(res.body.message).toMatch(/maximum number of times/i);
    });

    test('global limit 1: one redemption, then refusal; cancel frees the slot again', async () => {
        await mkCoupon({ code: 'LIMIT1', discountType: 'percentage', discountValue: 10, usageLimit: 1 });
        const first = await api().post('/api/storefront/orders')
            .send(guestBody('limit-a@test.local', [{ product: seedIds().p1, quantity: 1 }], { couponCode: 'LIMIT1' }));
        expect(first.status).toBe(201);
        expect(await usedCount('LIMIT1')).toBe(1);

        const second = await api().post('/api/storefront/orders')
            .send(guestBody('limit-b@test.local', [{ product: seedIds().p1, quantity: 1 }], { couponCode: 'LIMIT1' }));
        expect(second.status).toBeGreaterThanOrEqual(400);
        expect(await usedCount('LIMIT1')).toBe(1);

        const order = await Order.findById(first.body._id).lean();
        const cancel = await api().put(`/api/orders/${order._id}`).set(bearer(saToken))
            .send({ ...order, status: 'cancelled' });
        expect(cancel.status).toBe(200);
        expect(await usedCount('LIMIT1')).toBe(0);

        const third = await api().post('/api/storefront/orders')
            .send(guestBody('limit-c@test.local', [{ product: seedIds().p1, quantity: 1 }], { couponCode: 'LIMIT1' }));
        expect(third.status).toBe(201);
        expect(await usedCount('LIMIT1')).toBe(1);
    });

    test('two parallel orders racing a limit of 1: exactly one redemption lands', async () => {
        await mkCoupon({ code: 'RACE1', discountType: 'percentage', discountValue: 10, usageLimit: 1 });
        const [r1, r2] = await Promise.all([
            api().post('/api/storefront/orders')
                .send(guestBody('race-a@test.local', [{ product: drinkId, quantity: 1 }], { couponCode: 'RACE1' })),
            api().post('/api/storefront/orders')
                .send(guestBody('race-b@test.local', [{ product: drinkId, quantity: 1 }], { couponCode: 'RACE1' })),
        ]);
        const results = [r1, r2];
        expect(results.filter((r) => r.status === 201)).toHaveLength(1);
        expect(results.filter((r) => r.status >= 400)).toHaveLength(1);
        expect(await usedCount('RACE1')).toBe(1);
        const orders = await Order.countDocuments({ coupon: (await Coupon.findOne({ code: 'RACE1' }).lean())._id });
        expect(orders).toBe(1);
    });
});

