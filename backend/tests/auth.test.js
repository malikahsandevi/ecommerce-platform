// Auth: customer register/login, staff login, wrong-password handling,
// forgot/reset password (staff). The reset email itself is not
// interceptable (the raw token only ever leaves via the mailer and only
// its SHA-256 hash is stored), so the reset-flow test seeds the stored
// hash directly — exactly what forgot-password would have written —
// and then exercises the real reset endpoint incl. single-use reuse.
const crypto = require('crypto');
const { api, seedIds, staffLogin } = require('./helpers');
const User = require('../models/User');

const hashResetToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

describe('customer auth (storefront)', () => {
    test('register creates a customer and returns a session token', async () => {
        const res = await api().post('/api/storefront/auth/register').send({
            firstName: 'New', lastName: 'Shopper', email: 'newshopper@test.local', password: 'Secret123!',
        });
        expect(res.status).toBe(201);
        expect(res.body.token).toBeTruthy();
        expect(res.body.email).toBe('newshopper@test.local');
    });

    test('register with a duplicate email is refused 400', async () => {
        const res = await api().post('/api/storefront/auth/register').send({
            firstName: 'Copy', email: seedIds().custAEmail, password: 'Secret123!',
        });
        expect(res.status).toBe(400);
        expect(res.body.message).toMatch(/already exists/i);
    });

    test('login with correct credentials returns a token', async () => {
        const res = await api().post('/api/storefront/auth/login').send({
            email: seedIds().custAEmail, password: seedIds().password,
        });
        expect(res.status).toBe(200);
        expect(res.body.token).toBeTruthy();
    });

    test('wrong password and unknown email get the SAME generic 401', async () => {
        const wrong = await api().post('/api/storefront/auth/login').send({
            email: seedIds().custAEmail, password: 'WrongPass999',
        });
        const unknown = await api().post('/api/storefront/auth/login').send({
            email: 'nobody@test.local', password: 'WrongPass999',
        });
        expect(wrong.status).toBe(401);
        expect(unknown.status).toBe(401);
        expect(wrong.body.message).toBe(unknown.body.message);
    });
});

describe('staff auth (admin panel)', () => {
    test('Super Admin login completes mandatory 2FA enrolment and returns a token', async () => {
        const token = await staffLogin(seedIds().saEmail, seedIds().password);
        expect(typeof token).toBe('string');
        expect(token.length).toBeGreaterThan(20);
    });

    test('staff login with wrong password is refused without a token', async () => {
        const res = await api().post('/api/auth/login').send({
            email: seedIds().staffEmail, password: 'WrongPass999',
        });
        expect([400, 401]).toContain(res.status);
        expect(res.body.token).toBeFalsy();
    });

    test('a customer account cannot sign in to the admin panel', async () => {
        const res = await api().post('/api/auth/login').send({
            email: seedIds().custAEmail, password: seedIds().password,
        });
        expect(res.status).toBe(403);
        expect(res.body.token).toBeFalsy();
    });
});

describe('staff forgot / reset password', () => {
    test('forgot-password answers the same generic message for real and unknown emails', async () => {
        const real = await api().post('/api/auth/forgot-password').send({ email: seedIds().staffEmail });
        const unknown = await api().post('/api/auth/forgot-password').send({ email: 'ghost@test.local' });
        expect(real.status).toBe(200);
        expect(unknown.status).toBe(200);
        expect(real.body.message).toBe(unknown.body.message);
    });

    test('reset with a bogus token is refused 400', async () => {
        const res = await api().post('/api/auth/reset-password').send({
            token: 'deadbeef'.repeat(8), password: 'BrandNew123!',
        });
        expect(res.status).toBe(400);
    });

    test('reset with a valid token works once; reusing the token fails; new password logs in', async () => {
        const rawToken = crypto.randomBytes(32).toString('hex');
        await User.updateOne(
            { email: seedIds().staffEmail },
            { passwordResetTokenHash: hashResetToken(rawToken), passwordResetExpires: new Date(Date.now() + 3600e3) },
        );
        const ok = await api().post('/api/auth/reset-password').send({ token: rawToken, password: 'ResetPass456!' });
        expect(ok.status).toBe(200);

        const reuse = await api().post('/api/auth/reset-password').send({ token: rawToken, password: 'AnotherPass789!' });
        expect(reuse.status).toBe(400);

        // The staff account now has 2FA enrolled? No — this account never
        // logged in, so login must offer enrolment with the NEW password.
        const login = await api().post('/api/auth/login').send({ email: seedIds().staffEmail, password: 'ResetPass456!' });
        expect(login.body.twoFactorSetupRequired || login.body.token).toBeTruthy();
    });

    test('an expired reset token is refused 400', async () => {
        const rawToken = crypto.randomBytes(32).toString('hex');
        await User.updateOne(
            { email: seedIds().staffEmail },
            { passwordResetTokenHash: hashResetToken(rawToken), passwordResetExpires: new Date(Date.now() - 60e3) },
        );
        const res = await api().post('/api/auth/reset-password').send({ token: rawToken, password: 'ExpiredPass123!' });
        expect(res.status).toBe(400);
    });
});
