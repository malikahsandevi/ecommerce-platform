// System Errors (2026-12-11): production errors are captured and
// grouped instead of vanishing into server logs. Browser reports
// arrive unauthenticated (strict intake); reading them is Super
// Admin only.
const { api, seedIds, bearer, staffLogin } = require('./helpers');
const ErrorLog = require('../models/ErrorLog');
const { captureError } = require('../utils/errorCapture');

let saToken;

beforeAll(async () => {
    const ids = seedIds();
    saToken = await staffLogin(ids.saEmail, ids.password);
    await ErrorLog.deleteMany({});
});

describe('system errors', () => {
    test('browser report is accepted and stored', async () => {
        const res = await api()
            .post('/api/errors/report')
            .send({
                source: 'admin',
                message: 'Cannot read properties of undefined',
                stack: 'TypeError: x\n    at render (page.tsx:10)',
                route: '/media',
            });
        expect(res.status).toBe(202);
        // Capture is fire-and-forget; give the upsert a tick.
        await new Promise((r) => setTimeout(r, 300));
        const stored = await ErrorLog.findOne({ source: 'admin' }).lean();
        expect(stored).toBeTruthy();
        expect(stored.message).toContain('Cannot read properties');
        expect(stored.count).toBe(1);
        expect(stored.resolved).toBe(false);
    });

    test('identical errors group into one row with a count', async () => {
        const error = new Error('Database connection failed');
        error.stack = 'Error: Database connection failed\n    at connect (db.js:5)';
        captureError(error, { source: 'backend', route: '/api/orders', status: 500 });
        captureError(error, { source: 'backend', route: '/api/orders', status: 500 });
        await new Promise((r) => setTimeout(r, 500));
        const rows = await ErrorLog.find({ message: 'Database connection failed' }).lean();
        expect(rows).toHaveLength(1);
        expect(rows[0].count).toBe(2);
    });

    test('invalid report source is refused', async () => {
        const res = await api()
            .post('/api/errors/report')
            .send({ source: 'hacker', message: 'x' });
        expect(res.status).toBe(400);
    });

    test('listing requires Super Admin', async () => {
        const anon = await api().get('/api/errors');
        expect([401, 403]).toContain(anon.status);
        const res = await api().get('/api/errors').set(bearer(saToken));
        expect(res.status).toBe(200);
        expect(Array.isArray(res.body.errors)).toBe(true);
        expect(res.body.unresolved).toBeGreaterThanOrEqual(2);
    });

    test('listing paginates when page is asked for', async () => {
        const res = await api().get('/api/errors?page=1&pageSize=1').set(bearer(saToken));
        expect(res.status).toBe(200);
        expect(res.body.errors).toHaveLength(1);
        expect(res.body.total).toBeGreaterThanOrEqual(2);
        expect(res.body.page).toBe(1);
        expect(res.body.pageSize).toBe(1);
        expect(res.body.totalPages).toBe(res.body.total);
        const page2 = await api().get('/api/errors?page=2&pageSize=1').set(bearer(saToken));
        expect(page2.body.errors).toHaveLength(1);
        expect(page2.body.errors[0]._id).not.toBe(res.body.errors[0]._id);
    });

    test('resolve marks the error resolved', async () => {
        const entry = await ErrorLog.findOne({ resolved: false });
        const res = await api()
            .put(`/api/errors/${entry._id}/resolve`)
            .set(bearer(saToken))
            .send({ resolved: true });
        expect(res.status).toBe(200);
        expect(res.body.resolved).toBe(true);
    });
});

describe('offsite backup copies', () => {
    test('snapshot without Cloudinary records the offsite failure, never throws', async () => {
        const BackupSnapshot = require('../models/BackupSnapshot');
        const { uploadSnapshotOffsite } = require('../utils/offsiteBackup');
        const snapshot = await BackupSnapshot.create({
            reason: 'auto',
            payload: JSON.stringify({ format: 'ecommerce-admin-backup' }),
            sizeBytes: 42,
        });
        const result = await uploadSnapshotOffsite(snapshot);
        expect(result.offsite).toBeTruthy();
        expect(result.offsite.error).toBeTruthy();
        const stored = await BackupSnapshot.findById(snapshot._id).lean();
        expect(stored.offsite.error).toBeTruthy();
    });
});
