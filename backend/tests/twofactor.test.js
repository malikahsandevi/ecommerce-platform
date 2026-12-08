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
const crypto = require('crypto');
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
            description: new RegExp(`deleted the two-factor setup for ${ENROLLED_EMAIL}`, 'i'),
        });
        expect(entry).toBeTruthy();

        // With this account's requirement ON, the reset account is
        // back to forced enrolment at its next login — the reset
        // never leaves it without 2FA for longer than that.
        const after = await login(ENROLLED_EMAIL);
        expect(after.body.twoFactorSetupRequired).toBe(true);
    });
});

// ── OFF vs DELETE semantics + the full login-flow review ─────────
// The owner's model (2026-12-08): "off mean temporary stop but it
// has [the setup stays]; delete mean hata do, khatam" — and both
// controls belong to the Super Admin alone. This block walks the
// whole login surface against those semantics with fresh fixtures
// per test: recovery-code sign-in, wrong-code throttling,
// deactivation at both login steps, the password-reset interplay,
// live sessions, DELETE while OFF, the save-password gate, and the
// SELF paths (a Super Admin turning his own requirement off, and
// deleting his OWN setup — the lost-authenticator recovery).
describe('per-user 2FA: off vs delete and the login-flow review', () => {
    const SA2_EMAIL = 'sa2@test.local';
    let sa2Id;
    let sa2Token;
    let sa2Secret;

    const mkEnrolled = async (username, email, role = 'Manager') => {
        const secret = authenticator.generateSecret();
        const recovery = generateRecoveryCodeSet();
        const user = await User.create({
            username, email, password: PASSWORD,
            firstName: 'Test', lastName: 'User', role, isVerified: true,
            twoFactorEnabled: true,
            twoFactorSecret: secret,
            twoFactorRecoveryCodes: recovery.records,
        });
        return { id: String(user._id), secret, plainCodes: recovery.plain };
    };

    const loginFull = async (email, secret) => {
        const first = await login(email);
        if (first.body.token) return first.body.token;
        const verify = await api()
            .post('/api/auth/2fa/verify')
            .send({ tempToken: first.body.tempToken, code: authenticator.generate(secret) });
        return verify.body.token;
    };

    const wrongCodeFor = (secret) =>
        authenticator.generate(secret) === '000000' ? '000001' : '000000';

    const resetCall = (token, id, securityPassword) =>
        api()
            .post(`/api/users/${id}/reset-2fa`)
            .set(bearer(token))
            .send(securityPassword === undefined ? {} : { securityPassword });

    beforeAll(async () => {
        // A second Super Admin whose enrolment secret is KNOWN, so
        // its own sign-ins (and the self paths below) can complete
        // the code step end to end.
        const sa2 = await mkEnrolled('sa2', SA2_EMAIL, 'Super Admin');
        sa2Id = sa2.id;
        sa2Secret = sa2.secret;
        sa2Token = await loginFull(SA2_EMAIL, sa2Secret);
        expect(sa2Token).toBeTruthy();
    });

    test('a recovery code signs in once — and is burned the moment it works', async () => {
        const rec = await mkEnrolled('recuser', 'rec@test.local');
        const first = await login('rec@test.local');
        expect(first.body.twoFactorRequired).toBe(true);

        const viaRecovery = await api()
            .post('/api/auth/2fa/verify')
            .send({ tempToken: first.body.tempToken, code: rec.plainCodes[0] });
        expect(viaRecovery.status).toBe(200);
        expect(viaRecovery.body.token).toBeTruthy();

        // The same code again is just a wrong code now.
        const second = await login('rec@test.local');
        const reuse = await api()
            .post('/api/auth/2fa/verify')
            .send({ tempToken: second.body.tempToken, code: rec.plainCodes[0] });
        expect(reuse.status).toBe(400);
        expect(reuse.body.token).toBeUndefined();

        // The next code in the set still works.
        const third = await login('rec@test.local');
        const viaSecond = await api()
            .post('/api/auth/2fa/verify')
            .send({ tempToken: third.body.tempToken, code: rec.plainCodes[1] });
        expect(viaSecond.status).toBe(200);
        expect(viaSecond.body.token).toBeTruthy();
    });

    test('wrong codes are throttled per account: after the failure limit even the right code must wait', async () => {
        const thr = await mkEnrolled('thruser', 'thr@test.local');
        const first = await login('thr@test.local');
        expect(first.body.twoFactorRequired).toBe(true);
        for (let i = 0; i < 5; i += 1) {
            // eslint-disable-next-line no-await-in-loop
            const bad = await api()
                .post('/api/auth/2fa/verify')
                .send({ tempToken: first.body.tempToken, code: wrongCodeFor(thr.secret) });
            expect(bad.status).toBe(400);
        }
        // A fresh sign-in does NOT reset the counter (it is keyed by
        // the account): the correct code is refused with 429 while
        // the lock runs.
        const fresh = await login('thr@test.local');
        const locked = await api()
            .post('/api/auth/2fa/verify')
            .send({ tempToken: fresh.body.tempToken, code: authenticator.generate(thr.secret) });
        expect(locked.status).toBe(429);
        expect(locked.body.token).toBeUndefined();
    });

    test('a deactivated account is refused at the password step AND at the code step', async () => {
        const dea = await mkEnrolled('deauser', 'dea@test.local');
        const first = await login('dea@test.local');
        expect(first.body.twoFactorRequired).toBe(true);

        await User.updateOne({ _id: dea.id }, { $set: { isActive: false } });
        try {
            // The temp token was issued while the account was active;
            // the code step re-checks access and refuses.
            const verify = await api()
                .post('/api/auth/2fa/verify')
                .send({ tempToken: first.body.tempToken, code: authenticator.generate(dea.secret) });
            expect(verify.status).toBe(403);
            expect(verify.body.token).toBeUndefined();

            const again = await login('dea@test.local');
            expect(again.status).toBe(403);
            expect(again.body.token).toBeUndefined();
        } finally {
            await User.updateOne({ _id: dea.id }, { $set: { isActive: true } });
        }
    });

    test('a password reset does NOT clear the enrolment — the new password still owes the same code', async () => {
        const pwd = await mkEnrolled('pwduser', 'pwd@test.local');
        const rawToken = crypto.randomBytes(32).toString('hex');
        const hash = crypto.createHash('sha256').update(rawToken).digest('hex');
        await User.updateOne(
            { _id: pwd.id },
            { $set: { passwordResetTokenHash: hash, passwordResetExpires: new Date(Date.now() + 3600e3) } },
        );
        const reset = await api()
            .post('/api/auth/reset-password')
            .send({ token: rawToken, password: 'NewPhaseC456!' });
        expect(reset.status).toBe(200);

        const after = await api()
            .post('/api/auth/login')
            .send({ email: 'pwd@test.local', password: 'NewPhaseC456!' });
        expect(after.body.twoFactorRequired).toBe(true);
        expect(after.body.token).toBeUndefined();

        const verify = await api()
            .post('/api/auth/2fa/verify')
            .send({ tempToken: after.body.tempToken, code: authenticator.generate(pwd.secret) });
        expect(verify.status).toBe(200);
        expect(verify.body.token).toBeTruthy();

        const doc = await User.findById(pwd.id).select('+twoFactorSecret');
        expect(doc.twoFactorEnabled).toBe(true);
        expect(doc.twoFactorSecret).toBe(pwd.secret);
    });

    test('a live session survives a requirement flip and a delete — the change applies at the NEXT sign-in', async () => {
        const sess = await mkEnrolled('sessuser', 'sess@test.local');
        const token = await loginFull('sess@test.local', sess.secret);
        expect(token).toBeTruthy();

        const off = await setRequired(sa2Token, sess.id, false);
        expect(off.status).toBe(200);
        const del = await resetCall(sa2Token, sess.id, PASSWORD);
        expect(del.status).toBe(200);

        // Sessions are stateless tokens: the already-issued one keeps
        // working until it expires (the flag is a sign-in gate, read
        // fresh at login — it is not a session kill switch).
        const status = await api().get('/api/auth/2fa/status').set(bearer(token));
        expect(status.status).toBe(200);
        expect(status.body.enabled).toBe(false);
    });

    test('DELETE while the requirement is OFF: the next sign-in is password-only, with no forced enrolment', async () => {
        const del = await mkEnrolled('deloff', 'deloff@test.local');
        const off = await setRequired(sa2Token, del.id, false);
        expect(off.status).toBe(200);

        const res = await resetCall(sa2Token, del.id, PASSWORD);
        expect(res.status).toBe(200);
        expect(res.body.twoFactorEnabled).toBe(false);

        const doc = await User.findById(del.id).select('+twoFactorSecret +twoFactorRecoveryCodes');
        expect(doc.twoFactorEnabled).toBe(false);
        expect(doc.twoFactorSecret).toBeNull();
        expect(doc.twoFactorRecoveryCodes).toHaveLength(0);

        const after = await login('deloff@test.local');
        expect(after.status).toBe(200);
        expect(after.body.token).toBeTruthy();
        expect(after.body.twoFactorSetupRequired).toBeUndefined();
    });

    test('the Settings Lock save gate is not optional on either 2FA endpoint, and a Customer cannot be reset', async () => {
        const noPwRequired = await api()
            .post(`/api/users/${sa2Id}/two-factor-required`)
            .set(bearer(sa2Token))
            .send({ required: false });
        expect(noPwRequired.status).toBe(403);
        expect(noPwRequired.body.code).toBe('SETTINGS_PASSWORD_REQUIRED');

        const noPwReset = await resetCall(sa2Token, sa2Id, undefined);
        expect(noPwReset.status).toBe(403);
        expect(noPwReset.body.code).toBe('SETTINGS_PASSWORD_REQUIRED');

        const customerReset = await resetCall(sa2Token, seedIds().custA, PASSWORD);
        expect(customerReset.status).toBe(400);

        // Nothing was written by any of the refusals.
        const doc = await User.findById(sa2Id);
        expect(doc.twoFactorRequired).toBe(true);
        expect(doc.twoFactorEnabled).toBe(true);
    });

    test('SELF: a Super Admin turns his OWN requirement off (temporary) and back on', async () => {
        const off = await setRequired(sa2Token, sa2Id, false);
        expect(off.status).toBe(200);
        expect(off.body.twoFactorRequired).toBe(false);

        // His own next sign-in is password-only…
        const ownLogin = await login(SA2_EMAIL);
        expect(ownLogin.status).toBe(200);
        expect(ownLogin.body.token).toBeTruthy();
        // …and his enrolment survived the temporary off untouched.
        const doc = await User.findById(sa2Id).select('+twoFactorSecret');
        expect(doc.twoFactorEnabled).toBe(true);
        expect(doc.twoFactorSecret).toBe(sa2Secret);

        const on = await setRequired(sa2Token, sa2Id, true);
        expect(on.status).toBe(200);
        const backOn = await login(SA2_EMAIL);
        expect(backOn.body.twoFactorRequired).toBe(true);
        expect(backOn.body.token).toBeUndefined();
    });

    test('SELF-DELETE: a Super Admin deletes his OWN setup and enrols fresh at the next sign-in', async () => {
        const res = await resetCall(sa2Token, sa2Id, PASSWORD);
        expect(res.status).toBe(200);
        expect(res.body.twoFactorEnabled).toBe(false);

        const doc = await User.findById(sa2Id).select('+twoFactorSecret +twoFactorRecoveryCodes');
        expect(doc.twoFactorEnabled).toBe(false);
        expect(doc.twoFactorSecret).toBeNull();
        expect(doc.twoFactorRecoveryCodes).toHaveLength(0);

        const entry = await ActivityLog.findOne({
            description: new RegExp(`deleted the two-factor setup for ${SA2_EMAIL}`, 'i'),
        });
        expect(entry).toBeTruthy();

        // Requirement is ON for this account, so the delete leads
        // exactly where it should: a fresh enrolment at next sign-in.
        const after = await login(SA2_EMAIL);
        expect(after.body.twoFactorSetupRequired).toBe(true);
        expect(after.body.token).toBeUndefined();

        // Restore a working session for the account (fresh enrolment
        // through the real flow, as the owner would do).
        sa2Token = await staffLogin(SA2_EMAIL, PASSWORD);
        expect(sa2Token).toBeTruthy();
    });
});
