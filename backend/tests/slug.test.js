// Slugs (owner's pattern, 2026-12-06): auto-generate from the name,
// respect an explicit slug, and resolve collisions with -2/-3
// suffixes instead of refusing the save — across every slug-bearing
// module (Products, Categories, Brands).
const { api, seedIds, bearer, staffLogin } = require('./helpers');

let saToken;
beforeAll(async () => { saToken = await staffLogin(seedIds().saEmail, seedIds().password); });

describe('category slugs', () => {
    test('two categories with the same name and no slug both save, with distinct slugs', async () => {
        const first = await api().post('/api/categories').set(bearer(saToken))
            .send({ name: 'Slug Twin Category' });
        expect(first.status).toBe(201);
        expect(first.body.slug).toBe('slug-twin-category');
        const second = await api().post('/api/categories').set(bearer(saToken))
            .send({ name: 'Slug Twin Category' });
        expect(second.status).toBe(201);
        expect(second.body.slug).toBe('slug-twin-category-2');
    });

    test('a manual slug is respected (normalised)', async () => {
        const res = await api().post('/api/categories').set(bearer(saToken))
            .send({ name: 'Manual Cat', slug: 'My Cat URL!' });
        expect(res.status).toBe(201);
        expect(res.body.slug).toBe('my-cat-url');
    });

    test('emptying the slug on update regenerates it from the current name', async () => {
        const created = await api().post('/api/categories').set(bearer(saToken))
            .send({ name: 'Rename Me', slug: 'old-custom-slug' });
        expect(created.status).toBe(201);
        const id = created.body._id;
        const updated = await api().put(`/api/categories/${id}`).set(bearer(saToken))
            .send({ name: 'Renamed Category', slug: '' });
        expect(updated.status).toBe(200);
        expect(updated.body.slug).toBe('renamed-category');
    });

    test('an update without a slug key leaves the stored slug untouched', async () => {
        const created = await api().post('/api/categories').set(bearer(saToken))
            .send({ name: 'Keep My Slug', slug: 'keep-this-one' });
        expect(created.status).toBe(201);
        const updated = await api().put(`/api/categories/${created.body._id}`).set(bearer(saToken))
            .send({ name: 'A Different Name Entirely' });
        expect(updated.status).toBe(200);
        expect(updated.body.slug).toBe('keep-this-one');
    });
});

describe('brand slugs', () => {
    test('two brands with the same name and no slug both save, with distinct slugs', async () => {
        const first = await api().post('/api/brands').set(bearer(saToken))
            .send({ name: 'Slug Twin Brand' });
        expect(first.status).toBe(201);
        expect(first.body.slug).toBe('slug-twin-brand');
        const second = await api().post('/api/brands').set(bearer(saToken))
            .send({ name: 'Slug Twin Brand' });
        expect(second.status).toBe(201);
        expect(second.body.slug).toBe('slug-twin-brand-2');
    });

    test('a manual slug is respected (normalised)', async () => {
        const res = await api().post('/api/brands').set(bearer(saToken))
            .send({ name: 'Manual Brand', slug: 'Brand URL Here' });
        expect(res.status).toBe(201);
        expect(res.body.slug).toBe('brand-url-here');
    });
});

describe('product slug updates', () => {
    const newProduct = (overrides = {}) => ({
        name: 'Slug Update Widget', sku: 'TST-SLUG-UPD', price: 500, stock: 3,
        category: seedIds().category, brand: seedIds().brand,
        status: 'published', description: 'Slug update checks.', ...overrides,
    });

    test('renaming without a slug key keeps the stored slug; emptying regenerates', async () => {
        const created = await api().post('/api/products').set(bearer(saToken)).send(newProduct());
        expect(created.status).toBe(201);
        expect(created.body.slug).toBe('slug-update-widget');
        const id = created.body._id;

        const renamed = await api().put(`/api/products/${id}`).set(bearer(saToken))
            .send(newProduct({ name: 'Totally New Name', sku: 'TST-SLUG-UPD' }));
        expect(renamed.status).toBe(200);
        expect(renamed.body.slug).toBe('slug-update-widget');

        const emptied = await api().put(`/api/products/${id}`).set(bearer(saToken))
            .send(newProduct({ name: 'Totally New Name', sku: 'TST-SLUG-UPD', slug: '' }));
        expect(emptied.status).toBe(200);
        expect(emptied.body.slug).toBe('totally-new-name');
    });
});
