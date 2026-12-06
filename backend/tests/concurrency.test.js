// Concurrency: parallel guest orders racing for the LAST unit of a
// stock=1 product. Exactly one may succeed, stock must end at exactly
// 0 and never go negative, and exactly one order may exist for it.
const { api, seedIds, guestOrderBody } = require('./helpers');
const Product = require('../models/Product');
const Order = require('../models/Order');

test('10 parallel orders for stock=1 -> exactly 1 success, stock 0, never negative', async () => {
    const attempts = await Promise.all(
        Array.from({ length: 10 }, (_, i) => api().post('/api/storefront/orders')
            .send(guestOrderBody(
                [{ product: seedIds().pLast, quantity: 1 }],
                { customer: { firstName: 'Racer', lastName: `${i}`, email: `racer${i}@test.local`, phone: '+92 300 0000000' } },
            ))),
    );
    const successes = attempts.filter((r) => r.status === 201);
    const failures = attempts.filter((r) => r.status >= 400 && r.status < 500);
    expect(successes.length).toBe(1);
    expect(failures.length).toBe(9);
    const doc = await Product.findById(seedIds().pLast).lean();
    expect(doc.stock).toBe(0);
    const orders = await Order.find({ 'items.product': seedIds().pLast }).lean();
    expect(orders.length).toBe(1);
});
