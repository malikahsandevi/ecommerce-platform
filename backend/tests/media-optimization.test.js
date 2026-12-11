// Image optimization state (2026-12-09): a Media record carries an
// `optimization` outcome ONLY when the optimizer actually ran —
// 'optimized' is derived server-side from a verified size drop
// (/register, PUT /:id/file), and 'optimal' ("ran, original kept")
// is recorded through PUT /:id/optimization. These tests cover the
// parts that need no Cloudinary round-trip: the mark-optimal
// endpoint's contract and the model's absent-by-default shape. The
// register/replace derivations are covered by the local-stack proof
// (they read the file's real bytes back from Cloudinary).
const { api, seedIds, bearer, staffLogin } = require('./helpers');
const Media = require('../models/Media');

let saToken;
let ids;

const makeMedia = (overrides = {}) =>
    Media.create({
        filename: 'opt-test.jpg',
        originalName: 'opt-test.jpg',
        url: 'https://example.test/opt-test.jpg',
        path: 'ecommerce-media/library/opt-test',
        mimeType: 'image/jpeg',
        size: 1000,
        extension: 'jpg',
        uploadedBy: ids.sa,
        ...overrides,
    });

beforeAll(async () => {
    ids = seedIds();
    saToken = await staffLogin(ids.saEmail, ids.password);
});

describe('media optimization state', () => {
    test('a fresh record carries no optimization state at all', async () => {
        const media = await makeMedia();
        const stored = await Media.findById(media._id).lean();
        expect(stored.optimization).toBeUndefined();
    });

    test('PUT /:id/optimization records the already-optimal outcome', async () => {
        const media = await makeMedia();
        const res = await api()
            .put(`/api/media/${media._id}/optimization`)
            .set(bearer(saToken))
            .send({ status: 'optimal' });
        expect(res.status).toBe(200);
        expect(res.body.optimization.status).toBe('optimal');
        expect(res.body.optimization.originalSize).toBe(1000);
        expect(res.body.optimization.savedPercent).toBe(0);
        expect(res.body.optimization.at).toBeTruthy();

        const stored = await Media.findById(media._id).lean();
        expect(stored.optimization.status).toBe('optimal');
    });

    test('the endpoint refuses to record an optimized outcome (that state is size-verified only)', async () => {
        const media = await makeMedia();
        const res = await api()
            .put(`/api/media/${media._id}/optimization`)
            .set(bearer(saToken))
            .send({ status: 'optimized', originalSize: 5000 });
        expect(res.status).toBe(400);
        const stored = await Media.findById(media._id).lean();
        expect(stored.optimization).toBeUndefined();
    });

    test('an already-optimized record is never downgraded to optimal', async () => {
        const media = await makeMedia({
            optimization: { status: 'optimized', originalSize: 4000, savedPercent: 75, at: new Date() },
        });
        const res = await api()
            .put(`/api/media/${media._id}/optimization`)
            .set(bearer(saToken))
            .send({ status: 'optimal' });
        expect(res.status).toBe(200);
        expect(res.body.optimization.status).toBe('optimized');
        expect(res.body.optimization.originalSize).toBe(4000);
        expect(res.body.optimization.savedPercent).toBe(75);
    });

    test('non-image records and missing records are refused', async () => {
        const doc = await makeMedia({ mimeType: 'application/pdf', extension: 'pdf' });
        const resDoc = await api()
            .put(`/api/media/${doc._id}/optimization`)
            .set(bearer(saToken))
            .send({ status: 'optimal' });
        expect(resDoc.status).toBe(400);

        const resMissing = await api()
            .put('/api/media/64b64c2f2f2f2f2f2f2f2f2f/optimization')
            .set(bearer(saToken))
            .send({ status: 'optimal' });
        expect(resMissing.status).toBe(404);
    });

    test('mark-optimal records the checked file facts for the detail story', async () => {
        const media = await makeMedia({
            size: 380000,
            extension: 'png',
            mimeType: 'image/png',
            dimensions: { width: 1200, height: 900 },
        });
        const res = await api()
            .put(`/api/media/${media._id}/optimization`)
            .set(bearer(saToken))
            .send({ status: 'optimal' });
        expect(res.status).toBe(200);
        expect(res.body.optimization.originalFormat).toBe('png');
        expect(res.body.optimization.originalWidth).toBe(1200);
        expect(res.body.optimization.originalHeight).toBe(900);
        // Nothing was converted — the converted side stays empty.
        expect(res.body.optimization.convertedSize).toBeUndefined();
        expect(res.body.optimization.convertedFormat).toBeUndefined();
    });

    test('mark-optimal stores the attempted conversion that was rejected', async () => {
        const media = await makeMedia({ size: 380000, extension: 'jpg' });
        const res = await api()
            .put(`/api/media/${media._id}/optimization`)
            .set(bearer(saToken))
            .send({
                status: 'optimal',
                attemptedFormat: 'webp',
                attemptedSize: 395000,
                attemptedWidth: 1600,
                attemptedHeight: 1200,
            });
        expect(res.status).toBe(200);
        expect(res.body.optimization.convertedFormat).toBe('webp');
        expect(res.body.optimization.convertedSize).toBe(395000);
        expect(res.body.optimization.convertedWidth).toBe(1600);
        expect(res.body.optimization.convertedHeight).toBe(1200);
    });

    test('mark-optimal appends a history entry with quality and method', async () => {
        const media = await makeMedia({ size: 380000, extension: 'jpg' });
        const res = await api()
            .put(`/api/media/${media._id}/optimization`)
            .set(bearer(saToken))
            .send({
                status: 'optimal',
                attemptedFormat: 'webp',
                attemptedSize: 395000,
                attemptedWidth: 1600,
                attemptedHeight: 1200,
                quality: 0.82,
            });
        expect(res.status).toBe(200);
        expect(res.body.optimization.quality).toBe(0.82);
        expect(res.body.optimization.method).toBe('browser');
        expect(Array.isArray(res.body.optimizationHistory)).toBe(true);
        expect(res.body.optimizationHistory).toHaveLength(1);
        const entry = res.body.optimizationHistory[0];
        expect(entry.status).toBe('optimal');
        expect(entry.originalFormat).toBe('jpg');
        expect(entry.convertedFormat).toBe('webp');
        expect(entry.quality).toBe(0.82);
        expect(entry.at).toBeTruthy();
    });

    test('mark-optimal heals names left with the old extension', async () => {
        // The owner's live case: file is WebP, every name still .jpg.
        const media = await makeMedia({
            size: 87800,
            extension: 'webp',
            mimeType: 'image/webp',
            originalName: 'cat-snacks-beverages.jpg',
            filename: 'cat-snacks-beverages.jpg',
            title: 'cat-snacks-beverages.jpg',
            altText: 'cat-snacks-beverages.jpg',
        });
        const res = await api()
            .put(`/api/media/${media._id}/optimization`)
            .set(bearer(saToken))
            .send({ status: 'optimal', attemptedFormat: 'webp', attemptedSize: 90000 });
        expect(res.status).toBe(200);
        expect(res.body.originalName).toBe('cat-snacks-beverages.webp');
        expect(res.body.filename).toBe('cat-snacks-beverages.webp');
        expect(res.body.title).toBe('cat-snacks-beverages.webp');
        expect(res.body.altText).toBe('cat-snacks-beverages.webp');
    });

    test('the endpoint requires a staff token', async () => {
        const media = await makeMedia();
        const res = await api()
            .put(`/api/media/${media._id}/optimization`)
            .send({ status: 'optimal' });
        expect(res.status).toBe(401);
    });
});
