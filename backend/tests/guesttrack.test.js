// Guest order tracking: correct details reveal the order; wrong details
// get the IDENTICAL generic 404 (no existence leak); the endpoint is
// rate-limited (10/min/IP) and eventually answers 429.
// NOTE: the rate-limit test runs LAST in this file on purpose — the
// limiter bucket is per-process and shared by this file's requests.
const { api, seedIds, guestOrderBody } = require('./helpers');

let orderNumber;
const EMAIL = 'guest@test.local';

beforeAll(async () => {
    const placed = await api().post('/api/storefront/orders')
        .send(guestOrderBody([{ product: seedIds().p2, quantity: 1 }]));
    expect(placed.status).toBe(201);
    orderNumber = placed.body.orderNumber;
});

test('correct order number + email shows the order status', async () => {
    const res = await api().post('/api/storefront/track-guest').send({ orderNumber, email: EMAIL });
    expect(res.status).toBe(200);
    expect(res.body.orderNumber).toBe(orderNumber);
    expect(res.body.status).toBeTruthy();
    expect(res.body.total).toBe(5999);
});

test('wrong email gets the identical generic 404 as a nonexistent order', async () => {
    const wrongEmail = await api().post('/api/storefront/track-guest')
        .send({ orderNumber, email: 'stranger@test.local' });
    const noOrder = await api().post('/api/storefront/track-guest')
        .send({ orderNumber: 'ORD-000000-XXXX', email: EMAIL });
    expect(wrongEmail.status).toBe(404);
    expect(noOrder.status).toBe(404);
    expect(wrongEmail.body).toEqual(noOrder.body);
    expect(wrongEmail.body.message).toBe('No order matches those details.');
});

test('rate limit: hammering track-guest eventually returns 429', async () => {
    let saw429 = false;
    // 3 requests already spent in this file; the cap is 10/min/IP.
    for (let i = 0; i < 15 && !saw429; i += 1) {
        const res = await api().post('/api/storefront/track-guest')
            .send({ orderNumber, email: EMAIL });
        if (res.status === 429) saw429 = true;
    }
    expect(saw429).toBe(true);
});
