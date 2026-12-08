// Outside-click DRAFT save (2026-12-09): the admin's create/edit form
// sends `draftSave: true` when a dirty form is closed from the
// backdrop, and the product API then accepts an INCOMPLETE record
// (it lands in Draft, off the storefront) — the schema's hard-required
// fields are filled with placeholders only on that path. The normal
// save keeps full validation: the same payloads without the flag
// must still be refused.
const { api, seedIds, bearer, staffLogin } = require('./helpers');
const Product = require('../models/Product');
const Category = require('../models/Category');

let saToken;
let ids;

beforeAll(async () => {
    ids = seedIds();
    saToken = await staffLogin(ids.saEmail, ids.password);
});

describe('product draft save (draftSave flag)', () => {
    test('a name-only create succeeds as a draft with filled placeholders', async () => {
        const res = await api()
            .post('/api/products')
            .set(bearer(saToken))
            .send({ name: 'Half Typed Widget', status: 'draft', draftSave: true });
        expect(res.status).toBe(201);
        expect(res.body.status).toBe('draft');
        expect(res.body.slug).toBe('half-typed-widget');
        // Placeholder SKU generated (recognisable stem, never blank).
        expect(typeof res.body.sku).toBe('string');
        expect(res.body.sku.length).toBeGreaterThan(0);
        expect(res.body.sku).toContain('HALF-TYPED-WIDGET');
        // Description filled from the name; price zeroed.
        expect(res.body.description).toBe('Half Typed Widget');
        expect(res.body.price).toBe(0);
        // The flag itself is an instruction, never a stored field.
        const stored = await Product.findById(res.body._id).lean();
        expect(stored.draftSave).toBeUndefined();
        expect(stored.status).toBe('draft');
    });

    test('the same name-only payload WITHOUT the flag is refused (normal validation intact)', async () => {
        const res = await api()
            .post('/api/products')
            .set(bearer(saToken))
            .send({ name: 'Half Typed Widget Two', status: 'draft' });
        expect(res.status).toBe(400);
        const stored = await Product.findOne({ name: 'Half Typed Widget Two' }).lean();
        expect(stored).toBeNull();
    });

    test('a draft may sit under a MAIN category; the normal save may not', async () => {
        const main = await Category.findOne({ slug: 'grocery' }).lean();
        expect(main).toBeTruthy();

        const drafted = await api()
            .post('/api/products')
            .set(bearer(saToken))
            .send({ name: 'Main Filed Draft', status: 'draft', draftSave: true, category: String(main._id) });
        expect(drafted.status).toBe(201);
        expect(String(drafted.body.category)).toBe(String(main._id));

        const refused = await api()
            .post('/api/products')
            .set(bearer(saToken))
            .send({
                name: 'Main Filed Normal', status: 'draft', category: String(main._id),
                sku: 'MFN-1', description: 'Complete but filed under a main.', price: 10,
            });
        expect(refused.status).toBe(400);
    });

    test('a draft with a non-existent category is still refused', async () => {
        const res = await api()
            .post('/api/products')
            .set(bearer(saToken))
            .send({ name: 'Ghost Category Draft', status: 'draft', draftSave: true, category: '64b64c2f2f2f2f2f2f2f2f2f' });
        expect(res.status).toBe(400);
    });

    test('generated draft SKUs are filled and distinct across drafts', async () => {
        const a = await api().post('/api/products').set(bearer(saToken))
            .send({ name: 'First Loose Draft', status: 'draft', draftSave: true });
        const b = await api().post('/api/products').set(bearer(saToken))
            .send({ name: 'Second Loose Draft', status: 'draft', draftSave: true });
        expect(a.status).toBe(201);
        expect(b.status).toBe(201);
        expect(a.body.sku).toContain('FIRST-LOOSE-DRAFT');
        expect(b.body.sku).toContain('SECOND-LOOSE-DRAFT');
        expect(a.body.sku).not.toBe(b.body.sku);
    });

    test('a draft UPDATE applies changes and re-fills a cleared description', async () => {
        const created = await api()
            .post('/api/products')
            .set(bearer(saToken))
            .send({
                name: 'Complete Product', sku: 'CP-1', description: 'A full description.',
                price: 250, stock: 3, category: ids.category, brand: ids.brand, status: 'published',
            });
        expect(created.status).toBe(201);
        const id = created.body._id;

        const updated = await api()
            .put(`/api/products/${id}`)
            .set(bearer(saToken))
            .send({ name: 'Complete Product Renamed', description: '', status: 'draft', draftSave: true });
        expect(updated.status).toBe(200);
        expect(updated.body.status).toBe('draft');
        expect(updated.body.name).toBe('Complete Product Renamed');
        expect(updated.body.description).toBe('Complete Product Renamed');
        // Untouched fields survive the partial draft update.
        expect(updated.body.sku).toBe('CP-1');
        expect(updated.body.price).toBe(250);
    });
});
