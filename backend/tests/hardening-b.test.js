// Hardening round B: integration execute gate, permission shaping,
// serializer/mass-assignment allowlists, slug reservation, TOTP
// replay, media claim ownership, import SSRF, backup completeness,
// job double-run lock, cart/wishlist draft leak.
const { api, seedIds, bearer, staffLogin, customerLogin, ADDRESS } = require('./helpers');
const User = require('../models/User');
const Product = require('../models/Product');
const Category = require('../models/Category');
const Brand = require('../models/Brand');
const Order = require('../models/Order');
const NewsletterSubscriber = require('../models/NewsletterSubscriber');
const RolePermission = require('../models/RolePermission');
const { invalidatePermissionCache } = require('../utils/permissions');

let sa;
let staff; // CatalogOnly: Products view/create/edit only
beforeAll(async () => {
    sa = await staffLogin(seedIds().saEmail, seedIds().password);
    staff = await staffLogin(seedIds().staffEmail, seedIds().password);
});

const unlock = async (token) => {
    const res = await api().post('/api/settings/verify-password')
        .set(bearer(token)).send({ password: seedIds().password });
    return res.body.unlockToken;
};

describe('1. integration execute gate', () => {
    test('non-Super-Admin cannot execute, even with Settings edit', async () => {
        // Give CatalogOnly Settings edit+view so only the SA gate stops it.
        await RolePermission.updateOne({ key: 'matrix' }, {
            $set: { 'matrix.CatalogOnly.Settings': { view: true, edit: true } },
        });
        invalidatePermissionCache();
        const token = await unlock(staff);
        const res = await api().post('/api/settings/execute')
            .set(bearer(staff)).set('x-settings-unlock', token)
            .send({ serviceSlug: 'nope', endpointName: 'x' });
        expect(res.status).toBe(403);
        expect(res.body.message).toMatch(/Super Admin/);
    });

    test('Super Admin without the Settings unlock cannot execute', async () => {
        const res = await api().post('/api/settings/execute')
            .set(bearer(sa))
            .send({ serviceSlug: 'nope', endpointName: 'x' });
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('SETTINGS_LOCKED');
    });

    test('Super Admin with unlock passes the gate (404 for unknown entry)', async () => {
        const token = await unlock(sa);
        const res = await api().post('/api/settings/execute')
            .set(bearer(sa)).set('x-settings-unlock', token)
            .send({ serviceSlug: 'nope', endpointName: 'x' });
        expect(res.status).toBe(404);
    });
});

describe('2. permission shaping + allowlists', () => {
    test('notifications only carry modules the caller may view', async () => {
        await Product.updateOne({ _id: seedIds().p1 }, { $set: { stock: 0 } });
        await Order.create({
            orderNumber: 'ORD-HARDB-1', user: seedIds().custA,
            items: [{ product: seedIds().p2, name: 'Oil', price: 10, quantity: 1 }],
            subtotal: 10, total: 10, shippingAddress: ADDRESS, billingAddress: ADDRESS,
            paymentMethod: 'cod', status: 'pending',
        });
        const res = await api().get('/api/notifications').set(bearer(staff));
        expect(res.status).toBe(200);
        const types = res.body.notifications.map((n) => n.type);
        expect(types).toContain('stock_out'); // Products view held
        expect(types).not.toContain('order_new'); // no Orders view
        expect(res.body.inbox).toEqual([]); // no Reviews/Customers view
        expect(res.body.pendingReviews).toBe(0);
        await Product.updateOne({ _id: seedIds().p1 }, { $set: { stock: 20 } });
    });

    test('newsletter subscribers require Customers view', async () => {
        await NewsletterSubscriber.create({ email: 'sub@test.local', active: true });
        const denied = await api().get('/api/storefront/newsletter/subscribers').set(bearer(staff));
        expect(denied.status).toBe(403);
        const ok = await api().get('/api/storefront/newsletter/subscribers').set(bearer(sa));
        expect(ok.status).toBe(200);
        expect(ok.body.subscribers.map((s) => s.email)).toContain('sub@test.local');
    });

    test('dashboard figures are shaped by module permission', async () => {
        await RolePermission.updateOne({ key: 'matrix' }, {
            $set: { 'matrix.CatalogOnly.Dashboard': { view: true } },
        });
        invalidatePermissionCache();
        const res = await api().get('/api/dashboard').set(bearer(staff));
        expect(res.status).toBe(200);
        expect(res.body.stats.totalRevenue).toBe(0);
        expect(res.body.stats.totalOrders).toBe(0);
        expect(res.body.stats.totalCustomers).toBe(0);
        expect(res.body.stats.totalProducts).toBeGreaterThan(0); // Products held
        expect(res.body.recentOrders).toEqual([]);
        expect(res.body.newestCustomers).toEqual([]);
        expect(res.body.activityLogs).toEqual([]);
        expect(res.body.revenueSeries.every((r) => r.revenue === 0 && r.orders === 0)).toBe(true);
        const range = await api().get('/api/dashboard/revenue-range?from=2026-01-01&to=2026-01-02').set(bearer(staff));
        expect(range.body.series.every((r) => r.revenue === 0 && r.orders === 0)).toBe(true);
    });

    test('user serializer is an allowlist', async () => {
        await User.updateOne({ _id: seedIds().custA }, {
            $set: { tokenVersion: 7, savedCards: [{ brand: 'visa', last4: '4242' }] },
        });
        const res = await api().get(`/api/users/${seedIds().custA}`).set(bearer(sa));
        expect(res.status).toBe(200);
        expect(res.body.email).toBe(seedIds().custAEmail);
        for (const field of ['password', 'twoFactorSecret', 'twoFactorRecoveryCodes',
            'passwordResetTokenHash', 'tokenVersion', 'savedCards', 'permissions',
            'welcomeCoupon', 'deletedAt', 'deletedBy']) {
            expect(res.body).not.toHaveProperty(field);
        }
        const list = await api().get('/api/users').set(bearer(sa));
        for (const row of list.body) {
            expect(row).not.toHaveProperty('tokenVersion');
            expect(row).not.toHaveProperty('savedCards');
        }
    });

    test('generic CRUD drops server-owned fields', async () => {
        const res = await api().post('/api/brands').set(bearer(sa)).send({
            name: 'HardB Brand', slug: 'hardb-brand', isActive: true,
            code: 'HACKED', previousSlugs: ['stolen'], createdAt: '2000-01-01',
            deletedAt: new Date(), usageCount: 99,
        });
        expect(res.status).toBe(201);
        expect(res.body.code).not.toBe('HACKED');
        expect(res.body.previousSlugs || []).not.toContain('stolen');
        expect(res.body.deletedAt).toBeFalsy();
        const upd = await api().put(`/api/brands/${res.body._id}`).set(bearer(sa)).send({
            name: 'HardB Brand 2', code: 'HACKED', previousSlugs: ['stolen2'],
        });
        expect(upd.status).toBe(200);
        expect(upd.body.code).not.toBe('HACKED');
        expect(upd.body.previousSlugs || []).not.toContain('stolen2');
    });

    test('order create drops settlement/server fields', async () => {
        const res = await api().post('/api/orders').set(bearer(sa)).send({
            user: seedIds().custA,
            items: [{ product: seedIds().p2, quantity: 1, price: 1, refundAmount: 5 }],
            shippingAddress: ADDRESS, billingAddress: ADDRESS,
            paymentMethod: 'cod', paymentStatus: 'pending', status: 'pending',
            paymentId: 'pay_hacked', paymentDate: new Date(), refundId: 're_hacked',
            refundAmount: 999, currency: 'USD', code: 'HACKED',
            deliveredAt: new Date(), tax: -50, total: 1, subtotal: 1, discount: 500,
        });
        expect(res.status).toBe(201);
        expect(res.body.paymentId).toBeFalsy();
        expect(res.body.refundId).toBeFalsy();
        expect(res.body.refundAmount).toBeFalsy();
        expect(res.body.currency).toBe('PKR');
        expect(res.body.code).not.toBe('HACKED');
        expect(res.body.deliveredAt).toBeFalsy();
        expect(res.body.tax).toBe(0);
        expect(res.body.discount).toBe(0);
        expect(res.body.subtotal).toBe(5999);
    });
});
