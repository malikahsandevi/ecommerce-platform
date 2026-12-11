// LOGIC CHECK 2026-12-08 — Orders + Money probes (known-numbers).
// Supplements orders.test.js: order-number format, the stock/coupon
// one-state crossing matrix, COD auto-paid, edit-order snapshot pricing,
// delete-restores-once, dashboard↔reports agreement, activity currency,
// courier auto-book honesty without API credentials.
const mongoose = require('mongoose');
const { api, seedIds, bearer, staffLogin, guestOrderBody } = require('./helpers');

let sa;
beforeAll(async () => { sa = await staffLogin('sa@test.local', seedIds().password); });

const placeGuest = (items, extra) =>
    api().post('/api/storefront/orders').send(guestOrderBody(items, extra));
const setStatus = (id, status) =>
    api().put(`/api/orders/${id}`).set(bearer(sa)).send({ status });
const getOrder = (id) => api().get(`/api/orders/${id}`).set(bearer(sa));
const stockOf = async (id) => {
    const res = await api().get(`/api/products/${id}`).set(bearer(sa));
    return (res.body.product || res.body).stock;
};

// ── Money agreement FIRST (pristine DB in this file) ────────────────
test('dashboard revenue, reports revenue and hand-summed orders AGREE', async () => {
    const o1 = await placeGuest([{ product: seedIds().p1, quantity: 2 }]); // 9998, free ship
    expect(o1.status).toBe(201);
    expect(o1.body.total).toBe(9998);
    await setStatus(o1.body._id, 'delivered');

    const o2 = await placeGuest([{ product: seedIds().p2, quantity: 1 }]); // 5999, free ship
    expect(o2.status).toBe(201);
    expect(o2.body.total).toBe(5999);

    const o3 = await placeGuest([{ product: seedIds().pLast, quantity: 1 }]); // 999 + 250 ship
    expect(o3.status).toBe(201);
    expect(o3.body.total).toBe(1249);
    await setStatus(o3.body._id, 'cancelled');

    const dash = await api().get('/api/dashboard').set(bearer(sa));
    expect(dash.status).toBe(200);
    // Revenue is paid/completed money (docs/REVENUE.md): only the
    // delivered COD order counts — the unpaid pending order (5999)
    // is a booking, not revenue, and the cancelled order is out.
    expect(dash.body.stats.totalRevenue).toBe(9998);
    // Total Orders counts every live order incl. the cancelled one (3) —
    // the dashboard's settled definition; the MONEY is what must agree.
    expect(dash.body.stats.totalOrders).toBe(3);

    const reports = await api().get('/api/reports').set(bearer(sa));
    expect(reports.status).toBe(200);
    expect(reports.body.sales.grossRevenue).toBe(9998);
    expect(reports.body.sales.netRevenue).toBe(9998);
    expect(reports.body.sales.countedOrders).toBe(1);
    expect(reports.body.sales.cancelledOrders).toBe(1);
    expect(reports.body.sales.grossSales).toBe(9998); // no discounts/tax in play
    expect(reports.body.sales.shippingCharged).toBe(0); // both counted orders shipped free

    // Revenue-range (chart feed) for today must carry the same money.
    // Day keys are STORE-timezone days (Asia/Karachi in the seed) — the
    // endpoint's documented contract; a UTC day key would ask about
    // yesterday once Karachi crosses midnight.
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
    const range = await api().get(`/api/dashboard/revenue-range?from=${today}&to=${today}`).set(bearer(sa));
    expect(range.status).toBe(200);
    const todayRow = (range.body.series || []).find((r) => r.day === today || r.date === today) || (range.body.series || [])[0];
    expect(todayRow.revenue).toBe(9998);
});

test('activity entries speak the store currency (Rs), never a hard-coded $', async () => {
    const res = await api().get('/api/activity?limit=100').set(bearer(sa));
    expect(res.status).toBe(200);
    const entries = res.body.activities || res.body.entries || res.body || [];
    const texts = entries.map((e) => e.message || e.description || e.text || '');
    expect(texts.length).toBeGreaterThan(0);
    for (const t of texts) expect(t).not.toMatch(/\$/);
    expect(texts.some((t) => /Rs\s/.test(t))).toBe(true);
});

// ── Order numbers ────────────────────────────────────────────────────
test('order numbers match ORD-YYMMDD-XXXXXX and are unique', async () => {
    const a = await placeGuest([{ product: seedIds().p1, quantity: 1 }]);
    const b = await placeGuest([{ product: seedIds().p1, quantity: 1 }]);
    expect(a.status).toBe(201); expect(b.status).toBe(201);
    expect(a.body.orderNumber).toMatch(/^ORD-\d{6}-[A-Z0-9]{6}$/);
    expect(b.body.orderNumber).toMatch(/^ORD-\d{6}-[A-Z0-9]{6}$/);
    expect(a.body.orderNumber).not.toBe(b.body.orderNumber);
});

// ── One-state crossing matrix ────────────────────────────────────────
test('stock moves exactly on crossings of the cancelled/refunded set', async () => {
    const start = await stockOf(seedIds().p1);
    const o = await placeGuest([{ product: seedIds().p1, quantity: 1 }]);
    expect(o.status).toBe(201);
    const id = o.body._id;
    expect(await stockOf(seedIds().p1)).toBe(start - 1);

    await setStatus(id, 'cancelled');                       // enter set → back
    expect(await stockOf(seedIds().p1)).toBe(start);
    await setStatus(id, 'refunded');                        // inside set → nothing
    expect(await stockOf(seedIds().p1)).toBe(start);
    await setStatus(id, 'pending');                         // leave set → out again
    expect(await stockOf(seedIds().p1)).toBe(start - 1);
    await setStatus(id, 'delivered');                       // live → live → nothing
    expect(await stockOf(seedIds().p1)).toBe(start - 1);
});

test('an out-of-enum status is refused and changes nothing', async () => {
    const o = await placeGuest([{ product: seedIds().p1, quantity: 1 }]);
    const res = await setStatus(o.body._id, 'confirmed');
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    const read = await getOrder(o.body._id);
    expect((read.body.order || read.body).status).toBe('pending');
});

// ── COD auto-paid ────────────────────────────────────────────────────
test('a COD order is marked paid when it is delivered', async () => {
    const o = await placeGuest([{ product: seedIds().p1, quantity: 1 }]);
    expect((o.body.paymentStatus || 'pending')).not.toBe('paid');
    await setStatus(o.body._id, 'delivered');
    const read = await getOrder(o.body._id);
    expect((read.body.order || read.body).paymentStatus).toBe('paid');
});

// ── Edit-order snapshot pricing ──────────────────────────────────────
test('editing an order after a price change keeps the order-time prices', async () => {
    const o = await placeGuest([{ product: seedIds().p1, quantity: 1 }]);
    expect(o.body.items[0].price).toBe(4999);
    const totalBefore = o.body.total;

    const upd = await api().put(`/api/products/${seedIds().p1}`).set(bearer(sa)).send({ price: 5999 });
    expect(upd.status).toBe(200);

    const read = await getOrder(o.body._id);
    const doc = read.body.order || read.body;
    expect(doc.items[0].price).toBe(4999);
    expect(doc.total).toBe(totalBefore);

    // A staff edit (address change) must not reprice the lines either.
    const edit = await api().put(`/api/orders/${o.body._id}`).set(bearer(sa))
        .send({ shippingAddress: { street: '9 Other Road', city: 'Lahore', state: 'Punjab', zipCode: '54000', country: 'Pakistan' } });
    expect(edit.status).toBe(200);
    const after = await getOrder(o.body._id);
    const doc2 = after.body.order || after.body;
    expect(doc2.items[0].price).toBe(4999);
    expect(doc2.total).toBe(totalBefore);

    // restore the seed price for the other probes in this file
    await api().put(`/api/products/${seedIds().p1}`).set(bearer(sa)).send({ price: 4999 });
});

// ── Delete restores exactly once ─────────────────────────────────────
test('deleting an order restores its stock once; a second delete cannot restore again', async () => {
    const start = await stockOf(seedIds().p2);
    const o = await placeGuest([{ product: seedIds().p2, quantity: 2 }]);
    expect(await stockOf(seedIds().p2)).toBe(start - 2);
    const del = await api().delete(`/api/orders/${o.body._id}`).set(bearer(sa));
    expect(del.status).toBeGreaterThanOrEqual(200);
    expect(del.status).toBeLessThan(300);
    expect(await stockOf(seedIds().p2)).toBe(start);
    const del2 = await api().delete(`/api/orders/${o.body._id}`).set(bearer(sa));
    expect(del2.status).toBeGreaterThanOrEqual(400);
    expect(await stockOf(seedIds().p2)).toBe(start);
});

// ── Courier honesty: no credentials → no invented tracking ──────────
test('auto-assign with a credential-less courier invents NO tracking number', async () => {
    const Setting = mongoose.model('Setting');
    await Setting.updateOne({}, {
        $set: {
            'shipping.autoAssignCourier': true,
            'shipping.defaultCourierId': 'probe-courier',
            'shipping.couriers': [{
                id: 'probe-courier', name: 'Probe Courier', isActive: true,
                autoBooking: true, credentials: {},
            }],
        },
    });
    const o = await placeGuest([{ product: seedIds().p1, quantity: 1 }]);
    const res = await setStatus(o.body._id, 'processing');
    expect(res.status).toBe(200);
    const read = await getOrder(o.body._id);
    const doc = read.body.order || read.body;
    expect(doc.trackingNumber || '').toBe('');
    // cleanup: restore seed shipping config
    await Setting.updateOne({}, {
        $set: { 'shipping.autoAssignCourier': false, 'shipping.defaultCourierId': '', 'shipping.couriers': [] },
    });
});
