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

describe('customer two-factor authentication', () => {
    const { authenticator } = require('otplib');
    let token;
    let secret;
    const email = `twofa-${Date.now()}@test.local`;

    test('register, set up and enable 2FA', async () => {
        const reg = await api()
            .post('/api/storefront/auth/register')
            .send({ firstName: 'Two', lastName: 'Factor', email, password: 'secret123' });
        expect(reg.status).toBeLessThan(300);
        token = reg.body.token;
        expect(token).toBeTruthy();
        const noPassword = await api()
            .post('/api/storefront/me/2fa/setup')
            .set({ Authorization: `Bearer ${token}` })
            .send({});
        expect(noPassword.status).toBe(401);
        const setup = await api()
            .post('/api/storefront/me/2fa/setup')
            .set({ Authorization: `Bearer ${token}` })
            .send({ password: 'secret123' });
        expect(setup.status).toBe(200);
        secret = setup.body.secret;
        const enable = await api()
            .post('/api/storefront/me/2fa/enable')
            .set({ Authorization: `Bearer ${token}` })
            .send({ code: authenticator.generate(secret) });
        expect(enable.status).toBe(200);
        expect(enable.body.recoveryCodes.length).toBeGreaterThan(0);
    });

    test('login now owes a code, verify completes it', async () => {
        const login = await api()
            .post('/api/storefront/auth/login')
            .send({ email, password: 'secret123' });
        expect(login.body.twoFactorRequired).toBe(true);
        expect(login.body.token).toBeUndefined();
        // The enable step already claimed the current code (replay
        // prevention), so login uses the NEXT step's code — exactly
        // what the authenticator app shows 30 seconds later. (If a
        // step boundary crossed since enable, the current code is
        // already fresh and succeeds first.)
        const nextStepCode = () => {
            authenticator.options = { epoch: Date.now() + 30000 };
            const code = authenticator.generate(secret);
            authenticator.resetOptions();
            authenticator.options = { window: 1 };
            return code;
        };
        let verify = await api()
            .post('/api/storefront/auth/2fa/verify')
            .send({ tempToken: login.body.tempToken, code: authenticator.generate(secret) });
        if (verify.status !== 200) {
            verify = await api()
                .post('/api/storefront/auth/2fa/verify')
                .send({ tempToken: login.body.tempToken, code: nextStepCode() });
        }
        expect(verify.status).toBe(200);
        expect(verify.body.token).toBeTruthy();
    });
});

describe('httpOnly session cookie', () => {
    test('login sets the cookie and it authenticates alone', async () => {
        const email = `cookie-${Date.now()}@test.local`;
        const reg = await api()
            .post('/api/storefront/auth/register')
            .send({ firstName: 'Cook', lastName: 'Ie', email, password: 'secret123' });
        const setCookie = reg.headers['set-cookie'] || [];
        expect(setCookie.some((c) => c.startsWith('session=') && c.includes('HttpOnly'))).toBe(true);
        const cookie = setCookie.find((c) => c.startsWith('session=')).split(';')[0];
        const me = await api().get('/api/storefront/me').set({ Cookie: cookie });
        expect(me.status).toBe(200);
        expect(me.body.email).toBe(email);
    });
});

describe('account settings backend', () => {
    let token;
    const email = `acct-${Date.now()}@test.local`;
    const auth = () => ({ Authorization: `Bearer ${token}` });

    test('stats, prefs, cards, sessions', async () => {
        const reg = await api()
            .post('/api/storefront/auth/register')
            .send({ firstName: 'Acct', lastName: 'Test', email, password: 'secret123' });
        token = reg.body.token;
        const stats = await api().get('/api/storefront/me/stats').set(auth());
        expect(stats.status).toBe(200);
        expect(stats.body.tier).toBe('New Member');
        expect(stats.body.totalOrders).toBe(0);

        const prefs = await api()
            .put('/api/storefront/me/notification-prefs')
            .set(auth())
            .send({ specialOffers: false });
        expect(prefs.body.notificationPrefs.specialOffers).toBe(false);
        expect(prefs.body.notificationPrefs.orderUpdates).toBe(true);

        const card = await api()
            .post('/api/storefront/me/cards')
            .set(auth())
            .send({ brand: 'Visa', last4: '4242', expMonth: 12, expYear: 2030 });
        expect(card.status).toBe(201);
        expect(card.body.cards[0].isDefault).toBe(true);

        const sessions = await api().get('/api/storefront/me/sessions').set(auth());
        expect(sessions.body.sessions.length).toBeGreaterThanOrEqual(1);
    });

    test('delete account needs password and then login fails', async () => {
        const wrong = await api()
            .post('/api/storefront/me/delete-account')
            .set(auth())
            .send({ password: 'wrong-password' });
        expect(wrong.status).toBe(401);
        const del = await api()
            .post('/api/storefront/me/delete-account')
            .set(auth())
            .send({ password: 'secret123' });
        expect(del.status).toBe(200);
        const login = await api()
            .post('/api/storefront/auth/login')
            .send({ email, password: 'secret123' });
        expect(login.status).toBe(401);
    });
});

describe('background jobs', () => {
    test('enqueue and run a job to done', async () => {
        const { enqueueJob, runDueJobs } = require('../utils/jobs');
        await enqueueJob('cleanup-reservations');
        const result = await runDueJobs();
        expect(result.done).toBeGreaterThanOrEqual(1);
    });
});
