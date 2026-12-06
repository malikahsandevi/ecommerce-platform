// Coupons RECHECK part 2 (2026-12-07): rules 7-10. Split from
// coupons.test.js so each file stays under the public order rate
// limiter's 30-orders/IP/hour cap (a fresh app instance per file).
// The settled coupon rules, proven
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


beforeAll(async () => {
    await mkCoupon({ code: 'FREESHIP', discountType: 'free_shipping', discountValue: 0 });
});

// ── Rule 7: validity window + the validate endpoint is staff-only ──
describe('rule 7: validity and the validate oracle guard', () => {
    test('a not-yet-valid coupon is refused', async () => {
        await mkCoupon({
            code: 'FUTURE10', discountType: 'percentage', discountValue: 10,
            validFrom: new Date('2027-01-01'), validUntil: new Date('2027-12-31'),
        });
        const res = await api().post('/api/storefront/orders')
            .send(guestOrderBody([{ product: seedIds().p1, quantity: 1 }], { couponCode: 'FUTURE10' }));
        expect(res.status).toBeGreaterThanOrEqual(400);
        expect(res.body.message).toMatch(/not valid yet/i);
    });

    test('an inactive coupon is refused', async () => {
        await mkCoupon({ code: 'OFF10', discountType: 'percentage', discountValue: 10, isActive: false });
        const res = await api().post('/api/storefront/orders')
            .send(guestOrderBody([{ product: seedIds().p1, quantity: 1 }], { couponCode: 'OFF10' }));
        expect(res.status).toBeGreaterThanOrEqual(400);
        expect(res.body.message).toMatch(/not active/i);
    });

    test('a date-only validUntil covers its whole last day', async () => {
        const todayUtcMidnight = new Date(new Date().toISOString().slice(0, 10));
        await mkCoupon({
            code: 'LASTDAY', discountType: 'percentage', discountValue: 10,
            validFrom: new Date('2026-01-01'), validUntil: todayUtcMidnight,
        });
        const res = await api().post('/api/storefront/orders')
            .send(guestOrderBody([{ product: drinkId, quantity: 1 }], { couponCode: 'LASTDAY' }));
        expect(res.status).toBe(201);
    });

    test('POST /api/coupons/validate: anonymous and customer callers are shut out', async () => {
        const anon = await api().post('/api/coupons/validate').send({ code: 'PUBLIC10', subtotal: 5000 });
        expect(anon.status).toBe(401);
        const customer = await api().post('/api/coupons/validate').set(bearer(custAToken))
            .send({ code: 'PUBLIC10', subtotal: 5000 });
        expect(customer.status).toBe(403);
        const limitedStaff = await api().post('/api/coupons/validate').set(bearer(staffToken))
            .send({ code: 'PUBLIC10', subtotal: 5000 });
        expect(limitedStaff.status).toBe(403); // CatalogOnly has no Orders/Coupons permission
    });

    test('POST /api/coupons/validate: staff preview matches the resolver', async () => {
        const res = await api().post('/api/coupons/validate').set(bearer(saToken))
            .send({ code: 'PUBLIC10', subtotal: 5000 });
        expect(res.status).toBe(200);
        expect(res.body.valid).toBe(true);
        expect(res.body.discount).toBe(500);
    });
});

// ── Rule 8: distribution — offers list, welcome grant + exclusivity ─
describe('rule 8: storefront distribution and the welcome coupon', () => {
    let welcomeHolderToken;

    beforeAll(async () => {
        await mkCoupon({ code: 'HIDDEN10', discountType: 'percentage', discountValue: 10, showOnStorefront: false });
        await mkCoupon({
            code: 'WELCOME1', discountType: 'percentage', discountValue: 25,
            isWelcome: true, showOnStorefront: true,
        });
    });

    test('public offers list only flagged, live, non-welcome coupons', async () => {
        const res = await api().get('/api/storefront/offers');
        expect(res.status).toBe(200);
        const codes = res.body.offers.map((o) => o.code);
        expect(codes).toContain('PUBLIC10');
        expect(codes).not.toContain('HIDDEN10');
        expect(codes).not.toContain('WELCOME1'); // welcome is personal, never public
        const pub = res.body.offers.find((o) => o.code === 'PUBLIC10');
        expect(pub.usedCount).toBeUndefined(); // no internals leak
        expect(pub._id).toBeUndefined();
    });

    test('registration grants the welcome coupon to the new customer only', async () => {
        const res = await api().post('/api/storefront/auth/register').send({
            firstName: 'Wel', lastName: 'Come', email: 'wel@test.local', password: seedIds().password,
        });
        expect(res.status).toBe(201);
        expect(res.body.welcomeCoupon?.code).toBe('WELCOME1');
        welcomeHolderToken = res.body.token;
        const holder = await User.findOne({ email: 'wel@test.local' }).lean();
        const welcome = await Coupon.findOne({ code: 'WELCOME1' }).lean();
        expect(String(holder.welcomeCoupon)).toBe(String(welcome._id));

        const mine = await api().get('/api/storefront/me/offers').set(bearer(welcomeHolderToken));
        expect(mine.status).toBe(200);
        expect(mine.body.offers.some((o) => o.code === 'WELCOME1' && o.welcome === true)).toBe(true);
    });

    test('the welcome coupon redeems only for its holder', async () => {
        const holder = await api().post('/api/storefront/orders').set(bearer(welcomeHolderToken))
            .send(guestOrderBody([{ product: seedIds().p1, quantity: 1 }], { couponCode: 'WELCOME1' }));
        expect(holder.status).toBe(201);
        expect(holder.body.discount).toBeCloseTo(1249.75, 2); // 25% of 4,999

        const other = await api().post('/api/storefront/orders').set(bearer(custAToken))
            .send(guestOrderBody([{ product: seedIds().p1, quantity: 1 }], { couponCode: 'WELCOME1' }));
        expect(other.status).toBeGreaterThanOrEqual(400);
        expect(other.body.message).toMatch(/not available for this customer/i);

        const guest = await api().post('/api/storefront/orders')
            .send(guestOrderBody([{ product: seedIds().p1, quantity: 1 }], { couponCode: 'WELCOME1' }));
        expect(guest.status).toBeGreaterThanOrEqual(400);
    });

    test('welcome exclusivity holds on the save path', async () => {
        await mkCoupon({ code: 'WELCOME2', discountType: 'percentage', discountValue: 15, isWelcome: true });
        const w1 = await Coupon.findOne({ code: 'WELCOME1' }).lean();
        const w2 = await Coupon.findOne({ code: 'WELCOME2' }).lean();
        expect(w2.isWelcome).toBe(true);
        expect(w1.isWelcome).toBe(false);
    });

    test('welcome exclusivity holds on the admin update (findOneAndUpdate) path', async () => {
        const w1 = await Coupon.findOne({ code: 'WELCOME1' }).lean();
        const res = await api().put(`/api/coupons/${w1._id}`).set(bearer(saToken))
            .send({ ...w1, isWelcome: true });
        expect(res.status).toBe(200);
        const w2 = await Coupon.findOne({ code: 'WELCOME2' }).lean();
        expect(w2.isWelcome).toBe(false);
    });

    test('welcome exclusivity holds on the updateOne path', async () => {
        const w2 = await Coupon.findOne({ code: 'WELCOME2' }).lean();
        await Coupon.updateOne({ _id: w2._id }, { isWelcome: true });
        const w1 = await Coupon.findOne({ code: 'WELCOME1' }).lean();
        const w2After = await Coupon.findOne({ code: 'WELCOME2' }).lean();
        expect(w2After.isWelcome).toBe(true);
        expect(w1.isWelcome).toBe(false);
    });
});

// ── Rule 9: quote<->order parity + idempotent redemption ───────────
describe('rule 9: quote matches the placed order; double-submit redeems once', () => {
    test('quote discount/shipping/total equal the placed order, percentage coupon', async () => {
        const items = [{ product: seedIds().p1, quantity: 1 }];
        const quote = await api().post('/api/storefront/quote')
            .send({ items, couponCode: 'PUBLIC10', shippingMethodId: 'std', city: 'Lahore', email: 'parity@test.local' });
        expect(quote.status).toBe(200);
        expect(quote.body.discount).toBeCloseTo(499.9, 2);
        expect(quote.body.shippingCost).toBe(250);

        const placed = await api().post('/api/storefront/orders')
            .send(guestBody('parity@test.local', items, { couponCode: 'PUBLIC10' }));
        expect(placed.status).toBe(201);
        expect(placed.body.discount).toBe(quote.body.discount);
        expect(placed.body.shippingCost).toBe(quote.body.shippingCost);
        expect(placed.body.total).toBe(quote.body.total);
    });

    test('quote and order agree on free shipping', async () => {
        const items = [{ product: seedIds().p1, quantity: 1 }];
        const quote = await api().post('/api/storefront/quote')
            .send({ items, couponCode: 'FREESHIP', shippingMethodId: 'std', city: 'Lahore', email: 'parity2@test.local' });
        expect(quote.status).toBe(200);
        expect(quote.body.shippingCost).toBe(0);
        const placed = await api().post('/api/storefront/orders')
            .send(guestBody('parity2@test.local', items, { couponCode: 'FREESHIP' }));
        expect(placed.status).toBe(201);
        expect(placed.body.shippingCost).toBe(0);
        expect(placed.body.total).toBe(quote.body.total);
    });

    test('a repeated submit with the same idempotency key creates one order and one redemption', async () => {
        await mkCoupon({ code: 'IDEM10', discountType: 'percentage', discountValue: 10 });
        const key = 'couponcheck-idem-key-0001';
        const body = guestBody('idem@test.local', [{ product: drinkId, quantity: 1 }], { couponCode: 'IDEM10', idempotencyKey: key });
        const first = await api().post('/api/storefront/orders').send(body);
        expect(first.status).toBe(201);
        const second = await api().post('/api/storefront/orders').send(body);
        expect(second.status).toBe(201);
        expect(second.body.orderNumber).toBe(first.body.orderNumber);
        expect(await usedCount('IDEM10')).toBe(1);
        const coupon = await Coupon.findOne({ code: 'IDEM10' }).lean();
        expect(await Order.countDocuments({ coupon: coupon._id })).toBe(1);
    });
});

// ── Rule 10: admin create/edit/batch + analytics ───────────────────
describe('rule 10: admin surface', () => {
    test('create strips a caller-supplied usedCount; edit updates terms', async () => {
        const created = await api().post('/api/coupons').set(bearer(saToken)).send({
            code: 'ADMINMADE', description: 'Made in test', discountType: 'percentage', discountValue: 5,
            validFrom: '2026-01-01', validUntil: '2027-12-31', isActive: true, usedCount: 99,
        });
        expect(created.status).toBe(201);
        expect(created.body.usedCount || 0).toBe(0);

        const edited = await api().put(`/api/coupons/${created.body._id}`).set(bearer(saToken))
            .send({ ...created.body, discountValue: 7, usedCount: 42 });
        expect(edited.status).toBe(200);
        expect(edited.body.discountValue).toBe(7);
        expect(edited.body.usedCount || 0).toBe(0);
    });

    test('batch activate/deactivate works for SA and is refused without permission', async () => {
        const c = await mkCoupon({ code: 'BATCHME', discountType: 'percentage', discountValue: 10 });
        const id = String(c._id);

        const denied = await api().post('/api/coupons/batch').set(bearer(staffToken))
            .send({ action: 'deactivate', ids: [id] });
        expect(denied.status).toBe(403);

        const off = await api().post('/api/coupons/batch').set(bearer(saToken))
            .send({ action: 'deactivate', ids: [id] });
        expect(off.status).toBe(200);
        expect(off.body.succeeded).toContain(id);
        expect((await Coupon.findById(id).lean()).isActive).toBe(false);

        const on = await api().post('/api/coupons/batch').set(bearer(saToken))
            .send({ action: 'activate', ids: [id] });
        expect(on.status).toBe(200);
        expect((await Coupon.findById(id).lean()).isActive).toBe(true);
    });

    test('coupon analytics redemptions and discount match real orders (delta check)', async () => {
        const get = async () => {
            const res = await api().get('/api/coupons/analytics?range=all').set(bearer(saToken));
            expect(res.status).toBe(200);
            return res.body.kpis;
        };
        await mkCoupon({ code: 'ANALYTIC', discountType: 'fixed', discountValue: 200 });
        const before = await get();
        const placed = await api().post('/api/storefront/orders')
            .send(guestBody('analytic@test.local', [{ product: drinkId, quantity: 2 }], { couponCode: 'ANALYTIC' }));
        expect(placed.status).toBe(201);
        const mid = await get();
        expect(mid.redemptions).toBe(before.redemptions + 1);
        expect(mid.totalDiscount).toBeCloseTo(before.totalDiscount + 200, 2);

        const order = await Order.findById(placed.body._id).lean();
        const cancel = await api().put(`/api/orders/${order._id}`).set(bearer(saToken))
            .send({ ...order, status: 'cancelled' });
        expect(cancel.status).toBe(200);
        const after = await get();
        expect(after.redemptions).toBe(before.redemptions);
        expect(after.totalDiscount).toBeCloseTo(before.totalDiscount, 2);
    });

    test('mongoose import sanity (ids are ObjectIds)', () => {
        expect(mongoose.isValidObjectId(seedIds().p1)).toBe(true);
    });
});
