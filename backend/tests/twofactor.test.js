// ── Per-user two-factor requirement (owner's order, 2026-12-08) ──
// 2FA used to be mandatory for every staff account with no control;
// a store-wide switch was briefly shipped and the owner replaced it
// the same day: "har user ki apni 2fa hoti hai" — every user has
// their OWN 2FA. The requirement now lives on each staff account
// (User.twoFactorRequired, default ON) and is managed with the
// account's data in Settings → Users & Roles through
// POST /api/users/:id/two-factor-required (Super Admin + the
// Settings Lock per-save password check). The login flow reads the
// signing-in account's own flag fresh on every attempt. This suite
// proves:
//   • default = ON: enrolled staff owe a TOTP code, unenrolled staff
//     are forced to enrol (the behaviour the store has always run);
//   • the retired store-wide flag (Setting.security.twoFactorRequired)
//     has NO effect any more, and its old endpoints are gone;
//   • OFF for one account: that account signs in with its password
//     alone (enrolled or not, no forced enrolment) while every other
//     account keeps the full flow — and its enrolment is preserved;
//   • back ON for that account: the code step / forced enrolment
//     returns for that account only;
//   • a non-Super-Admin gets 403 on the per-user endpoint, a wrong
//     per-save password is refused with nothing written, a Customer
//     target is refused (400), and the generic profile update cannot
//     smuggle the flag;
//   • every change lands in ActivityLog;
//   • the per-user reset still clears the enrolment (secret +
//     recovery codes), is logged, and refuses non-Super-Admins;
//   • storefront customer login never consults any of this.
const { api, seedIds, bearer, staffLogin, customerLogin } = require('./helpers');
const { authenticator } = require('otplib');
authenticator.options = { window: 1 };
const User = require('../models/User');
const Setting = require('../models/Setting');
const ActivityLog = require('../models/ActivityLog');
const { generateRecoveryCodeSet } = require('../utils/recoveryCodes');

const PASSWORD = 'PhaseC123!';
const ENROLLED_EMAIL = 'enrolled@test.local';
const PLAIN_EMAIL = 'plain@test.local';
const ADMIN_EMAIL = 'admin2@test.local';

let enrolledSecret;
let enrolledId;
let plainId;

const login = (email) => api().post('/api/auth/login').send({ email, password: PASSWORD });

const setRequired = (saToken, id, required, securityPassword = PASSWORD) =>
    api()
        .post(`/api/users/${id}/two-factor-required`)
        .set(bearer(saToken))
        .send({ required, securityPassword });

beforeAll(async () => {
    // An already-enrolled staff account (secret + recovery codes in
    // place, as a completed enrolment leaves them). twoFactorRequired
    // is left at its schema default — ON.
    enrolledSecret = authenticator.generateSecret();
    const enrolled = await User.create({
        username: 'enrolled', email: ENROLLED_EMAIL, password: PASSWORD,
        firstName: 'Ena', lastName: 'Rolled', role: 'Manager', isVerified: true,
        twoFactorEnabled: true,
        twoFactorSecret: enrolledSecret,
        twoFactorRecoveryCodes: generateRecoveryCodeSet().records,
    });
    enrolledId = String(enrolled._id);

    // A staff account that never enrolled (requirement also ON).
    const plain = await User.create({
        username: 'plain', email: PLAIN_EMAIL, password: PASSWORD,
        firstName: 'Paul', lastName: 'Plain', role: 'Manager', isVerified: true,
    });
    plainId = String(plain._id);

    // A full-access but NOT Super Admin account (built-in Admin role).
    await User.create({
        username: 'admin2', email: ADMIN_EMAIL, password: PASSWORD,
        firstName: 'Adam', lastName: 'Admin', role: 'Admin', isVerified: true,
    });
});

describe('per-user two-factor requirement', () => {
    let saToken;
    let adminToken;

    beforeAll(async () => {
        saToken = await staffLogin(seedIds().saEmail, PASSWORD);
    });

    test('defaults to ON: an enrolled staff account owes a TOTP code at login', async () => {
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

    test('defaults to ON: an unenrolled staff account is forced to enrol at login', async () => {
        const res = await login(PLAIN_EMAIL);
        expect(res.status).toBe(200);
        expect(res.body.twoFactorSetupRequired).toBe(true);
        expect(res.body.token).toBeUndefined();
    });

    test('the retired store-wide flag has no effect, and its endpoints are gone', async () => {
        // Flip the OLD global flag directly in the database — the
        // login flow must not consult it any more.
        await Setting.updateOne({}, { $set: { 'security.twoFactorRequired': false } });
        try {
            const enrolled = await login(ENROLLED_EMAIL);
            expect(enrolled.body.twoFactorRequired).toBe(true);
            expect(enrolled.body.token).toBeUndefined();

            const plain = await login(PLAIN_EMAIL);
            expect(plain.body.twoFactorSetupRequired).toBe(true);
            expect(plain.body.token).toBeUndefined();

            // The old switch endpoints are retired with it: behind
            // the Settings entry lock the path is just an unknown
            // settings id now — 404, no switch state served.
            const unlockRes = await api()
                .post('/api/settings/verify-password')
                .set(bearer(saToken))
                .send({ password: PASSWORD });
            expect(unlockRes.status).toBe(200);
            const gone = await api()
                .get('/api/settings/two-factor')
                .set(bearer(saToken))
                .set('x-settings-unlock', unlockRes.body.unlockToken);
            expect(gone.status).toBe(404);
            expect(gone.body.required).toBeUndefined();
        } finally {
            await Setting.updateOne({}, { $set: { 'security.twoFactorRequired': true } });
        }
    });

    test('a non-Super-Admin cannot change a requirement (403); a wrong save password writes nothing', async () => {
        // First sign-in enrols this account (its requirement is ON),
        // so its session token is captured here and reused below.
        adminToken = await staffLogin(ADMIN_EMAIL, PASSWORD);
        const refused = await setRequired(adminToken, enrolledId, false);
        expect(refused.status).toBe(403);
        expect(refused.body.message).toMatch(/Super Admin/i);

        const wrongPassword = await setRequired(saToken, enrolledId, false, 'WrongPass123');
        expect(wrongPassword.status).toBe(403);
        expect(wrongPassword.body.code).toBe('SETTINGS_PASSWORD_REQUIRED');

        // Neither refusal wrote anything.
        const doc = await User.findById(enrolledId);
        expect(doc.twoFactorRequired).toBe(true);
    });

    test('a Customer target is refused (400) and the generic profile update cannot smuggle the flag', async () => {
        const customerTarget = await setRequired(saToken, seedIds().custA, false);
        expect(customerTarget.status).toBe(400);

        // The flag changes ONLY through the dedicated endpoint: a
        // profile update carrying it must leave it untouched.
        const update = await api()
            .put(`/api/users/${enrolledId}`)
            .set(bearer(saToken))
            .send({ twoFactorRequired: false, securityPassword: PASSWORD });
        expect(update.status).toBe(200);
        const doc = await User.findById(enrolledId);
        expect(doc.twoFactorRequired).toBe(true);
    });

    test('OFF for the enrolled account: password-only sign-in for them alone, enrolment preserved', async () => {
        const off = await setRequired(saToken, enrolledId, false);
        expect(off.status).toBe(200);
        expect(off.body.twoFactorRequired).toBe(false);

        const enrolled = await login(ENROLLED_EMAIL);
        expect(enrolled.status).toBe(200);
        expect(enrolled.body.token).toBeTruthy();
        expect(enrolled.body.twoFactorRequired).toBeUndefined();

        // Per-user means per-user: the unenrolled account is still
        // forced to enrol.
        const plain = await login(PLAIN_EMAIL);
        expect(plain.body.twoFactorSetupRequired).toBe(true);
        expect(plain.body.token).toBeUndefined();

        // The enrolment itself was NOT deleted by turning the
        // requirement off.
        const doc = await User.findById(enrolledId).select('+twoFactorSecret');
        expect(doc.twoFactorEnabled).toBe(true);
        expect(doc.twoFactorSecret).toBe(enrolledSecret);

        // The change is in the ActivityLog.
        const entry = await ActivityLog.findOne({
            description: new RegExp(`turned the two-factor requirement OFF for ${ENROLLED_EMAIL}`, 'i'),
        });
        expect(entry).toBeTruthy();
    });

    test('OFF for the unenrolled account: no forced enrolment; customer login untouched throughout', async () => {
        const off = await setRequired(saToken, plainId, false);
        expect(off.status).toBe(200);
        expect(off.body.twoFactorRequired).toBe(false);

        const plain = await login(PLAIN_EMAIL);
        expect(plain.status).toBe(200);
        expect(plain.body.token).toBeTruthy();
        expect(plain.body.twoFactorSetupRequired).toBeUndefined();

        const custToken = await customerLogin(seedIds().custAEmail, PASSWORD);
        expect(custToken).toBeTruthy();
    });

    test('back ON: the TOTP step and forced enrolment return for those accounts only', async () => {
        const onEnrolled = await setRequired(saToken, enrolledId, true);
        expect(onEnrolled.status).toBe(200);
        expect(onEnrolled.body.twoFactorRequired).toBe(true);

        const enrolled = await login(ENROLLED_EMAIL);
        expect(enrolled.body.twoFactorRequired).toBe(true);
        expect(enrolled.body.token).toBeUndefined();

        // The other account is still OFF — its own flag rules it.
        const stillOff = await login(PLAIN_EMAIL);
        expect(stillOff.body.token).toBeTruthy();

        const onPlain = await setRequired(saToken, plainId, true);
        expect(onPlain.status).toBe(200);
        const plain = await login(PLAIN_EMAIL);
        expect(plain.body.twoFactorSetupRequired).toBe(true);
        expect(plain.body.token).toBeUndefined();

        const entry = await ActivityLog.findOne({
            description: new RegExp(`turned the two-factor requirement ON for ${ENROLLED_EMAIL}`, 'i'),
        });
        expect(entry).toBeTruthy();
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

        // With this account's requirement ON, the reset account is
        // back to forced enrolment at its next login — the reset
        // never leaves it without 2FA for longer than that.
        const after = await login(ENROLLED_EMAIL);
        expect(after.body.twoFactorSetupRequired).toBe(true);
    });
});
