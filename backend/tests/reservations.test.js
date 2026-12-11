// Cart stock holds (2026-12-11): a shopper's cart quantities are
// reserved for 30 minutes so two shoppers cannot both take the last
// piece to checkout.
const { api } = require('./helpers');
const Product = require('../models/Product');

let product;

beforeAll(async () => {
    product = await Product.create({
        name: 'Reservation Test Item',
        slug: `reservation-test-${Date.now()}`,
        price: 100,
        description: 'Reservation test',
        sku: `RES-${Date.now()}`,
        stock: 3,
        status: 'published',
    });
});

const sync = (guestId, qty) =>
    api()
        .post('/api/storefront/reservations')
        .send({ guestId, items: [{ productId: String(product._id), qty }] });

describe('cart stock reservations', () => {
    test('first shopper holds the quantity', async () => {
        const res = await sync('guest-aaaa1111', 2);
        expect(res.status).toBe(200);
        expect(res.body.items[0].grantedQty).toBe(2);
        expect(res.body.items[0].available).toBe(3);
    });

    test('second shopper only gets what is left', async () => {
        const res = await sync('guest-bbbb2222', 2);
        expect(res.body.items[0].available).toBe(1);
        expect(res.body.items[0].grantedQty).toBe(1);
    });

    test('third shopper gets nothing while stock is held', async () => {
        const res = await sync('guest-cccc3333', 1);
        expect(res.body.items[0].grantedQty).toBe(0);
    });

    test('emptying the cart releases the hold', async () => {
        await api()
            .post('/api/storefront/reservations')
            .send({ guestId: 'guest-aaaa1111', items: [] });
        const res = await sync('guest-cccc3333', 1);
        expect(res.body.items[0].grantedQty).toBe(1);
    });

    test('a guest id is required', async () => {
        const res = await api()
            .post('/api/storefront/reservations')
            .send({ items: [] });
        expect(res.status).toBe(400);
    });
});
