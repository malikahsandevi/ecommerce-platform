// Validation: malformed input across the public + staff surface must
// answer 4xx JSON with a message — never a 500, never HTML.
const { api, seedIds, bearer, staffLogin, guestOrderBody, ADDRESS } = require('./helpers');

let saToken;
beforeAll(async () => { saToken = await staffLogin(seedIds().saEmail, seedIds().password); });

const expectClean4xx = (res) => {
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(res.body).toBeTruthy();
    expect(typeof res.body.message).toBe('string');
};

describe('order placement validation', () => {
    test('missing shipping address fields -> 4xx', async () => {
        const res = await api().post('/api/storefront/orders').send({
            customer: { firstName: 'G', email: 'g@test.local' },
            shippingAddress: { street: 'Only street' },
            items: [{ product: seedIds().p1, quantity: 1 }],
        });
        expectClean4xx(res);
    });

    test('empty items array -> 4xx', async () => {
        const res = await api().post('/api/storefront/orders')
            .send(guestOrderBody([]));
        expectClean4xx(res);
    });

    test('negative quantity -> 4xx', async () => {
        const res = await api().post('/api/storefront/orders')
            .send(guestOrderBody([{ product: seedIds().p1, quantity: -3 }]));
        expectClean4xx(res);
    });

    test('zero quantity -> 4xx', async () => {
        const res = await api().post('/api/storefront/orders')
            .send(guestOrderBody([{ product: seedIds().p1, quantity: 0 }]));
        expectClean4xx(res);
    });

    test('nonexistent product id -> 4xx', async () => {
        const res = await api().post('/api/storefront/orders')
            .send(guestOrderBody([{ product: '64b64c2f4f4f4f4f4f4f4f4f', quantity: 1 }]));
        expectClean4xx(res);
    });

    test('garbage product id (bad type) -> 4xx, no 500', async () => {
        const res = await api().post('/api/storefront/orders')
            .send(guestOrderBody([{ product: { evil: true }, quantity: 1 }]));
        expectClean4xx(res);
    });

    test('missing guest name/email -> 4xx', async () => {
        const res = await api().post('/api/storefront/orders').send({
            shippingAddress: ADDRESS,
            items: [{ product: seedIds().p1, quantity: 1 }],
        });
        expectClean4xx(res);
    });
});

describe('auth validation', () => {
    test('register with missing fields -> 4xx', async () => {
        const res = await api().post('/api/storefront/auth/register').send({ email: 'x@test.local' });
        expectClean4xx(res);
    });

    test('register with a malformed email -> 4xx', async () => {
        const res = await api().post('/api/storefront/auth/register').send({
            firstName: 'Bad', email: 'not-an-email', password: 'Secret123!',
        });
        expectClean4xx(res);
    });

    test('register with a short password -> 4xx', async () => {
        const res = await api().post('/api/storefront/auth/register').send({
            firstName: 'Short', email: 'short@test.local', password: '123',
        });
        expectClean4xx(res);
    });

    test('login with missing password -> 4xx', async () => {
        const res = await api().post('/api/storefront/auth/login').send({ email: 'x@test.local' });
        expectClean4xx(res);
    });
});

describe('staff product validation', () => {
    test('create product with missing name/price -> 4xx JSON, no 500', async () => {
        const res = await api().post('/api/products').set(bearer(saToken)).send({ sku: 'TST-BAD' });
        expectClean4xx(res);
    });

    test('create product with a negative price -> 4xx JSON, no 500', async () => {
        const res = await api().post('/api/products').set(bearer(saToken)).send({
            name: 'Negative Price', sku: 'TST-NEG', price: -50, stock: 1,
            category: seedIds().category, brand: seedIds().brand, status: 'published',
        });
        expectClean4xx(res);
    });

    test('unknown API route answers a JSON 404', async () => {
        const res = await api().get('/api/definitely-not-a-route');
        expect(res.status).toBe(404);
        expect(res.body.message).toMatch(/not found/i);
    });
});
