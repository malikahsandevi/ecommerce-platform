// Hardening round B: integration execute gate, permission shaping,
// serializer/mass-assignment allowlists, slug reservation, TOTP
// replay, media claim ownership, import SSRF, backup completeness,
// job double-run lock, cart/wishlist draft leak.
const { api, seedIds, bearer, staffLogin, customerLogin, ADDRESS } = require('./helpers');
const User = require('../models/User');
const Product = require('../models/Product');
const Category = require('../models/Category');
const Brand = require('../models/Brand');
const Order = require('../models/Order');
const NewsletterSubscriber = require('../models/NewsletterSubscriber');
const RolePermission = require('../models/RolePermission');
const { invalidatePermissionCache } = require('../utils/permissions');

let sa;
let staff; // CatalogOnly: Products view/create/edit only
beforeAll(async () => {
    sa = await staffLogin(seedIds().saEmail, seedIds().password);
    staff = await staffLogin(seedIds().staffEmail, seedIds().password);
});

const unlock = async (token) => {
    const res = await api().post('/api/settings/verify-password')
        .set(bearer(token)).send({ password: seedIds().password });
    return res.body.unlockToken;
};

describe('1. integration execute gate', () => {
    test('non-Super-Admin cannot execute, even with Settings edit', async () => {
        // Give CatalogOnly Settings edit+view so only the SA gate stops it.
        await RolePermission.updateOne({ key: 'matrix' }, {
            $set: { 'matrix.CatalogOnly.Settings': { view: true, edit: true } },
        });
        invalidatePermissionCache();
        const token = await unlock(staff);
        const res = await api().post('/api/settings/execute')
            .set(bearer(staff)).set('x-settings-unlock', token)
            .send({ serviceSlug: 'nope', endpointName: 'x' });
        expect(res.status).toBe(403);
        expect(res.body.message).toMatch(/Super Admin/);
    });

    test('Super Admin without the Settings unlock cannot execute', async () => {
        const res = await api().post('/api/settings/execute')
            .set(bearer(sa))
            .send({ serviceSlug: 'nope', endpointName: 'x' });
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('SETTINGS_LOCKED');
    });

    test('Super Admin with unlock passes the gate (404 for unknown entry)', async () => {
        const token = await unlock(sa);
        const res = await api().post('/api/settings/execute')
            .set(bearer(sa)).set('x-settings-unlock', token)
            .send({ serviceSlug: 'nope', endpointName: 'x' });
        expect(res.status).toBe(404);
    });
});

describe('2. permission shaping + allowlists', () => {
    test('notifications only carry modules the caller may view', async () => {
        await Product.updateOne({ _id: seedIds().p1 }, { $set: { stock: 0 } });
        await Order.create({
            orderNumber: 'ORD-HARDB-1', user: seedIds().custA,
            items: [{ product: seedIds().p2, name: 'Oil', price: 10, quantity: 1 }],
            subtotal: 10, total: 10, shippingAddress: ADDRESS, billingAddress: ADDRESS,
            paymentMethod: 'cod', status: 'pending',
        });
        const res = await api().get('/api/notifications').set(bearer(staff));
        expect(res.status).toBe(200);
        const types = res.body.notifications.map((n) => n.type);
        expect(types).toContain('stock_out'); // Products view held
        expect(types).not.toContain('order_new'); // no Orders view
        expect(res.body.inbox).toEqual([]); // no Reviews/Customers view
        expect(res.body.pendingReviews).toBe(0);
        await Product.updateOne({ _id: seedIds().p1 }, { $set: { stock: 20 } });
    });

    test('newsletter subscribers require Customers view', async () => {
        await NewsletterSubscriber.create({ email: 'sub@test.local', active: true });
        const denied = await api().get('/api/storefront/newsletter/subscribers').set(bearer(staff));
        expect(denied.status).toBe(403);
        const ok = await api().get('/api/storefront/newsletter/subscribers').set(bearer(sa));
        expect(ok.status).toBe(200);
        expect(ok.body.subscribers.map((s) => s.email)).toContain('sub@test.local');
    });

    test('dashboard figures are shaped by module permission', async () => {
        await RolePermission.updateOne({ key: 'matrix' }, {
            $set: { 'matrix.CatalogOnly.Dashboard': { view: true } },
        });
        invalidatePermissionCache();
        const res = await api().get('/api/dashboard').set(bearer(staff));
        expect(res.status).toBe(200);
        expect(res.body.stats.totalRevenue).toBe(0);
        expect(res.body.stats.totalOrders).toBe(0);
        expect(res.body.stats.totalCustomers).toBe(0);
        expect(res.body.stats.totalProducts).toBeGreaterThan(0); // Products held
        expect(res.body.recentOrders).toEqual([]);
        expect(res.body.newestCustomers).toEqual([]);
        expect(res.body.activityLogs).toEqual([]);
        expect(res.body.revenueSeries.every((r) => r.revenue === 0 && r.orders === 0)).toBe(true);
        const range = await api().get('/api/dashboard/revenue-range?from=2026-01-01&to=2026-01-02').set(bearer(staff));
        expect(range.body.series.every((r) => r.revenue === 0 && r.orders === 0)).toBe(true);
    });

    test('user serializer is an allowlist', async () => {
        await User.updateOne({ _id: seedIds().custA }, {
            $set: { tokenVersion: 7, savedCards: [{ brand: 'visa', last4: '4242', expMonth: 12, expYear: 2030 }] },
        });
        const res = await api().get(`/api/users/${seedIds().custA}`).set(bearer(sa));
        expect(res.status).toBe(200);
        expect(res.body.email).toBe(seedIds().custAEmail);
        for (const field of ['password', 'twoFactorSecret', 'twoFactorRecoveryCodes',
            'passwordResetTokenHash', 'tokenVersion', 'savedCards', 'permissions',
            'welcomeCoupon', 'deletedAt', 'deletedBy']) {
            expect(res.body).not.toHaveProperty(field);
        }
        const list = await api().get('/api/users').set(bearer(sa));
        for (const row of list.body) {
            expect(row).not.toHaveProperty('tokenVersion');
            expect(row).not.toHaveProperty('savedCards');
        }
    });

    test('generic CRUD drops server-owned fields', async () => {
        const res = await api().post('/api/brands').set(bearer(sa)).send({
            name: 'HardB Brand', slug: 'hardb-brand', isActive: true,
            code: 'HACKED', previousSlugs: ['stolen'], createdAt: '2000-01-01',
            deletedAt: new Date(), usageCount: 99,
        });
        expect(res.status).toBe(201);
        expect(res.body.code).not.toBe('HACKED');
        expect(res.body.previousSlugs || []).not.toContain('stolen');
        expect(res.body.deletedAt).toBeFalsy();
        const upd = await api().put(`/api/brands/${res.body._id}`).set(bearer(sa)).send({
            name: 'HardB Brand 2', code: 'HACKED', previousSlugs: ['stolen2'],
        });
        expect(upd.status).toBe(200);
        expect(upd.body.code).not.toBe('HACKED');
        expect(upd.body.previousSlugs || []).not.toContain('stolen2');
    });

    test('order create drops settlement/server fields', async () => {
        const res = await api().post('/api/orders').set(bearer(sa)).send({
            user: seedIds().custA,
            items: [{ product: seedIds().p2, quantity: 1, price: 1, refundAmount: 5 }],
            shippingAddress: ADDRESS, billingAddress: ADDRESS,
            paymentMethod: 'cod', paymentStatus: 'pending', status: 'pending',
            paymentId: 'pay_hacked', paymentDate: new Date(), refundId: 're_hacked',
            refundAmount: 999, currency: 'USD', code: 'HACKED',
            deliveredAt: new Date(), tax: -50, total: 1, subtotal: 1, discount: 500,
        });
        expect(res.status).toBe(201);
        expect(res.body.paymentId).toBeFalsy();
        expect(res.body.refundId).toBeFalsy();
        expect(res.body.refundAmount).toBeFalsy();
        expect(res.body.currency).toBe('PKR');
        expect(res.body.code).not.toBe('HACKED');
        expect(res.body.deliveredAt).toBeFalsy();
        expect(res.body.tax).toBe(0);
        expect(res.body.discount).toBe(0);
        expect(res.body.subtotal).toBe(5999);
    });
});

describe('3. previous-slug reservation', () => {
    test('another record cannot take a previous slug (brand/category/product)', async () => {
        const brand = await Brand.create({ name: 'Old Brand', slug: 'old-brand', previousSlugs: ['legacy-brand'] });
        const res = await api().post('/api/brands').set(bearer(sa))
            .send({ name: 'Legacy Brand', slug: 'legacy-brand' });
        expect(res.status).toBe(201);
        expect(res.body.slug).toBe('legacy-brand-2');

        await Category.create({ name: 'Old Cat', slug: 'old-cat', previousSlugs: ['legacy-cat'] });
        const cat = await api().post('/api/categories').set(bearer(sa))
            .send({ name: 'Legacy Cat', slug: 'legacy-cat' });
        expect(cat.status).toBe(201);
        expect(cat.body.slug).toBe('legacy-cat-2');

        await Product.updateOne({ _id: seedIds().p1 }, { $set: { previousSlugs: ['legacy-rice'] } });
        const prod = await api().post('/api/products').set(bearer(sa)).send({
            name: 'Legacy Rice', slug: 'legacy-rice', sku: 'HARDB-LEGACY',
            description: 'x', price: 10, stock: 1, category: seedIds().category,
            status: 'draft', previousSlugs: ['basmati-rice-5kg'],
        });
        expect(prod.status).toBe(201);
        expect(prod.body.slug).toBe('legacy-rice-2');
        expect(prod.body.previousSlugs || []).not.toContain('basmati-rice-5kg');

        // The owner itself may reclaim its own previous slug.
        const reclaim = await api().put(`/api/brands/${brand._id}`).set(bearer(sa))
            .send({ name: 'Old Brand', slug: 'legacy-brand' });
        expect(reclaim.status).toBe(200);
        expect(reclaim.body.slug).toBe('legacy-brand');
    });
});

describe('4. TOTP replay prevention', () => {
    test('a used code cannot be replayed; the next step works', async () => {
        const { authenticator } = require('otplib');
        authenticator.options = { window: 1 };
        const { verifyAndClaimTotp } = require('../utils/totp');
        const secret = authenticator.generateSecret();
        const user = await User.create({
            username: 'totpuser', email: 'totp@test.local', password: seedIds().password,
            role: 'Customer', twoFactorEnabled: true, twoFactorSecret: secret,
        });
        const code = authenticator.generate(secret);
        const doc = await User.findById(user._id).select('+twoFactorSecret');
        expect(await verifyAndClaimTotp(User, doc, code)).toBe(true);
        // Replay of the exact same code, and a concurrent-style second claim.
        expect(await verifyAndClaimTotp(User, doc, code)).toBe(false);
        const stored = await User.findById(user._id).select('+twoFactorLastUsedStep').lean();
        expect(stored.twoFactorLastUsedStep).toBeGreaterThan(0);
        // An older-step code is also dead after a newer claim.
        const older = authenticator.generate(secret, Date.now() - 30000);
        if (older !== code) expect(await verifyAndClaimTotp(User, doc, older)).toBe(false);
    });
});

describe('9. cart/wishlist draft leak', () => {
    test('draft products cannot be saved and never surface in me/cart/wishlist', async () => {
        const draft = await Product.create({
            name: 'Secret Draft', slug: 'secret-draft', sku: 'HARDB-DRAFT',
            description: 'unpublished', price: 123, stock: 5,
            category: seedIds().category, status: 'draft',
        });
        const token = await customerLogin(seedIds().custAEmail, seedIds().password);
        const cartRes = await api().put('/api/storefront/me/cart').set(bearer(token))
            .send({ items: [{ product: String(draft._id), quantity: 1 }, { product: seedIds().p2, quantity: 1 }] });
        expect(cartRes.status).toBe(200);
        expect(cartRes.body.cart.map((l) => l.product.slug)).toEqual([seedIds().p2Slug]);

        const wishRes = await api().put('/api/storefront/me/wishlist').set(bearer(token))
            .send({ productIds: [String(draft._id), seedIds().p2] });
        expect(wishRes.body.wishlist.map((p) => p.slug)).toEqual([seedIds().p2Slug]);

        // Even if a draft is already stored (unpublished after saving),
        // /me must not leak it.
        await User.updateOne({ _id: seedIds().custA }, {
            $set: {
                cart: [{ product: draft._id, quantity: 1, variant: '' }],
                wishlist: [draft._id],
            },
        });
        const me = await api().get('/api/storefront/me').set(bearer(token));
        expect(me.body.cart).toEqual([]);
        expect(me.body.wishlist).toEqual([]);
        expect(JSON.stringify(me.body)).not.toContain('Secret Draft');
    });
});

describe('5. media register asset claiming ownership', () => {
    test('cannot register another user\'s or an unclaimed asset; own claim works once', async () => {
        const Setting = require('../models/Setting');
        const Media = require('../models/Media');
        const MediaUploadClaim = require('../models/MediaUploadClaim');
        await Setting.updateOne({}, {
            $set: {
                integrations: [{
                    serviceSlug: 'cloudinary', subService: 'cloudinary',
                    usageType: 'STORAGE', title: 'Cloudinary', isConnected: true,
                    fields: { cloudName: 'testcloud', apiKey: 'key', apiSecret: 'secret' },
                }],
            },
        });
        await require('../utils/credentials').refreshCredentials(true);

        // No claim at all for this publicId.
        const unclaimed = await api().post('/api/media/register').set(bearer(sa))
            .send({ publicId: 'ecommerce-media/library/someone-elses', entry: 'cloudinary' });
        expect(unclaimed.status).toBe(403);
        expect(unclaimed.body.message).toMatch(/not uploaded by you/);

        // A claim minted for a DIFFERENT user.
        await MediaUploadClaim.create({
            publicId: 'ecommerce-media/library/theirs', storageEntry: 'cloudinary',
            uploadedBy: seedIds().staff, expiresAt: new Date(Date.now() + 3600e3),
        });
        const theirs = await api().post('/api/media/register').set(bearer(sa))
            .send({ publicId: 'ecommerce-media/library/theirs', entry: 'cloudinary' });
        expect(theirs.status).toBe(403);

        // Already-registered asset cannot be claimed again.
        await Media.create({
            filename: 'taken', originalName: 'taken.jpg',
            url: 'https://res.cloudinary.com/testcloud/image/upload/ecommerce-media/library/taken.jpg',
            path: 'ecommerce-media/library/taken', mimeType: 'image/jpeg',
            size: 10, extension: 'jpg', storageType: 'cloud',
            storageEntry: 'cloudinary', uploadedBy: seedIds().staff,
        });
        const dup = await api().post('/api/media/register').set(bearer(sa))
            .send({ publicId: 'ecommerce-media/library/taken', entry: 'cloudinary' });
        expect(dup.status).toBe(409);

        // Own claim: generic create succeeds once, uploadedBy forced.
        await MediaUploadClaim.create({
            publicId: 'ecommerce-media/library/mine', storageEntry: 'cloudinary',
            uploadedBy: seedIds().sa, expiresAt: new Date(Date.now() + 3600e3),
        });
        const mine = await api().post('/api/media').set(bearer(sa)).send({
            filename: 'mine', originalName: 'mine.jpg',
            url: 'https://res.cloudinary.com/testcloud/image/upload/ecommerce-media/library/mine.jpg',
            path: 'ecommerce-media/library/mine', mimeType: 'image/jpeg',
            size: 10, extension: 'jpg', storageType: 'cloud',
            storageEntry: 'cloudinary', uploadedBy: seedIds().staff,
        });
        expect(mine.status).toBe(201);
        expect(String(mine.body.uploadedBy)).toBe(seedIds().sa);
        const again = await api().post('/api/media').set(bearer(sa)).send({
            filename: 'mine', originalName: 'mine.jpg',
            url: 'https://res.cloudinary.com/testcloud/image/upload/ecommerce-media/library/mine.jpg',
            path: 'ecommerce-media/library/mine', mimeType: 'image/jpeg',
            size: 10, extension: 'jpg', storageType: 'cloud', storageEntry: 'cloudinary',
        });
        expect(again.status).toBe(409);
    });
});

describe('6. product import SSRF guard', () => {
    test('private, metadata, non-http and DNS-rebinding image URLs are refused', async () => {
        const { checkPublicUrl, isBlockedIp } = require('../utils/ssrfGuard');
        expect(isBlockedIp('169.254.169.254')).toBe(true);
        expect(isBlockedIp('::ffff:127.0.0.1')).toBe(true);
        expect(await checkPublicUrl('http://169.254.169.254/latest/meta-data/')).toBe(false);
        expect(await checkPublicUrl('http://127.0.0.1:27099/')).toBe(false);
        expect(await checkPublicUrl('http://localhost/admin')).toBe(false);
        expect(await checkPublicUrl('file:///etc/passwd')).toBe(false);
        expect(await checkPublicUrl('gopher://example.com/')).toBe(false);
        expect(await checkPublicUrl('https://user:pass@example.com/x.jpg')).toBe(false);
        // DNS rebinding: a public-looking name resolving privately.
        const dns = require('dns');
        const original = dns.promises.lookup;
        dns.promises.lookup = async () => [{ address: '10.0.0.7', family: 4 }];
        try {
            expect(await checkPublicUrl('https://rebind.example.test/x.jpg')).toBe(false);
        } finally {
            dns.promises.lookup = original;
        }
    });

    test('import skips SSRF image URLs with a warning, row still imports', async () => {
        const res = await api().post('/api/products/import').set(bearer(sa)).send({
            rows: [{
                name: 'SSRF Widget', sku: 'HARDB-SSRF', description: 'widget',
                category: 'Rice & Grains', price: '10', stock: '1',
                images: 'http://169.254.169.254/latest/meta-data/|http://127.0.0.1/secret',
                status: 'draft',
            }],
        });
        expect(res.status).toBe(200);
        expect(res.body.imported).toBe(1);
        expect(res.body.warnings.length).toBe(2);
        const product = await Product.findOne({ sku: 'HARDB-SSRF' }).lean();
        expect(product.images || []).toEqual([]);
    });
});

describe('7. backup completeness and atomicity', () => {
    test('backup carries new sections with checksum; tampered file refused; restore works', async () => {
        const Job = require('../models/Job');
        const ErrorLog = require('../models/ErrorLog');
        await NewsletterSubscriber.updateOne({ email: 'sub@test.local' }, { $set: { active: true } }, { upsert: true });
        await Job.create({ type: 'cleanup-reservations', status: 'pending', runAt: new Date(Date.now() + 3600e3) });
        await ErrorLog.create({ fingerprint: 'hardb-fp', message: 'boom' });

        const created = await api().post('/api/settings/backup').set(bearer(sa))
            .send({ securityPassword: seedIds().password });
        expect(created.status).toBe(200);
        const payload = JSON.parse(created.text);
        expect(payload.checksum).toMatch(/^[a-f0-9]{64}$/);
        expect(payload.counts.newsletterSubscribers).toBe(payload.data.newsletterSubscribers.length);
        expect(payload.data.newsletterSubscribers.map((s) => s.email)).toContain('sub@test.local');
        expect(payload.data.errorLogs.map((e) => e.fingerprint)).toContain('hardb-fp');
        expect(payload.data.jobs.length).toBeGreaterThan(0);

        // Tamper: checksum must refuse before anything changes.
        const tampered = JSON.parse(created.text);
        tampered.data.products = [];
        const refused = await api().post('/api/settings/backup/restore').set(bearer(sa))
            .send({ backup: tampered, securityPassword: seedIds().password });
        expect(refused.status).toBe(400);
        expect(refused.body.message).toMatch(/checksum/);
        expect(await Product.countDocuments({})).toBeGreaterThan(0);

        // Clean restore of the same file succeeds (transactional path).
        const restored = await api().post('/api/settings/backup/restore').set(bearer(sa))
            .send({ backup: payload, securityPassword: seedIds().password });
        expect(restored.status).toBe(200);
        expect(restored.body.counts.newsletterSubscribers).toBe(payload.data.newsletterSubscribers.length);
        expect(restored.body.counts.jobs).toBe(payload.data.jobs.length);
        expect(await NewsletterSubscriber.countDocuments({ email: 'sub@test.local' })).toBe(1);
    });

    test('legacy backup without new sections still restores and reports them', async () => {
        const { buildBackupPayload } = require('../controllers/backupController');
        const { payload } = await buildBackupPayload();
        delete payload.checksum;
        delete payload.counts;
        delete payload.data.newsletterSubscribers;
        delete payload.data.errorLogs;
        delete payload.data.jobs;
        const restored = await api().post('/api/settings/backup/restore').set(bearer(sa))
            .send({ backup: payload, securityPassword: seedIds().password });
        expect(restored.status).toBe(200);
        expect(restored.body.notInBackup).toEqual(
            expect.arrayContaining(['newsletterSubscribers', 'errorLogs', 'jobs']),
        );
        // Left untouched, not cleared.
        expect(await NewsletterSubscriber.countDocuments({ email: 'sub@test.local' })).toBe(1);
    });
});

describe('8. jobs double-run lock', () => {
    test('concurrent runners claim each job once; stale lease is reclaimable', async () => {
        const Job = require('../models/Job');
        const { runDueJobs, handlers } = require('../utils/jobs');
        await Job.deleteMany({});
        let runs = 0;
        handlers['hardb-count'] = async () => {
            runs += 1;
            await new Promise((resolve) => setTimeout(resolve, 50));
        };
        try {
            await Job.create({ type: 'hardb-count', status: 'pending', runAt: new Date(Date.now() - 1000) });
            const [a, b] = await Promise.all([runDueJobs(5), runDueJobs(5)]);
            expect(runs).toBe(1);
            expect(a.processed + b.processed).toBe(1);
            const job = await Job.findOne({ type: 'hardb-count' }).lean();
            expect(job.status).toBe('done');
            expect(job.attempts).toBe(1);

            // A running job with a fresh lease is NOT reclaimed...
            await Job.create({
                type: 'hardb-count', status: 'running', runAt: new Date(Date.now() - 1000),
                claimToken: 'other-runner', claimedAt: new Date(),
            });
            const fresh = await runDueJobs(5);
            expect(fresh.processed).toBe(0);
            expect(runs).toBe(1);
            // ...but an expired lease is.
            await Job.updateOne({ claimToken: 'other-runner' }, {
                $set: { claimedAt: new Date(Date.now() - 31 * 60 * 1000) },
            });
            const stale = await runDueJobs(5);
            expect(stale.processed).toBe(1);
            expect(runs).toBe(2);
        } finally {
            delete handlers['hardb-count'];
        }
    });
});
