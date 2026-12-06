// Shared request/login helpers for the Jest suites (Supertest against
// the real Express app — app.js exports the app without listening).
const request = require('supertest');
const { authenticator } = require('otplib');
authenticator.options = { window: 1 };

const app = require('../app');

const api = () => request(app);
const seedIds = () => global.__SEED__;

const bearer = (token) => ({ Authorization: `Bearer ${token}` });

// Staff login incl. the mandatory first-login 2FA enrolment, exactly
// like the admin panel does it (login -> enroll-setup -> enroll-confirm
// with a real TOTP code from otplib).
async function staffLogin(email, password) {
    const first = await api().post('/api/auth/login').send({ email, password });
    if (first.body && first.body.token) return first.body.token;
    if (first.body && first.body.twoFactorSetupRequired) {
        const setup = await api().post('/api/auth/2fa/enroll-setup').send({ tempToken: first.body.tempToken });
        const secret = setup.body.secret;
        if (!secret) throw new Error(`enroll-setup returned no secret: ${setup.status} ${JSON.stringify(setup.body)}`);
        const confirm = await api().post('/api/auth/2fa/enroll-confirm')
            .send({ tempToken: first.body.tempToken, code: authenticator.generate(secret) });
        if (!confirm.body || !confirm.body.token) {
            throw new Error(`enroll-confirm failed: ${confirm.status} ${JSON.stringify(confirm.body)}`);
        }
        return confirm.body.token;
    }
    throw new Error(`staffLogin(${email}) failed: ${first.status} ${JSON.stringify(first.body)}`);
}

async function customerLogin(email, password) {
    const res = await api().post('/api/storefront/auth/login').send({ email, password });
    if (!res.body || !res.body.token) {
        throw new Error(`customerLogin(${email}) failed: ${res.status} ${JSON.stringify(res.body)}`);
    }
    return res.body.token;
}

const ADDRESS = { street: '1 Test Street', city: 'Lahore', state: 'Punjab', zipCode: '54000', country: 'Pakistan' };

function guestOrderBody(items, extra = {}) {
    return {
        customer: { firstName: 'Guest', lastName: 'Shopper', email: 'guest@test.local', phone: '+92 300 1112223' },
        shippingAddress: ADDRESS,
        items,
        paymentMethod: 'Cash on Delivery',
        shippingMethodId: 'std',
        ...extra,
    };
}

module.exports = { api, seedIds, bearer, staffLogin, customerLogin, guestOrderBody, ADDRESS };
