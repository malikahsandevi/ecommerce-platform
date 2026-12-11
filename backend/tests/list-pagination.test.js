// Server-side pagination for the dedicated returns / activity / trash
// lists: `page` opts into a paged answer with total meta; without it
// every list keeps its exact legacy shape (returns { returns },
// activity { entries, total, ... }, trash a bare array).
const { api, seedIds, bearer, staffLogin } = require('./helpers');
const mongoose = require('mongoose');
const Return = require('../models/Return');
const { ActivityLog } = require('../models');

const PW = () => seedIds().password;
let sa;
beforeAll(async () => {
    sa = await staffLogin('sa@test.local', PW());
    const ids = seedIds();
    for (let i = 1; i <= 3; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await Return.create({
            order: new mongoose.Types.ObjectId(),
            orderNumber: `ORD-PAGE-${i}`,
            user: ids.custA,
            items: [{ lineIndex: 0, product: new mongoose.Types.ObjectId(), name: 'Probe', price: 10, quantity: 1 }],
            reason: 'Other',
            refundAmount: 10,
        });
        // eslint-disable-next-line no-await-in-loop
        await ActivityLog.create({ type: 'CREATE', description: `Pagination probe ${i}`, module: 'Products' });
    }
    // Two trashed products for the trash list.
    for (let i = 1; i <= 2; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        const created = await api().post('/api/products').set(bearer(sa)).send({
            name: `Trash Page Probe ${i}`, sku: `TRASH-PAGE-${i}`, description: 'Probe.',
            category: ids.category, brand: ids.brand, price: 100, stock: 1, status: 'published',
        });
        const id = created.body._id || created.body.product?._id;
        // eslint-disable-next-line no-await-in-loop
        await api().delete(`/api/products/${id}`).set(bearer(sa));
    }
});

const unlock = async () => {
    const res = await api().post('/api/settings/verify-password').set(bearer(sa)).send({ password: PW() });
    expect(res.status).toBe(200);
    return res.body.unlockToken;
};

test('returns: legacy shape without page, paged meta with page', async () => {
    const legacy = await api().get('/api/returns').set(bearer(sa));
    expect(legacy.status).toBe(200);
    expect(Array.isArray(legacy.body.returns)).toBe(true);
    expect(legacy.body.total).toBeUndefined();
    expect(legacy.body.returns.length).toBeGreaterThanOrEqual(3);

    const page1 = await api().get('/api/returns?page=1&pageSize=2').set(bearer(sa));
    expect(page1.status).toBe(200);
    expect(page1.body.returns).toHaveLength(2);
    expect(page1.body.page).toBe(1);
    expect(page1.body.pageSize).toBe(2);
    expect(page1.body.total).toBe(legacy.body.returns.length);
    expect(page1.body.totalPages).toBe(Math.ceil(page1.body.total / 2));

    const page2 = await api().get('/api/returns?page=2&pageSize=2').set(bearer(sa));
    const ids1 = page1.body.returns.map((r) => r._id);
    expect(page2.body.returns.every((r) => !ids1.includes(r._id))).toBe(true);
});

test('activity: legacy shape without page, paged meta with page', async () => {
    const legacy = await api().get('/api/activity?search=Pagination probe').set(bearer(sa));
    expect(legacy.status).toBe(200);
    expect(legacy.body.entries.length).toBeGreaterThanOrEqual(3);
    expect(legacy.body.total).toBe(legacy.body.entries.length);
    expect(legacy.body.page).toBeUndefined();

    const paged = await api().get('/api/activity?search=Pagination probe&page=2&pageSize=2').set(bearer(sa));
    expect(paged.status).toBe(200);
    expect(paged.body.total).toBe(legacy.body.total);
    expect(paged.body.page).toBe(2);
    expect(paged.body.pageSize).toBe(2);
    expect(paged.body.entries.length).toBe(paged.body.total - 2);
    expect(Array.isArray(paged.body.modules)).toBe(true);
});

test('trash: bare array without page, paged envelope with page', async () => {
    const token = await unlock();
    const legacy = await api().get('/api/trash?module=products').set(bearer(sa)).set('x-settings-unlock', token);
    expect(legacy.status).toBe(200);
    expect(Array.isArray(legacy.body)).toBe(true);
    expect(legacy.body.length).toBeGreaterThanOrEqual(2);

    const paged = await api().get('/api/trash?module=products&page=1&pageSize=1').set(bearer(sa)).set('x-settings-unlock', token);
    expect(paged.status).toBe(200);
    expect(paged.body.items).toHaveLength(1);
    expect(paged.body.total).toBe(legacy.body.length);
    expect(paged.body.totalPages).toBe(legacy.body.length);
    expect(paged.body.items[0].id).toBe(legacy.body[0].id);
});
