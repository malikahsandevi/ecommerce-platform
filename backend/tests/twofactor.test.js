// ── Staff two-factor enforcement switch (owner's order, 2026-12-08) ──
// 2FA used to be mandatory for every staff account with no control.
// The switch (Setting.security.twoFactorRequired, default ON) is
// managed from Settings → Users & Roles by a Super Admin through
// GET/PUT /api/settings/two-factor, and the login flow reads it
// fresh on every attempt. This suite proves:
//   • default = ON: enrolled staff owe a TOTP code, unenrolled staff
//     are forced to enrol (the behaviour the store has always run);
//   • OFF: an ENROLLED staff account signs in with its password alone
//     (no code asked), an unenrolled one is not forced to enrol;
//   • back ON: both behaviours return in full;
//   • a non-Super-Admin (Admin role — full Settings access, but not
//     Super Admin) gets 403 on the switch, and a wrong per-save
//     password is refused with nothing written;
//   • the per-user reset clears the enrolment (secret + recovery
//     codes) and both it and the switch changes land in ActivityLog;
//   • storefront customer login never consults the switch.
const { api, seedIds, bearer, staffLogin, customerLogin } = require('./helpers');
const { authenticator } = require('otplib');
authenticator.options = { window: 1 };
const User = require('../models/User');
const ActivityLog = require('../models/ActivityLog');
const { generateRecoveryCodeSet } = require('../utils/recoveryCodes');

const PASSWORD = 'PhaseC123!';
const ENROLLED_EMAIL = 'enrolled@test.local';
const PLAIN_EMAIL = 'plain@test.local';
const ADMIN_EMAIL = 'admin2@test.local';

let enrolledSecret;
let enrolledId;

const login = (email) => api().post('/api/auth/login').send({ email, password: PASSWORD });

const unlockFor = async (token) => {
    const res = await api()
        .post('/api/settings/verify-password')
        .set(bearer(token))
        .send({ password: PASSWORD });
    expect(res.status).toBe(200);
    return res.body.unlockToken;
};

const setRequired = async (saToken, required) =>
    api()
        .put('/api/settings/two-factor')
        .set(bearer(saToken))
        .send({ required, securityPassword: PASSWORD });

beforeAll(async () => {
    // An already-enrolled staff account (secret + recovery codes in
    // place, as a completed enrolment leaves them).
    enrolledSecret = authenticator.generateSecret();
    const enrolled = await User.create({
        username: 'enrolled', email: ENROLLED_EMAIL, password: PASSWORD,
        firstName: 'Ena', lastName: 'Rolled', role: 'Manager', isVerified: true,
        twoFactorEnabled: true,
        twoFactorSecret: enrolledSecret,
        twoFactorRecoveryCodes: generateRecoveryCodeSet().records,
    });
    enrolledId = String(enrolled._id);

    // A staff account that never enrolled.
    await User.create({
        username: 'plain', email: PLAIN_EMAIL, password: PASSWORD,
        firstName: 'Paul', lastName: 'Plain', role: 'Manager', isVerified: true,
    });

    // A full-access but NOT Super Admin account (built-in Admin role).
    await User.create({
        username: 'admin2', email: ADMIN_EMAIL, password: PASSWORD,
        firstName: 'Adam', lastName: 'Admin', role: 'Admin', isVerified: true,
    });
});

describe('two-factor enforcement switch', () => {
    let saToken;
    let adminToken;

    beforeAll(async () => {
        saToken = await staffLogin(seedIds().saEmail, PASSWORD);
    });

    test('defaults to ON: the state read says required, behind the Settings entry lock', async () => {
        // No unlock proof → the Settings Lock refusal, no data.
        const locked = await api().get('/api/settings/two-factor').set(bearer(saToken));
        expect(locked.status).toBe(403);
        expect(locked.body.code).toBe('SETTINGS_LOCKED');

        const unlock = await unlockFor(saToken);
        const res = await api()
            .get('/api/settings/two-factor')
            .set(bearer(saToken))
            .set('x-settings-unlock', unlock);
        expect(res.status).toBe(200);
        expect(res.body.required).toBe(true);
    });

    test('ON: an enrolled staff account owes a TOTP code at login', async () => {
        const res = await login(ENROLLED_EMAIL);
        expect(res.status).toBe(200);
        expect(res.body.twoFactorRequired).toBe(true);
        expect(res.body.token).toBeUndefined();
        // …and the code completes the sign-in.
        const verify = await api()
            .post('/api/auth/2fa/verify')
            .send({ tempToken: res.body.tempToken, code: authenticator.generate(enrolledSecret) });
        expect(verify.status).toBe(200);
        expect(verify.body.token).toBeTruthy();
    });

    test('ON: an unenrolled staff account is forced to enrol at login', async () => {
        const res = await login(PLAIN_EMAIL);
        expect(res.status).toBe(200);
        expect(res.body.twoFactorSetupRequired).toBe(true);
        expect(res.body.token).toBeUndefined();
    });

    test('a non-Super-Admin cannot flip the switch (403), and a wrong save password is refused', async () => {
        // First sign-in enrols this account (enforcement is ON), so
        // its session token is captured here and reused below — a
        // second staffLogin could not redo the setup flow.
        adminToken = await staffLogin(ADMIN_EMAIL, PASSWORD);
        const refused = await api()
            .put('/api/settings/two-factor')
            .set(bearer(adminToken))
            .send({ required: false, securityPassword: PASSWORD });
        expect(refused.status).toBe(403);
        expect(refused.body.message).toMatch(/Super Admin/i);

        const wrongPassword = await api()
            .put('/api/settings/two-factor')
            .set(bearer(saToken))
            .send({ required: false, securityPassword: 'WrongPass123' });
        expect(wrongPassword.status).toBe(403);
        expect(wrongPassword.body.code).toBe('SETTINGS_PASSWORD_REQUIRED');

        // Nothing was written by either refusal.
        const unlock = await unlockFor(saToken);
        const state = await api()
            .get('/api/settings/two-factor')
            .set(bearer(saToken))
            .set('x-settings-unlock', unlock);
        expect(state.body.required).toBe(true);
    });

    test('OFF: enrolled and unenrolled staff both sign in with the password alone', async () => {
        const off = await setRequired(saToken, false);
        expect(off.status).toBe(200);
        expect(off.body.required).toBe(false);

        const enrolled = await login(ENROLLED_EMAIL);
        expect(enrolled.status).toBe(200);
        expect(enrolled.body.token).toBeTruthy();
        expect(enrolled.body.twoFactorRequired).toBeUndefined();

        const plain = await login(PLAIN_EMAIL);
        expect(plain.status).toBe(200);
        expect(plain.body.token).toBeTruthy();
        expect(plain.body.twoFactorSetupRequired).toBeUndefined();

        // The enrolment itself was NOT deleted by the switch.
        const doc = await User.findById(enrolledId).select('+twoFactorSecret');
        expect(doc.twoFactorEnabled).toBe(true);
        expect(doc.twoFactorSecret).toBe(enrolledSecret);

        // The change is in the ActivityLog.
        const entry = await ActivityLog.findOne({
            description: /turned two-factor authentication OFF/i,
        });
        expect(entry).toBeTruthy();
    });

    test('customer (storefront) login is untouched by the switch, OFF or ON', async () => {
        const offToken = await customerLogin(seedIds().custAEmail, PASSWORD);
        expect(offToken).toBeTruthy();

        const on = await setRequired(saToken, true);
        expect(on.status).toBe(200);
        expect(on.body.required).toBe(true);

        const onToken = await customerLogin(seedIds().custAEmail, PASSWORD);
        expect(onToken).toBeTruthy();
    });

    test('back ON: the TOTP step and forced enrolment return in full', async () => {
        const enrolled = await login(ENROLLED_EMAIL);
        expect(enrolled.body.twoFactorRequired).toBe(true);
        expect(enrolled.body.token).toBeUndefined();

        const plain = await login(PLAIN_EMAIL);
        expect(plain.body.twoFactorSetupRequired).toBe(true);
        expect(plain.body.token).toBeUndefined();
    });

    test('per-user reset clears the enrolment and is activity-logged; non-Super-Admin gets 403', async () => {
        const refused = await api()
            .post(`/api/users/${enrolledId}/reset-2fa`)
            .set(bearer(adminToken))
            .send({ securityPassword: PASSWORD });
        expect(refused.status).toBe(403);

        const res = await api()
            .post(`/api/users/${enrolledId}/reset-2fa`)
            .set(bearer(saToken))
            .send({ securityPassword: PASSWORD });
        expect(res.status).toBe(200);
        expect(res.body.twoFactorEnabled).toBe(false);

        const doc = await User.findById(enrolledId)
            .select('+twoFactorSecret +twoFactorRecoveryCodes');
        expect(doc.twoFactorEnabled).toBe(false);
        expect(doc.twoFactorSecret).toBeNull();
        expect(doc.twoFactorRecoveryCodes).toHaveLength(0);

        const entry = await ActivityLog.findOne({
            description: new RegExp(`turned off two-factor authentication for ${ENROLLED_EMAIL}`, 'i'),
        });
        expect(entry).toBeTruthy();

        // With enforcement ON, the reset account is back to forced
        // enrolment at its next login — the reset never leaves it
        // without 2FA for longer than that.
        const after = await login(ENROLLED_EMAIL);
        expect(after.body.twoFactorSetupRequired).toBe(true);
    });
});
