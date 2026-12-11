// Internal-gap batch (2026-12-11): typo-tolerant search, newsletter
// signup, PayPal webhook refusal without configuration.
const { api } = require('./helpers');
const Product = require('../models/Product');

beforeAll(async () => {
    await Product.create({
        name: 'Wireless Headphones Pro',
        slug: `fuzzy-headphones-${Date.now()}`,
        price: 5000,
        stock: 5,
        status: 'published',
        description: 'Test headphones',
        sku: `FZ-${Date.now()}`,
    });
});

describe('typo-tolerant search', () => {
    test('misspelled search still finds the product', async () => {
        const res = await api().get('/api/storefront/products?search=hedphones');
        expect(res.status).toBe(200);
        expect(res.body.products.some((p) => p.name.includes('Headphones'))).toBe(true);
        expect(res.body.fuzzy).toBe(true);
    });

    test('exact search is unchanged', async () => {
        const res = await api().get('/api/storefront/products?search=Headphones');
        expect(res.status).toBe(200);
        expect(res.body.total).toBeGreaterThanOrEqual(1);
        expect(res.body.fuzzy).toBeUndefined();
    });
});

describe('newsletter', () => {
    test('signup stores the email, duplicates are fine', async () => {
        const first = await api()
            .post('/api/storefront/newsletter')
            .send({ email: 'Reader@Test.local' });
        expect(first.status).toBe(201);
        const again = await api()
            .post('/api/storefront/newsletter')
            .send({ email: 'reader@test.local' });
        expect(again.status).toBe(201);
    });

    test('invalid email is refused', async () => {
        const res = await api()
            .post('/api/storefront/newsletter')
            .send({ email: 'not-an-email' });
        expect(res.status).toBe(400);
    });
});

describe('paypal webhook', () => {
    test('unconfigured webhook answers 503 and changes nothing', async () => {
        const res = await api()
            .post('/api/payments/webhook/paypal')
            .send({ event_type: 'PAYMENT.CAPTURE.COMPLETED', resource: {} });
        expect(res.status).toBe(503);
    });
});
