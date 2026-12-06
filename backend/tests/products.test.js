// Products: staff CRUD, duplicate-slug handling, and draft invisibility
// on the public storefront catalogue.
const { api, seedIds, bearer, staffLogin } = require('./helpers');
const Product = require('../models/Product');

let saToken;
beforeAll(async () => { saToken = await staffLogin(seedIds().saEmail, seedIds().password); });

const newProduct = (overrides = {}) => ({
    name: 'Test Widget', sku: 'TST-WIDGET', price: 1200, stock: 7,
    category: seedIds().category, brand: seedIds().brand,
    status: 'published', description: 'A widget for tests.', ...overrides,
});

describe('staff product CRUD', () => {
    let createdId;
    test('create returns 201 and the product is readable', async () => {
        const res = await api().post('/api/products').set(bearer(saToken)).send(newProduct());
        expect(res.status).toBe(201);
        createdId = res.body._id || res.body.product?._id;
        expect(createdId).toBeTruthy();
        const read = await api().get(`/api/products/${createdId}`).set(bearer(saToken));
        expect(read.status).toBe(200);
    });

    test('update changes the price', async () => {
        const res = await api().put(`/api/products/${createdId}`).set(bearer(saToken))
            .send(newProduct({ price: 1500 }));
        expect(res.status).toBe(200);
        const doc = await Product.findById(createdId).lean();
        expect(doc.price).toBe(1500);
    });

    test('duplicate slug is resolved with a -2 suffix, never refused (owner rule 2026-12-06)', async () => {
        const first = await api().post('/api/products').set(bearer(saToken))
            .send(newProduct({ name: 'Dup Slug Item', sku: 'TST-DUP-1' }));
        expect(first.status).toBe(201);
        expect(first.body.slug).toBe('dup-slug-item');
        const dup = await api().post('/api/products').set(bearer(saToken))
            .send(newProduct({ name: 'Dup Slug Item', sku: 'TST-DUP-2' }));
        expect(dup.status).toBe(201);
        expect(dup.body.slug).toBe('dup-slug-item-2');
    });

    test('an explicitly provided slug is respected (normalised)', async () => {
        const res = await api().post('/api/products').set(bearer(saToken))
            .send(newProduct({ name: 'Manual Slug Item', sku: 'TST-MAN-1', slug: 'My Custom URL!' }));
        expect(res.status).toBe(201);
        expect(res.body.slug).toBe('my-custom-url');
    });

    test('delete removes the product from staff reads', async () => {
        const res = await api().delete(`/api/products/${createdId}`).set(bearer(saToken));
        expect([200, 204]).toContain(res.status);
        const read = await api().get(`/api/products/${createdId}`).set(bearer(saToken));
        expect([404, 410]).toContain(read.status);
    });
});

describe('storefront visibility', () => {
    test('published product is visible on the storefront catalogue', async () => {
        const res = await api().get(`/api/storefront/products/${seedIds().p1Slug}`);
        expect(res.status).toBe(200);
    });

    test('a DRAFT product is invisible on the storefront (404) but visible to staff', async () => {
        const draft = await Product.create({
            name: 'Secret Draft', slug: 'secret-draft', sku: 'TST-DRAFT',
            description: 'Not yet published.', category: seedIds().category,
            brand: seedIds().brand, price: 100, costPrice: 10, stock: 3, status: 'draft',
        });
        const pub = await api().get('/api/storefront/products/secret-draft');
        expect(pub.status).toBe(404);
        const list = await api().get('/api/storefront/products');
        expect(JSON.stringify(list.body)).not.toMatch(/secret-draft/);
        const staffRead = await api().get(`/api/products/${draft._id}`).set(bearer(saToken));
        expect(staffRead.status).toBe(200);
    });

    test('variant product exposes its variant items on the storefront', async () => {
        const res = await api().get(`/api/storefront/products/${seedIds().pvSlug}`);
        expect(res.status).toBe(200);
        const body = res.body.product || res.body;
        const items = body.variantItems || [];
        expect(items.length).toBe(2);
    });
});
