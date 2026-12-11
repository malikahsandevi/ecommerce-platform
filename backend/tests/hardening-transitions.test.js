// Hardening — order lifecycle transition matrix (all paths).
const mongoose = require('mongoose');
const { api, seedIds, bearer, staffLogin, guestOrderBody } = require('./helpers');
const { canTransitionOrder, canTransitionPayment } = require('../utils/orderTransitions');

let sa;
beforeAll(async () => { sa = await staffLogin('sa@test.local', seedIds().password); });

const place = async () => {
    const res = await api().post('/api/storefront/orders')
        .send(guestOrderBody([{ product: seedIds().p1, quantity: 1 }]));
    expect(res.status).toBe(201);
    return res.body._id;
};
const setStatus = (id, status) => api().put(`/api/orders/${id}`).set(bearer(sa)).send({ status });
const statusOf = async (id) => (await mongoose.model('Order').findById(id).lean()).status;

test('matrix shape: forward jumps allowed, backward and terminal jumps refused', () => {
    expect(canTransitionOrder('pending', 'delivered')).toBe(true);
    expect(canTransitionOrder('pending', 'processing')).toBe(true);
    expect(canTransitionOrder('shipped', 'delivered')).toBe(true);
    expect(canTransitionOrder('shipped', 'pending')).toBe(false);
    expect(canTransitionOrder('processing', 'pending')).toBe(false);
    expect(canTransitionOrder('delivered', 'cancelled')).toBe(false);
    expect(canTransitionOrder('delivered', 'pending')).toBe(false);
    expect(canTransitionOrder('delivered', 'refunded')).toBe(true);
    expect(canTransitionOrder('cancelled', 'pending')).toBe(true);
    expect(canTransitionOrder('cancelled', 'delivered')).toBe(false);
    expect(canTransitionOrder('refunded', 'pending')).toBe(true);
    expect(canTransitionOrder('refunded', 'shipped')).toBe(false);
    expect(canTransitionOrder('pending', 'pending')).toBe(true);
    expect(canTransitionPayment('pending', 'refunded')).toBe(false);
    expect(canTransitionPayment('paid', 'refunded')).toBe(true);
    expect(canTransitionPayment('refunded', 'paid')).toBe(true);
    expect(canTransitionPayment('refunded', 'pending')).toBe(false);
});

test('invalid jumps are rejected server-side and change nothing', async () => {
    const id = await place();
    expect((await setStatus(id, 'delivered')).status).toBe(200);
    for (const target of ['cancelled', 'pending', 'processing', 'shipped']) {
        const res = await setStatus(id, target);
        expect(res.status).toBe(400);
        expect(await statusOf(id)).toBe('delivered');
    }
    expect((await setStatus(id, 'refunded')).status).toBe(200);
    const jump = await setStatus(id, 'delivered');
    expect(jump.status).toBe(400);
    expect(await statusOf(id)).toBe('refunded');
    // Reopen lands on pending, then fulfilment runs forward again.
    expect((await setStatus(id, 'pending')).status).toBe(200);
    expect((await setStatus(id, 'processing')).status).toBe(200);
    const back = await setStatus(id, 'pending');
    expect(back.status).toBe(400);
    expect(await statusOf(id)).toBe('processing');
});

test('batch status moves obey the same matrix per item', async () => {
    const id = await place();
    expect((await setStatus(id, 'delivered')).status).toBe(200);
    const res = await api().post('/api/orders/batch').set(bearer(sa))
        .send({ action: 'status', ids: [id], status: 'cancelled' });
    expect(res.status).toBe(200);
    expect(res.body.succeeded || []).not.toContain(id);
    expect((res.body.failed || []).length).toBe(1);
    expect(await statusOf(id)).toBe('delivered');
});

test('invalid payment jumps are rejected', async () => {
    const id = await place();
    const res = await api().put(`/api/orders/${id}`).set(bearer(sa))
        .send({ paymentStatus: 'refunded' });
    expect(res.status).toBe(400);
    const doc = await mongoose.model('Order').findById(id).lean();
    expect(doc.paymentStatus).toBe('pending');
});
