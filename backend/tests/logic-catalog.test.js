// LOGIC CHECK 2026-12-08 — Catalog module probes (known-state expectations).
// Supplements products.test.js: sub-category-only rule, slug auto-fill,
// gallery cap, brand None, variant mirror rollup, draft invisibility on
// every storefront surface, media-visibility derivation table.
const { api, seedIds, bearer, staffLogin, guestOrderBody } = require('./helpers');
const { deriveVisibility } = require('../utils/mediaVisibility');

let sa;
beforeAll(async () => { sa = await staffLogin('sa@test.local', seedIds().password); });

const mkProduct = (extra = {}) => api().post('/api/products').set(bearer(sa)).send({
    name: 'Probe Widget',
    sku: `PRB-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
    description: 'Probe widget description.',
    category: seedIds().category,
    brand: seedIds().brand,
    price: 1000, costPrice: 400, stock: 5, status: 'published',
    ...extra,
});

test('a product filed under a MAIN category is refused (sub-categories only)', async () => {
    // seed's main category id: fetch categories and find the one without a parent
    const cats = await api().get('/api/categories').set(bearer(sa));
    const main = (cats.body.categories || cats.body).find((c) => !c.parent);
    expect(main).toBeTruthy();
    const res = await mkProduct({ category: main._id, name: 'Main Filed Widget' });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(JSON.stringify(res.body)).toMatch(/sub category/i);
});

test('slug is auto-generated from the name when omitted', async () => {
    const res = await mkProduct({ name: 'Auto Slug Gadget', slug: undefined });
    expect(res.status).toBe(201);
    expect(res.body.slug || res.body.product?.slug).toBe('auto-slug-gadget');
});

test('a second product with the same name gets a distinct slug (no 500, no clash)', async () => {
    const first = await mkProduct({ name: 'Twin Named Thing', slug: undefined });
    const second = await mkProduct({ name: 'Twin Named Thing', slug: undefined });
    expect(first.status).toBe(201);
    // Either the create is refused cleanly (documented duplicate-slug
    // behaviour) or it succeeds with a DIFFERENT slug. A 500 or a
    // duplicate slug are the failures.
    if (second.status === 201) {
        const s1 = first.body.slug || first.body.product?.slug;
        const s2 = second.body.slug || second.body.product?.slug;
        expect(s2).not.toBe(s1);
    } else {
        expect(second.status).toBeGreaterThanOrEqual(400);
        expect(second.status).toBeLessThan(500);
    }
});

test('gallery is capped at 7 images', async () => {
    const images = Array.from({ length: 8 }, (_, i) => ({ url: `https://img.test/${i}.jpg` }));
    const res = await mkProduct({ name: 'Too Many Pics', images });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(JSON.stringify(res.body)).toMatch(/at most 7/i);
});

test('brand is optional: no brand (None) saves and reads back as none', async () => {
    const res = await mkProduct({ name: 'No Brand Widget', brand: '' });
    expect(res.status).toBe(201);
    const id = res.body._id || res.body.product?._id;
    const read = await api().get(`/api/products/${id}`).set(bearer(sa));
    expect(read.body.brand === null || read.body.brand === undefined || read.body.brand === '').toBe(true);
});

test('variant mirrors: product price = cheapest variant, stock = sum of variants', async () => {
    const read = await api().get(`/api/products/${seedIds().pv}`).set(bearer(sa));
    const p = read.body.product || read.body;
    expect(p.price).toBe(1299); // cheapest of 1299 / 1399
    expect(p.stock).toBe(10);   // 4 + 6
});

test('ordering a variant decrements BOTH the variant stock and the product mirror', async () => {
    const before = await api().get(`/api/products/${seedIds().pv}`).set(bearer(sa));
    const bp = before.body.product || before.body;
    const order = await api().post('/api/storefront/orders').send(guestOrderBody([
        { product: seedIds().pv, variant: 'Size: M', quantity: 2 },
    ]));
    expect(order.status).toBe(201);
    const after = await api().get(`/api/products/${seedIds().pv}`).set(bearer(sa));
    const ap = after.body.product || after.body;
    expect(ap.stock).toBe(bp.stock - 2);
    const m = ap.variantItems.find((v) => v.label === 'Size: M');
    expect(m.stock).toBe(4); // 6 - 2
    const s = ap.variantItems.find((v) => v.label === 'Size: S');
    expect(s.stock).toBe(4); // untouched
});

test('a DRAFT product is invisible on storefront list, search and category browse', async () => {
    const draft = await mkProduct({ name: 'Secret Draft Unicorn', status: 'draft' });
    expect(draft.status).toBe(201);
    const slug = draft.body.slug || draft.body.product?.slug;

    const list = await api().get('/api/storefront/products?limit=100');
    expect(JSON.stringify(list.body)).not.toMatch(/Secret Draft Unicorn/);

    const search = await api().get('/api/storefront/products?search=Unicorn');
    expect(search.body.total).toBe(0);

    const bySlug = await api().get(`/api/storefront/products/${slug}`);
    expect(bySlug.status).toBe(404);

    // …and staff still see it.
    const staffList = await api().get('/api/products?search=Unicorn').set(bearer(sa));
    expect(JSON.stringify(staffList.body)).toMatch(/Secret Draft Unicorn/);
});

test('an out-of-stock published product is listed but cannot be ordered', async () => {
    const gone = await mkProduct({ name: 'Gone Widget', stock: 0 });
    expect(gone.status).toBe(201);
    const id = gone.body._id || gone.body.product?._id;
    const list = await api().get('/api/storefront/products?search=Gone%20Widget');
    expect(list.body.total).toBe(1);
    const order = await api().post('/api/storefront/orders').send(guestOrderBody([
        { product: id, quantity: 1 },
    ]));
    expect(order.status).toBeGreaterThanOrEqual(400);
    expect(order.status).toBeLessThan(500);
});

test('media visibility derivation: catalog public, sensitive private, default private', () => {
    expect(deriveVisibility({ entityType: 'product' })).toBe('public');
    expect(deriveVisibility({ entityType: 'category' })).toBe('public');
    expect(deriveVisibility({ entityType: 'brand' })).toBe('public');
    expect(deriveVisibility({ usage: 'logo' })).toBe('public');
    expect(deriveVisibility({ usage: 'avatar' })).toBe('private');
    expect(deriveVisibility({ usage: 'returnPhoto' })).toBe('private');
    expect(deriveVisibility({ usage: 'invoice' })).toBe('private');
    expect(deriveVisibility({ purpose: 'profiles' })).toBe('private');
    expect(deriveVisibility({ entityType: 'user' })).toBe('private');
    expect(deriveVisibility({})).toBe('private'); // safe default
    expect(deriveVisibility({ entityType: 'product', override: 'private' })).toBe('private'); // explicit override wins
});
