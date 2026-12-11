// Hardening — refund settlement (double-refund / cap / idempotency).
const mongoose = require('mongoose');
const { api, seedIds, bearer, staffLogin, customerLogin } = require('./helpers');

let sa, amina;
beforeAll(async () => {
    sa = await staffLogin('sa@test.local', seedIds().password);
    amina = await customerLogin('amina@test.local', seedIds().password);
});

const Order = () => mongoose.model('Order');
const Return = () => mongoose.model('Return');

const deliveredOrder = async (items, extra = {}) => {
    const res = await api().post('/api/storefront/orders').set(bearer(amina)).send({
        customer: { firstName: 'Amina', lastName: 'Customer', email: 'amina@test.local', phone: '+92 300 1112223' },
        items,
        shippingAddress: { street: '1 Test Street', city: 'Lahore', state: 'Punjab', zipCode: '54000', country: 'Pakistan' },
        paymentMethod: 'Cash on Delivery', shippingMethodId: 'std',
        ...extra,
    });
    expect(res.status).toBe(201);
    const deliver = await api().put(`/api/orders/${res.body._id}`).set(bearer(sa)).send({ status: 'delivered' });
    expect(deliver.status).toBe(200);
    return res.body;
};

const receivedReturn = async (orderId, quantity = 1) => {
    const create = await api().post(`/api/storefront/me/orders/${orderId}/returns`).set(bearer(amina))
        .send({ items: [{ lineIndex: 0, quantity }], reason: 'Damaged or defective' });
    expect(create.status).toBe(201);
    const rid = create.body._id;
    expect((await api().put(`/api/returns/${rid}/transition`).set(bearer(sa)).send({ action: 'approve' })).status).toBe(200);
    expect((await api().put(`/api/returns/${rid}/transition`).set(bearer(sa)).send({ action: 'received' })).status).toBe(200);
    return rid;
};

const complete = (rid, body = {}) =>
    api().put(`/api/returns/${rid}/transition`).set(bearer(sa)).send({ action: 'complete', ...body });

test('concurrent completions settle exactly once', async () => {
    const order = await deliveredOrder([{ product: seedIds().p2, quantity: 1 }]);
    const rid = await receivedReturn(order._id);
    const results = await Promise.all([complete(rid), complete(rid), complete(rid)]);
    expect(results.some((r) => r.status === 200)).toBe(true);
    const doc = await Order().findById(order._id).lean();
    expect(doc.returnsRefundedTotal).toBe(5999);
    const ret = await Return().findById(rid).lean();
    expect(ret.status).toBe('completed');
    expect(ret.refundAmount).toBe(5999);
    expect(ret.refundSettlementKey).toBe(`return:${rid}`);
    expect(ret.history.filter((h) => h.status === 'completed')).toHaveLength(1);
    // Sequential replay is idempotent too.
    const replay = await complete(rid);
    expect(replay.status).toBe(200);
    expect((await Order().findById(order._id).lean()).returnsRefundedTotal).toBe(5999);
});

test('refund is capped at the amount actually paid after a coupon discount', async () => {
    const order = await deliveredOrder(
        [{ product: seedIds().p2, quantity: 1 }],
        { couponCode: 'PUBLIC10' },
    );
    expect(order.total).toBeCloseTo(5399.1, 2);
    const rid = await receivedReturn(order._id);
    const res = await complete(rid);
    expect(res.status).toBe(200);
    expect(res.body.refundAmount).toBeCloseTo(5399.1, 2);
    const doc = await Order().findById(order._id).lean();
    expect(doc.returnsRefundedTotal).toBeCloseTo(5399.1, 2);
    expect(doc.paymentStatus).toBe('refunded');
});

test('a prior partial refund shrinks the next settlement to the remainder', async () => {
    const order = await deliveredOrder([{ product: seedIds().p2, quantity: 1 }]);
    await Order().updateOne({ _id: order._id }, { $set: { returnsRefundedTotal: 5899 } });
    const rid = await receivedReturn(order._id);
    const res = await complete(rid);
    expect(res.status).toBe(200);
    expect(res.body.refundAmount).toBe(100);
    expect((await Order().findById(order._id).lean()).returnsRefundedTotal).toBe(5999);
});

test('an already fully refunded order settles a return at zero', async () => {
    const order = await deliveredOrder([{ product: seedIds().p2, quantity: 1 }]);
    await Order().updateOne(
        { _id: order._id },
        { $set: { refundStatus: 'succeeded', refundAmount: 5999, refundId: 're_test_full', paymentStatus: 'refunded' } },
    );
    const rid = await receivedReturn(order._id);
    const res = await complete(rid);
    expect(res.status).toBe(200);
    expect(res.body.refundAmount).toBe(0);
    expect((await Order().findById(order._id).lean()).returnsRefundedTotal || 0).toBe(0);
});

test('concurrent return requests cannot both claim the last unit', async () => {
    const order = await deliveredOrder([{ product: seedIds().p1, quantity: 1 }]);
    const attempt = () => api().post(`/api/storefront/me/orders/${order._id}/returns`).set(bearer(amina))
        .send({ items: [{ lineIndex: 0, quantity: 1 }], reason: 'Changed my mind' });
    const results = await Promise.all([attempt(), attempt()]);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 400)).toHaveLength(1);
    expect(await Return().countDocuments({ order: order._id })).toBe(1);
});

test('approve and customer-cancel racing produce exactly one winner', async () => {
    const order = await deliveredOrder([{ product: seedIds().p1, quantity: 1 }]);
    const create = await api().post(`/api/storefront/me/orders/${order._id}/returns`).set(bearer(amina))
        .send({ items: [{ lineIndex: 0, quantity: 1 }], reason: 'Other' });
    const rid = create.body._id;
    const results = await Promise.all([
        api().put(`/api/returns/${rid}/transition`).set(bearer(sa)).send({ action: 'approve' }),
        api().post(`/api/storefront/me/returns/${rid}/cancel`).set(bearer(amina)).send({}),
    ]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    const ret = await Return().findById(rid).lean();
    expect(['approved', 'cancelled']).toContain(ret.status);
    expect(ret.history).toHaveLength(2); // requested + exactly one decision
});
