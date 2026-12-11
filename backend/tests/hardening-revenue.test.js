// Hardening — one paid/completed net-revenue definition everywhere.
const mongoose = require('mongoose');
const { api, seedIds, bearer, staffLogin, guestOrderBody } = require('./helpers');
const { isRevenueOrder, netRevenueOf } = require('../utils/revenue');

let sa;
beforeAll(async () => { sa = await staffLogin('sa@test.local', seedIds().password); });

test('definition: paid or delivered counts, unpaid bookings and refunded do not', () => {
    expect(isRevenueOrder({ status: 'pending', paymentStatus: 'pending', total: 100 })).toBe(false);
    expect(isRevenueOrder({ status: 'shipped', paymentStatus: 'pending', total: 100 })).toBe(false);
    expect(isRevenueOrder({ status: 'pending', paymentStatus: 'paid', total: 100 })).toBe(true);
    expect(isRevenueOrder({ status: 'delivered', paymentStatus: 'pending', total: 100 })).toBe(true);
    expect(isRevenueOrder({ status: 'cancelled', paymentStatus: 'paid', total: 100 })).toBe(false);
    expect(isRevenueOrder({ status: 'refunded', paymentStatus: 'refunded', total: 100 })).toBe(false);
    // Net of a partial return refund; gateway/return double-record
    // of the same money is never subtracted twice.
    expect(netRevenueOf({
        status: 'delivered', paymentStatus: 'paid', total: 1000, returnsRefundedTotal: 250,
    })).toBe(750);
    expect(netRevenueOf({
        status: 'delivered', paymentStatus: 'paid', total: 1000,
        returnsRefundedTotal: 250, refundStatus: 'succeeded', refundAmount: 250,
    })).toBe(750);
});

test('dashboard, analytics and reports agree on paid/completed net revenue', async () => {
    const place = async (items) => {
        const res = await api().post('/api/storefront/orders').send(guestOrderBody(items));
        expect(res.status).toBe(201);
        return res.body;
    };
    const Order = mongoose.model('Order');

    // Delivered COD (auto-paid): 9998 counts.
    const delivered = await place([{ product: seedIds().p1, quantity: 2 }]);
    await api().put(`/api/orders/${delivered._id}`).set(bearer(sa)).send({ status: 'delivered' });

    // Unpaid pending: 5999 does not count.
    await place([{ product: seedIds().p2, quantity: 1 }]);

    // Paid but not delivered: 4999 + 250 shipping counts.
    const paid = await place([{ product: seedIds().p1, quantity: 1 }]);
    await Order.updateOne({ _id: paid._id }, { $set: { paymentStatus: 'paid' } });

    // Delivered with a 1000 partial return refund: 5999 − 1000 counts.
    const partial = await place([{ product: seedIds().p2, quantity: 1 }]);
    await api().put(`/api/orders/${partial._id}`).set(bearer(sa)).send({ status: 'delivered' });
    await Order.updateOne({ _id: partial._id }, { $set: { returnsRefundedTotal: 1000 } });

    // Fully refunded: contributes 0, never a double subtraction.
    const refunded = await place([{ product: seedIds().p1, quantity: 1 }]);
    await Order.updateOne(
        { _id: refunded._id },
        { $set: { status: 'refunded', paymentStatus: 'refunded', refundStatus: 'succeeded', refundAmount: 4999 } },
    );

    const expectedNet = 9998 + 5249 + 4999; // delivered + paid(+shipping) + (5999−1000)
    const dash = await api().get('/api/dashboard').set(bearer(sa));
    expect(dash.status).toBe(200);
    expect(dash.body.stats.totalRevenue).toBe(expectedNet);

    const analytics = await api().get('/api/orders/analytics?range=all').set(bearer(sa));
    expect(analytics.status).toBe(200);
    expect(analytics.body.kpis.totalRevenue).toBe(expectedNet);

    const reports = await api().get('/api/reports').set(bearer(sa));
    expect(reports.status).toBe(200);
    expect(reports.body.sales.netRevenue).toBe(expectedNet);
    expect(reports.body.sales.grossRevenue).toBe(expectedNet + 1000);
    expect(reports.body.sales.refunds.total).toBe(1000);
    expect(reports.body.sales.countedOrders).toBe(3);
});
