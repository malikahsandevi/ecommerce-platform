// LOGIC CHECK 2026-12-08 — Exports + Returns probes.
// Excel export rows match the orders on screen; the returns flow
// restocks exactly once on Mark Received and refuses a repeat; the
// 14-day return window is enforced from the delivery date.
const mongoose = require('mongoose');
const ExcelJS = require('exceljs');
const { api, seedIds, bearer, staffLogin, customerLogin } = require('./helpers');

const PW = () => seedIds().password;
let sa, amina;
beforeAll(async () => {
    sa = await staffLogin('sa@test.local', PW());
    amina = await customerLogin('amina@test.local', PW());
});

const customerOrder = async (items) => {
    const res = await api().post('/api/storefront/orders').set(bearer(amina)).send({
        customer: { firstName: 'Amina', lastName: 'Customer', email: 'amina@test.local', phone: '+92 300 1112223' },
        items,
        shippingAddress: { street: '1 Test Street', city: 'Lahore', state: 'Punjab', zipCode: '54000', country: 'Pakistan' },
        paymentMethod: 'Cash on Delivery', shippingMethodId: 'std',
    });
    expect(res.status).toBe(201);
    return res.body;
};
const stockOf = async (id) => {
    const res = await api().get(`/api/products/${id}`).set(bearer(sa));
    return (res.body.product || res.body).stock;
};

test('orders Excel export carries exactly the orders the list shows', async () => {
    await customerOrder([{ product: seedIds().p1, quantity: 1 }]);
    await customerOrder([{ product: seedIds().p2, quantity: 1 }]);

    const list = await api().get('/api/orders?limit=100').set(bearer(sa));
    const rows = list.body.orders || list.body || [];
    expect(rows.length).toBe(2);

    const exp = await api().get('/api/export/orders').set(bearer(sa)).buffer(true)
        .parse((res, cb) => { const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks))); });
    expect(exp.status).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(exp.body);
    const ws = wb.worksheets[0];
    // One header row + one row per order.
    expect(ws.rowCount).toBe(1 + rows.length);
    const flat = JSON.stringify(ws.getSheetValues());
    for (const o of rows) expect(flat).toContain(o.orderNumber);
});

test('returns: received restocks exactly once; a repeat Mark Received is refused', async () => {
    const order = await customerOrder([{ product: seedIds().p2, quantity: 1 }]);
    await api().put(`/api/orders/${order._id}`).set(bearer(sa)).send({ status: 'delivered' });
    const afterSale = await stockOf(seedIds().p2);

    const create = await api().post(`/api/storefront/me/orders/${order._id}/returns`).set(bearer(amina))
        .send({ items: [{ lineIndex: 0, quantity: 1 }], reason: 'Damaged or defective' });
    expect(create.status).toBe(201);
    const ret = create.body.return || create.body;
    const rid = ret._id || ret.id;

    const approve = await api().put(`/api/returns/${rid}/transition`).set(bearer(sa)).send({ action: 'approve' });
    expect(approve.status).toBe(200);
    const receive = await api().put(`/api/returns/${rid}/transition`).set(bearer(sa)).send({ action: 'received' });
    expect(receive.status).toBe(200);
    expect(await stockOf(seedIds().p2)).toBe(afterSale + 1); // unit back on the shelf

    const again = await api().put(`/api/returns/${rid}/transition`).set(bearer(sa)).send({ action: 'received' });
    expect(again.status).toBeGreaterThanOrEqual(400); // no double restock
    expect(await stockOf(seedIds().p2)).toBe(afterSale + 1);
});

test('a return requested after the 14-day window is refused', async () => {
    const order = await customerOrder([{ product: seedIds().p1, quantity: 1 }]);
    await api().put(`/api/orders/${order._id}`).set(bearer(sa)).send({ status: 'delivered' });
    // Backdate the delivery by 20 days (seed setting: returnWindowDays 14).
    await mongoose.model('Order').updateOne(
        { _id: order._id },
        { $set: { deliveredAt: new Date(Date.now() - 20 * 24 * 3600 * 1000) } },
    );
    const create = await api().post(`/api/storefront/me/orders/${order._id}/returns`).set(bearer(amina))
        .send({ items: [{ lineIndex: 0, quantity: 1 }], reason: 'Damaged or defective' });
    expect(create.status).toBeGreaterThanOrEqual(400);
    expect(create.status).toBeLessThan(500);
});
