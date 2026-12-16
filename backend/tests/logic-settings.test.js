// LOGIC CHECK 2026-12-08 — Settings, services, backup, trash, cron probes.
// Settings Lock entry gate + per-save SecurityCheck, permission walls,
// backup → mutate → restore round-trip, Deleted Items restore + hard
// delete, cron endpoints fail closed without their secret.
const { api, seedIds, bearer, staffLogin } = require('./helpers');

const PW = () => seedIds().password;
let sa, staff;
beforeAll(async () => {
    sa = await staffLogin('sa@test.local', PW());
    // Logged in ONCE, before any restore: the backup round-trip below
    // preserves this user's 2FA enrolment, after which the helper
    // (enrol-only) can no longer sign them in — the stateless token
    // keeps working, which is itself part of what restore must prove.
    staff = await staffLogin('staff@test.local', PW());
});

const unlock = async () => {
    const res = await api().post('/api/settings/verify-password').set(bearer(sa)).send({ password: PW() });
    expect(res.status).toBe(200);
    return res.body.unlockToken;
};

test('settings READ without the unlock proof is refused SETTINGS_LOCKED', async () => {
    const res = await api().get('/api/settings/').set(bearer(sa));
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('SETTINGS_LOCKED');
});

test('verify-password with a WRONG password mints nothing', async () => {
    const res = await api().post('/api/settings/verify-password').set(bearer(sa)).send({ password: 'WrongPass123!' });
    expect(res.status).toBe(403);
    expect(res.body.unlockToken).toBeUndefined();
});

test('with the unlock proof the settings read succeeds', async () => {
    const token = await unlock();
    const res = await api().get('/api/settings/').set(bearer(sa)).set('x-settings-unlock', token);
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).toMatch(/Ahsan Mart/);
});

test('a settings SAVE with a wrong security password writes NOTHING', async () => {
    const token = await unlock();
    const before = await api().get('/api/settings/').set(bearer(sa)).set('x-settings-unlock', token);
    const nameBefore = before.body.general?.storeName || before.body.settings?.general?.storeName;
    const res = await api().put('/api/settings/').set(bearer(sa)).send({
        general: { storeName: 'Hacked Mart' }, securityPassword: 'WrongPass123!',
    });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('SETTINGS_PASSWORD_REQUIRED');
    const after = await api().get('/api/settings/').set(bearer(sa)).set('x-settings-unlock', token);
    const nameAfter = after.body.general?.storeName || after.body.settings?.general?.storeName;
    expect(nameAfter).toBe(nameBefore);
});

test('a settings SAVE with the correct password persists', async () => {
    const token = await unlock();
    const res = await api().put('/api/settings/').set(bearer(sa)).send({
        general: { storeName: 'Probe Mart' }, securityPassword: PW(),
    });
    expect(res.status).toBe(200);
    const after = await api().get('/api/settings/').set(bearer(sa)).set('x-settings-unlock', token);
    expect(JSON.stringify(after.body)).toMatch(/Probe Mart/);
    // restore the seed name
    await api().put('/api/settings/').set(bearer(sa)).send({
        general: { storeName: 'Ahsan Mart' }, securityPassword: PW(),
    });
});

test('a role without Settings permission is refused by the API (not just hidden)', async () => {
    
    const res = await api().get('/api/settings/').set(bearer(staff));
    expect(res.status).toBe(403);
});

test('a CUSTOMER token gets nothing from staff settings routes', async () => {
    const { customerLogin } = require('./helpers');
    const cust = await customerLogin('amina@test.local', PW());
    const boot = await api().get('/api/settings/bootstrap').set(bearer(cust));
    expect([401, 403]).toContain(boot.status);
    const full = await api().get('/api/settings/').set(bearer(cust));
    expect([401, 403]).toContain(full.status);
});

test('backup → mutate → restore brings the exact state back, and the restore is logged', async () => {
    const dl = await api().post('/api/settings/backup').set(bearer(sa)).send({ securityPassword: PW() });
    expect(dl.status).toBe(200);
    const payload = dl.body && dl.body.data ? dl.body : JSON.parse(dl.text);
    expect(payload.data).toBeTruthy();
    const counts = Object.fromEntries(Object.entries(payload.data).map(([k, v]) => [k, Array.isArray(v) ? v.length : v]));

    // Mutate: change a price, add a product that must vanish on restore.
    await api().put(`/api/products/${seedIds().p1}`).set(bearer(sa)).send({ price: 1111 });
    const extra = await api().post('/api/products').set(bearer(sa)).send({
        name: 'Restore Ghost', sku: 'GHOST-1', description: 'Should vanish.',
        category: seedIds().category, brand: seedIds().brand, price: 100, stock: 1, status: 'published',
    });
    expect(extra.status).toBe(201);

    const rs = await api().post('/api/settings/backup/restore').set(bearer(sa))
        .send({ securityPassword: PW(), backup: payload });
    expect(rs.status).toBe(200);

    const p1 = await api().get(`/api/products/${seedIds().p1}`).set(bearer(sa));
    expect((p1.body.product || p1.body).price).toBe(4999); // seed price back
    const ghost = await api().get('/api/products?search=Restore%20Ghost').set(bearer(sa));
    expect(JSON.stringify(ghost.body)).not.toMatch(/Restore Ghost/);

    // Counts per collection match the backup file again. Two sections
    // legitimately differ: the restore APPENDS its own ActivityLog
    // entry (+1 exactly) and keeps the pre-restore safety snapshot.
    const dl2 = await api().post('/api/settings/backup').set(bearer(sa)).send({ securityPassword: PW() });
    const payload2 = dl2.body && dl2.body.data ? dl2.body : JSON.parse(dl2.text);
    for (const [k, n] of Object.entries(counts)) {
        if (k === 'activityLog' || k === 'backupSnapshots') continue;
        const v = payload2.data[k];
        expect(Array.isArray(v) ? v.length : v).toBe(n);
    }
    expect(payload2.data.activityLog.length).toBe(counts.activityLog + 1);
    // The restore left an ActivityLog entry.
    const act = await api().get('/api/activity?limit=100').set(bearer(sa));
    const texts = (act.body.activities || act.body.entries || act.body || []).map((e) => e.description || e.message || '');
    expect(texts.some((t) => /restor/i.test(t))).toBe(true);
    // And the SA can still sign in — with the ORIGINAL 2FA setup: the
    // restored enrolment answers with a code challenge (not a forced
    // re-enrolment, not password-only), and the code from the restored
    // secret completes the sign-in.
    const mongoose = require('mongoose');
    const { authenticator } = require('otplib');
    const saDoc = await mongoose.model('User').findOne({ email: 'sa@test.local' }).select('+twoFactorSecret').lean();
    expect(saDoc.twoFactorSecret).toBeTruthy();
    const first = await api().post('/api/auth/login').send({ email: 'sa@test.local', password: PW() });
    expect(first.body.twoFactorRequired).toBe(true);
    const verify = await api().post('/api/auth/2fa/verify')
        .send({ tempToken: first.body.tempToken, code: authenticator.generate(saDoc.twoFactorSecret) });
    expect(verify.body.token).toBeTruthy();
});

test('backup creation refuses a non-Super-Admin even with a password', async () => {
    
    const res = await api().post('/api/settings/backup').set(bearer(staff)).send({ securityPassword: PW() });
    expect(res.status).toBe(403);
});

test('Deleted Items: restore brings a product back; hard delete removes it for good', async () => {
    const token = await unlock();
    const created = await api().post('/api/products').set(bearer(sa)).send({
        name: 'Trash Probe', sku: 'TRASH-1', description: 'Trash probe.',
        category: seedIds().category, brand: seedIds().brand, price: 100, stock: 1, status: 'published',
    });
    const id = created.body._id || created.body.product?._id;
    const del = await api().delete(`/api/products/${id}`).set(bearer(sa));
    expect(del.status).toBeLessThan(300);

    const trash = await api().get('/api/trash').set(bearer(sa)).set('x-settings-unlock', token);
    expect(trash.status).toBe(200);
    expect(JSON.stringify(trash.body)).toMatch(/Trash Probe/);

    const restore = await api().post(`/api/trash/products/${id}/restore`).set(bearer(sa)).send({ securityPassword: PW() });
    expect(restore.status).toBe(200);
    const back = await api().get(`/api/products/${id}`).set(bearer(sa));
    expect(back.status).toBe(200);

    // Delete again, then hard-delete from Deleted Items.
    await api().delete(`/api/products/${id}`).set(bearer(sa));
    const hard = await api().delete(`/api/trash/products/${id}`).set(bearer(sa)).set('x-settings-password', PW());
    expect(hard.status).toBe(200);
    const gone = await api().get(`/api/products/${id}`).set(bearer(sa));
    expect(gone.status).toBe(404);
    const trash2 = await api().get('/api/trash').set(bearer(sa)).set('x-settings-unlock', token);
    expect(JSON.stringify(trash2.body)).not.toMatch(/Trash Probe/);
});

test('cron endpoints fail CLOSED without their secret', async () => {
    const b = await api().get('/api/backup/cron');
    expect(b.status).toBe(401);
    const bx = await api().get('/api/backup/cron').set('Authorization', 'Bearer wrong-secret-value');
    expect(bx.status).toBe(401);
    const o = await api().get('/api/cron/order-expiry');
    expect(o.status).toBe(401);
    const ox = await api().post('/api/cron/order-expiry').set('Authorization', 'Bearer wrong-secret-value');
    expect(ox.status).toBe(401);
});

test('integration toggle: ON only when configured — unconfigured saves forced OFF, no plan field required', async () => {
    const save = (slug, body) => api().put(`/api/settings/integrations/${slug}`)
        .set(bearer(sa)).send({ ...body, securityPassword: PW() });
    try {
        // Preset with no credentials, toggle sent ON: saves (no plan
        // field is demanded) but the stored toggle is forced OFF,
        // and no generic planName field is stored.
        const unconfigured = await save('stripe-toggle-probe', {
            usageType: 'PAYMENT', subService: 'stripe',
            serviceSlug: 'stripe-toggle-probe', title: 'Stripe',
            fields: {}, isConnected: true,
        });
        expect(unconfigured.status).toBe(200);
        expect(unconfigured.body.integration.isConnected).toBe(false);
        expect(unconfigured.body.integration.fields).not.toHaveProperty('planName');

        // Same entry fully configured: the toggle may stay ON.
        const configured = await save('stripe-toggle-probe', {
            usageType: 'PAYMENT', subService: 'stripe',
            serviceSlug: 'stripe-toggle-probe', title: 'Stripe',
            fields: {
                publishableKey: 'pk_test_probe',
                secretKey: 'sk_test_probe',
                webhookSecret: 'whsec_probe',
            },
            isConnected: true,
        });
        expect(configured.status).toBe(200);
        expect(configured.body.integration.isConnected).toBe(true);

        // Custom entry with a blank base URL: unconfigured draft,
        // toggle forced OFF even when sent ON.
        const custom = await save('custom-toggle-probe', {
            usageType: 'CUSTOM', subService: 'custom',
            serviceSlug: 'custom-toggle-probe', title: 'Custom Probe',
            baseUrl: '', isConnected: true,
            endpoints: [{ name: 'default', path: '/', method: 'POST' }],
        });
        expect(custom.status).toBe(200);
        expect(custom.body.integration.isConnected).toBe(false);
    } finally {
        for (const slug of ['stripe-toggle-probe', 'custom-toggle-probe']) {
            await api().delete(`/api/settings/integrations/${slug}`)
                .set(bearer(sa)).send({ securityPassword: PW() });
        }
    }
});
