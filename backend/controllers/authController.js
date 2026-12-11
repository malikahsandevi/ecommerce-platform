const User = require('../models/User');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { sendPasswordResetEmail } = require('../utils/emailTemplates');
const { getEffectivePermissions } = require('../utils/permissions');
const { NOT_DELETED } = require('../utils/softDelete');
const { getJwtSecret, getJwtSignSecret } = require('../utils/credentials');
const { authenticator } = require('otplib');
const QRCode = require('qrcode');
const { sendError } = require('../utils/apiError');
const {
    AUTH_THROTTLE,
    getClientIp,
    throttleLock,
    recordThrottleFailure,
    lockoutEntries,
    clearThrottle,
    throttleCount,
} = require('../utils/authThrottle');
const {
    generateRecoveryCodeSet,
    matchRecoveryCode,
    remainingRecoveryCodes,
} = require('../utils/recoveryCodes');
const { logActivity } = require('../utils/activity');
const { verifyAndClaimTotp } = require('../utils/totp');

// Accept codes from the neighbouring 30-second steps as well, to absorb
// clock drift between the server and the admin's phone.
authenticator.options = { window: 1 };

const ISSUER = 'Ecom Store Admin';

// Generates a fresh TOTP secret: 20 random bytes, base32-encoded
// (RFC 4648 alphabet) — the format authenticator apps expect.
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const generateTotpKey = () => {
    const bytes = require('crypto').randomBytes(20);
    let secret = '';
    let buffer = 0;
    let bits = 0;
    for (const byte of bytes) {
        buffer = (buffer << 8) | byte;
        bits += 8;
        while (bits >= 5) {
            secret += BASE32_ALPHABET[(buffer >>> (bits - 5)) & 31];
            bits -= 5;
        }
    }
    if (bits > 0) {
        secret += BASE32_ALPHABET[(buffer << (5 - bits)) & 31];
    }
    return secret;
};

// Generate JWT — signed with the secret from the credentials store
// (Settings → API / Integrations; environment value is the fallback and
// the seed, so sessions minted before the move keep verifying). Signing
// goes through the gated resolver: when the Store Session (JWT)
// service is toggled OFF in the panel, getJwtSignSecret throws
// JWT_SIGNING_DISABLED and no new tokens are issued (verification of
// existing tokens is never gated — see utils/credentials.js).
const generateToken = async (user) => {
    return jwt.sign(
        { id: user._id, tv: user.tokenVersion || 0 },
        await getJwtSignSecret(),
        { expiresIn: '30d' },
    );
};

// Short-lived, single-purpose tokens handed back by login when the
// account still owes a second step. They are NOT session tokens: each
// carries a purpose claim that only its own endpoint accepts, and a
// real session token is minted only after that step completes.
//  - 'two-factor-login': the account has 2FA on — the TOTP code is owed.
//  - 'two-factor-enroll': the account has NO 2FA yet — enrolment is
//    mandatory for every staff account (Ahsan's order), so the code
//    confirmation that turns 2FA on is owed instead.
const generateTwoFactorTempToken = async (id) => {
    return jwt.sign({ id, purpose: 'two-factor-login' }, await getJwtSignSecret(), {
        expiresIn: '5m',
    });
};

const generateTwoFactorEnrollToken = async (id) => {
    return jwt.sign({ id, purpose: 'two-factor-enroll' }, await getJwtSignSecret(), {
        expiresIn: '5m',
    });
};

// Verifies a login temp token and returns its payload, or null when it
// is missing, expired, or minted for a different step. Both 2FA login
// steps share this so a token can never be replayed across steps.
const decodeLoginTempToken = async (tempToken, purpose) => {
    if (!tempToken) return null;
    try {
        const decoded = jwt.verify(tempToken, await getJwtSecret(), { algorithms: ['HS256'] });
        return decoded.purpose === purpose ? decoded : null;
    } catch {
        return null;
    }
};

// The payload a completed sign-in returns (shared by plain login and the
// second step of a 2FA login, so both paths answer identically).
const sessionPayload = async (user) => {
    await logActivity(
        'LOGIN',
        `${user.email} signed in to the admin panel`,
        { customerId: user._id },
        { actorId: user._id, module: 'Users', resource: 'user', resourceId: String(user._id) },
    );
    return ({
    _id: user._id,
    name: `${user.firstName} ${user.lastName}`,
    email: user.email,
    // The account's REAL role (e.g. "Super Admin"). This used to hardcode
    // the string 'admin', which the panel then displayed as the signed-in
    // user's role everywhere.
    role: user.role,
    avatar: user.avatar,
    // The role's effective permission matrix, so the panel can hide what
    // this user may not use. The backend re-checks every call anyway —
    // this is for display only.
    permissions: await getEffectivePermissions(user.role),
    token: await generateToken(user),
    });
};

// Panel-access rules shared by login and the 2FA second step. Returns an
// error response object, or null when the account may sign in.
const panelAccessError = (user) => {
    if (user.role === 'Customer') {
        return {
            status: 403,
            message: 'This account is a customer account — it cannot sign in to the admin panel.',
        };
    }
    if (user.isActive === false) {
        return {
            status: 403,
            message: 'This account has been deactivated. Contact the store administrator.',
        };
    }
    // Anonymised accounts (Phase 14 — customers only, so this is
    // defence in depth) are closed permanently.
    if (user.anonymised) {
        return {
            status: 403,
            message: 'This account has been closed.',
        };
    }
    return null;
};

// @desc    Auth user & get token (Login)
// @route   POST /api/auth/login
// @access  Public
const loginAdmin = async (req, res) => {
    try {
        const { email, password } = req.body;

        // Credentials arrive as strings or the attempt is simply
        // invalid (Phase C, PC3-05): an object body such as
        // { email: { $ne: null } } used to flow into the account
        // lookup and surface as a 500 — it now gets the same generic
        // 401 as any wrong credential, before any query runs.
        if (typeof email !== 'string' || typeof password !== 'string') {
            return res.status(401).json({ message: 'Invalid email or password' });
        }

        // Brute-force throttle (GAP A): checked before any credential
        // work, keyed by the email as typed + the client IP — unknown
        // emails accumulate failures identically, so the lock reveals
        // nothing about which accounts exist.
        const throttleKeys = [
            `staff-login:${String(email || '').trim().toLowerCase()}`,
            `staff-login-ip:${getClientIp(req)}`,
        ];
        const lock = await throttleLock(throttleKeys);
        if (lock.locked) {
            return res.status(429).json({ message: lock.message });
        }

        // ADMIN_EMAIL / ADMIN_PASSWORD are SEED-ONLY: they create the
        // first Super Admin account when no account with that email
        // exists yet. From the first successful seed on, the account's
        // password is the bcrypt hash stored on the User document —
        // changing these env vars afterwards changes nothing, and the
        // password is managed from the panel (profile / password
        // settings), never from here.
        const envAdminEmail = process.env.ADMIN_EMAIL || 'admin@gmail.com';
        // The built-in default satisfies the account schema's own
        // 6-character password minimum — the previous default
        // ('admin', 5 chars) made the seed save fail validation, so a
        // first run on a fresh database with default configuration
        // answered this login with a 500 and could NEVER create the
        // first admin.
        const envAdminPass = process.env.ADMIN_PASSWORD || '';

        // Check for admin user in DB first
        const normalizedEmail = email.trim().toLowerCase();
        let adminUser = await User.findOne({ email: normalizedEmail, ...NOT_DELETED }).select('+password');

        // Auto-seed admin user from .env if it doesn't exist and credentials match the .env request
        if (!adminUser && !process.env.ADMIN_PASSWORD) {
            const anyAdmin = await User.exists({ role: 'Super Admin', ...NOT_DELETED });
            if (!anyAdmin) {
                return res.status(500).json({ message: 'No admin account exists yet. Set ADMIN_PASSWORD in the environment to seed the first Super Admin, then try again.' });
            }
            await recordThrottleFailure(throttleKeys);
            return res.status(401).json({ message: 'Invalid email or password' });
        }
        if (!adminUser && normalizedEmail === envAdminEmail.toLowerCase() && password === envAdminPass) {
            if (envAdminPass.length < 6) {
                // A configured seed password the account schema itself
                // would refuse: fail closed with an operator-actionable
                // message instead of the raw validation dump.
                console.error(
                    'ADMIN_PASSWORD is shorter than the 6-character minimum — the first Super Admin cannot be seeded. Set a longer ADMIN_PASSWORD.'
                );
                return res.status(500).json({
                    message:
                        'The server is misconfigured: the seeded admin password is too short. Set a longer ADMIN_PASSWORD and try again.',
                });
            }
            adminUser = new User({
                firstName: 'Super',
                lastName: 'Admin',
                username: 'admin',
                email: envAdminEmail,
                password: envAdminPass,
                role: 'Super Admin',
                isVerified: true
            });
            await adminUser.save();
        }

        if (adminUser) {
            const isMatch = await adminUser.comparePassword(password);
            if (isMatch) {
                // Credentials proven — the failure counters for this
                // account + IP reset (the 2FA step has its own).
                await clearThrottle(throttleKeys);
                // This endpoint signs people into the ADMIN panel. Customer
                // accounts (storefront sign-ups) must not pass here, and a
                // deactivated account must not pass either.
                const accessError = panelAccessError(adminUser);
                if (accessError) {
                    return res.status(accessError.status).json({ message: accessError.message });
                }

                // Two-factor requirement (owner's order, 2026-12-08):
                // PER-USER — every staff account carries its own
                // switch (User.twoFactorRequired, managed with the
                // account's data in Settings → Users & Roles; there
                // is no store-wide switch). The flag is read fresh
                // from the account document loaded for THIS login —
                // no cache — so a Super Admin's change applies at the
                // very next sign-in. OFF for this account: the
                // password alone signs them in — no TOTP step if
                // enrolled, no forced enrolment if not. Their
                // enrolment is left untouched, so turning it back ON
                // restores the full flow below exactly as it was.
                if (adminUser.twoFactorRequired === false) {
                    const payload = await sessionPayload(adminUser);
                    require('../utils/sessionCookie').setSessionCookie(req, res, payload.token);
                    return res.json(payload);
                }

                // Two-factor required for this account: the password
                // alone earns only a 5-minute temp token — the
                // session token waits for the TOTP code.
                if (adminUser.twoFactorEnabled) {
                    return res.json({
                        twoFactorRequired: true,
                        tempToken: await generateTwoFactorTempToken(adminUser._id),
                    });
                }

                // Two-factor NOT set up yet (and required for this
                // account — the OFF case returned above): enrolment
                // is mandatory (Ahsan's order — "har admin ka 2F auth
                // bhi ho"), so the password alone earns only an
                // enrolment temp token. The session token waits until
                // the account enrols and confirms a live code in this
                // same sign-in (see the enroll endpoints below). While
                // the account's requirement is on there is no skip: a
                // staff account without 2FA never gets a session from
                // this endpoint.
                return res.json({
                    twoFactorSetupRequired: true,
                    tempToken: await generateTwoFactorEnrollToken(adminUser._id),
                });
            }
        }

        await recordThrottleFailure(lockoutEntries(throttleKeys[0], throttleKeys[1]));
        res.status(401).json({ message: 'Invalid email or password' });
    } catch (error) {
        if (error.code === 'JWT_SIGNING_DISABLED') {
            return sendError(res, error, 403);
        }
        if (error.code === 11000) {
            // A seed colliding with an existing unique value (e.g.
            // the username "admin" already taken) — a clean sentence,
            // never the raw MongoDB duplicate-key text.
            return res.status(400).json({
                message: 'An account already exists with one of the seeded values — sign in with that account instead.',
            });
        }
        sendError(res, error, 500);
    }
};

// @desc    Second step of a 2FA login — exchange temp token + TOTP code
//          for the real session token.
// @route   POST /api/auth/2fa/verify
// @access  Public (the temp token is the credential)
const verifyTwoFactorLogin = async (req, res) => {
    try {
        const { tempToken, code } = req.body || {};
        if (!tempToken || !code) {
            return res.status(400).json({ message: 'A verification code is required.' });
        }

        const decoded = await decodeLoginTempToken(tempToken, 'two-factor-login');
        if (!decoded) {
            return res.status(401).json({ message: 'This sign-in attempt expired — sign in again.' });
        }

        // Brute-force throttle (GAP A): the counter is keyed by the
        // ACCOUNT (plus IP), so it survives fresh temp tokens — an
        // attacker cannot reset it by signing in again.
        const throttleKeys = [`staff-2fa:${decoded.id}`, `staff-2fa-ip:${getClientIp(req)}`];
        const lock = await throttleLock(throttleKeys);
        if (lock.locked) {
            return res.status(429).json({ message: lock.message });
        }

        const user = await User.findOne({ _id: decoded.id, ...NOT_DELETED })
            .select('+twoFactorSecret +twoFactorRecoveryCodes');
        if (!user || !user.twoFactorEnabled || !user.twoFactorSecret) {
            return res.status(400).json({ message: 'Two-factor authentication is not enabled for this account.' });
        }

        const accessError = panelAccessError(user);
        if (accessError) {
            return res.status(accessError.status).json({ message: accessError.message });
        }

        const submitted = String(code).trim();
        if (await verifyAndClaimTotp(User, user, submitted)) {
            await clearThrottle(throttleKeys);
            const payload = await sessionPayload(user);
            require('../utils/sessionCookie').setSessionCookie(req, res, payload.token);
            return res.json(payload);
        }

        // Recovery codes (GAP B): a live one-time code from the set
        // issued at enrolment stands in for the authenticator. It is
        // burned the moment it works — reuse is just another failure.
        const recoveryIndex = matchRecoveryCode(user.twoFactorRecoveryCodes, submitted);
        if (recoveryIndex >= 0) {
            user.twoFactorRecoveryCodes[recoveryIndex].usedAt = new Date();
            await user.save();
            await logActivity(
                'STATUS_CHANGE',
                `${user.email} signed in with a two-factor recovery code (${remainingRecoveryCodes(user.twoFactorRecoveryCodes)} left)`,
                { customerId: user._id },
            );
            await clearThrottle(throttleKeys);
            const payload = await sessionPayload(user);
            require('../utils/sessionCookie').setSessionCookie(req, res, payload.token);
            return res.json(payload);
        }

        await recordThrottleFailure(lockoutEntries(throttleKeys[0], throttleKeys[1]));
        return res.status(400).json({ message: 'Invalid verification code — check your authenticator app and try again.' });
    } catch (error) {
        if (error.code === 'JWT_SIGNING_DISABLED') {
            return sendError(res, error, 403);
        }
        sendError(res, error, 500);
    }
};

// @desc    Login-time enrolment, step 1 — issue a TOTP secret + QR for
//          an account that signed in with its password but has no 2FA
//          yet. The enrolment temp token from /login is the credential;
//          NO session exists yet. Same handshake as the in-panel setup:
//          the secret is stored but NOT enabled — only a live code in
//          step 2 turns it on, so a password alone can never silently
//          enrol an authenticator the account owner didn't confirm.
// @route   POST /api/auth/2fa/enroll-setup
// @access  Public (the enrolment temp token is the credential)
const enrollSetupTwoFactor = async (req, res) => {
    try {
        const { tempToken } = req.body || {};
        const decoded = await decodeLoginTempToken(tempToken, 'two-factor-enroll');
        if (!decoded) {
            return res.status(401).json({ message: 'This sign-in attempt expired — sign in again.' });
        }

        const user = await User.findOne({ _id: decoded.id, ...NOT_DELETED }).select('+twoFactorSecret');
        if (!user) {
            return res.status(400).json({ message: 'Two-factor authentication is not available for this account.' });
        }

        const accessError = panelAccessError(user);
        if (accessError) {
            return res.status(accessError.status).json({ message: accessError.message });
        }
        if (user.twoFactorEnabled) {
            return res.status(400).json({ message: 'Two-factor authentication is already enabled for this account. Sign in and enter your code.' });
        }

        // A fresh secret every time this step runs: an abandoned
        // enrolment's unconfirmed secret is simply overwritten, never
        // left half-active.
        const secret = generateTotpKey();
        user.twoFactorSecret = secret;
        user.twoFactorLastUsedStep = null;
        await user.save();

        const otpauthUrl = authenticator.keyuri(user.email, ISSUER, secret);
        const qrCode = await QRCode.toDataURL(otpauthUrl);

        res.json({ secret, otpauthUrl, qrCode, enabled: false });
    } catch (error) {
        sendError(res, error, 500);
    }
};

// @desc    Login-time enrolment, step 2 — confirm a live code from the
//          authenticator just enrolled: 2FA turns ON for the account
//          and the real session token is minted (this completes the
//          sign-in — enrolment is asked only here, at login).
// @route   POST /api/auth/2fa/enroll-confirm
// @access  Public (the enrolment temp token is the credential)
const enrollConfirmTwoFactor = async (req, res) => {
    try {
        const { tempToken, code } = req.body || {};
        if (!code) {
            return res.status(400).json({ message: 'A verification code is required.' });
        }

        const decoded = await decodeLoginTempToken(tempToken, 'two-factor-enroll');
        if (!decoded) {
            return res.status(401).json({ message: 'This sign-in attempt expired — sign in again.' });
        }

        // Enrolment confirmation guesses count against the same 2FA
        // throttle as the login verify step (GAP A).
        const throttleKeys = [`staff-2fa:${decoded.id}`, `staff-2fa-ip:${getClientIp(req)}`];
        const lock = await throttleLock(throttleKeys);
        if (lock.locked) {
            return res.status(429).json({ message: lock.message });
        }

        const user = await User.findOne({ _id: decoded.id, ...NOT_DELETED }).select('+twoFactorSecret');
        if (!user) {
            return res.status(400).json({ message: 'Two-factor authentication is not available for this account.' });
        }

        const accessError = panelAccessError(user);
        if (accessError) {
            return res.status(accessError.status).json({ message: accessError.message });
        }
        if (user.twoFactorEnabled) {
            return res.status(400).json({ message: 'Two-factor authentication is already enabled for this account. Sign in and enter your code.' });
        }
        if (!user.twoFactorSecret) {
            return res.status(400).json({ message: 'Start the setup first, then confirm with a code.' });
        }

        const valid = await verifyAndClaimTotp(User, user, code);
        if (!valid) {
            await recordThrottleFailure(lockoutEntries(throttleKeys[0], throttleKeys[1]));
            return res.status(400).json({ message: 'Invalid verification code — check your authenticator app and try again.' });
        }

        await clearThrottle(throttleKeys);
        user.twoFactorEnabled = true;
        // Recovery codes (GAP B) are born with the enrolment: the
        // plain set rides this ONE response and is never retrievable
        // again — the login screen shows it once for saving.
        const recovery = generateRecoveryCodeSet();
        user.twoFactorRecoveryCodes = recovery.records;
        await user.save();

        const payload = await sessionPayload(user);
        require('../utils/sessionCookie').setSessionCookie(req, res, payload.token);
        res.json({ ...payload, recoveryCodes: recovery.plain });
    } catch (error) {
        if (error.code === 'JWT_SIGNING_DISABLED') {
            return sendError(res, error, 403);
        }
        sendError(res, error, 500);
    }
};

// @desc    Current 2FA state for the signed-in user.
// @route   GET /api/auth/2fa/status
// @access  Private
const twoFactorStatus = async (req, res) => {
    const user = await User.findById(req.user._id).select('+twoFactorRecoveryCodes');
    res.json({
        enabled: Boolean(req.user.twoFactorEnabled),
        recoveryCodesRemaining: remainingRecoveryCodes(user?.twoFactorRecoveryCodes),
    });
};

// @desc    Start enrolment: generate a fresh TOTP secret and return it
//          with a QR code. NOT enabled yet — enabling needs a valid code,
//          so a stolen session alone cannot silently turn 2FA on.
// @route   POST /api/auth/2fa/setup
// @access  Private
const setupTwoFactor = async (req, res) => {
    try {
        const user = await User.findById(req.user._id).select('+twoFactorSecret');
        if (!user) {
            return res.status(404).json({ message: 'User not found' });
        }
        if (user.twoFactorEnabled) {
            return res.status(400).json({ message: 'Two-factor authentication is already enabled. Disable it first to enrol a new authenticator.' });
        }

        const secret = generateTotpKey();
        user.twoFactorSecret = secret;
        user.twoFactorLastUsedStep = null;
        await user.save();

        const otpauthUrl = authenticator.keyuri(user.email, ISSUER, secret);
        const qrCode = await QRCode.toDataURL(otpauthUrl);

        res.json({ secret, otpauthUrl, qrCode, enabled: false });
    } catch (error) {
        sendError(res, error, 500);
    }
};

// @desc    Confirm enrolment with a code from the authenticator app.
// @route   POST /api/auth/2fa/enable
// @access  Private
const enableTwoFactor = async (req, res) => {
    try {
        const tfaKeys = [`staff-2fa-manage:${req.user?._id}`, `staff-2fa-manage-ip:${getClientIp(req)}`];
        const tfaLock = await throttleLock(tfaKeys);
        if (tfaLock.locked) return res.status(429).json({ message: tfaLock.message });
        req._tfaKeys = tfaKeys;
        const { code } = req.body || {};
        if (!code) {
            return res.status(400).json({ message: 'A verification code is required.' });
        }

        const user = await User.findById(req.user._id).select('+twoFactorSecret');
        if (!user) {
            return res.status(404).json({ message: 'User not found' });
        }
        if (user.twoFactorEnabled) {
            return res.status(400).json({ message: 'Two-factor authentication is already enabled.' });
        }
        if (!user.twoFactorSecret) {
            return res.status(400).json({ message: 'Start the setup first, then confirm with a code.' });
        }

        const valid = await verifyAndClaimTotp(User, user, code);
        if (!valid) {
            if (req._tfaKeys) await recordThrottleFailure(lockoutEntries(req._tfaKeys[0], req._tfaKeys[1]));
            return res.status(400).json({ message: 'Invalid verification code — check your authenticator app and try again.' });
        }
        if (req._tfaKeys) await clearThrottle(req._tfaKeys);
        user.twoFactorEnabled = true;
        // Recovery codes (GAP B) are issued with the enrolment and
        // shown exactly once, in this response.
        const recovery = generateRecoveryCodeSet();
        user.twoFactorRecoveryCodes = recovery.records;
        await user.save();
        res.json({ enabled: true, recoveryCodes: recovery.plain });
    } catch (error) {
        sendError(res, error, 500);
    }
};

// @desc    Turn 2FA off — requires a current code, so a hijacked session
//          cannot strip the second factor on its own.
// @route   POST /api/auth/2fa/disable
// @access  Private
const disableTwoFactor = async (req, res) => {
    try {
        const tfaKeys = [`staff-2fa-manage:${req.user?._id}`, `staff-2fa-manage-ip:${getClientIp(req)}`];
        const tfaLock = await throttleLock(tfaKeys);
        if (tfaLock.locked) return res.status(429).json({ message: tfaLock.message });
        req._tfaKeys = tfaKeys;
        const { code } = req.body || {};
        if (!code) {
            return res.status(400).json({ message: 'A verification code is required.' });
        }

        const user = await User.findById(req.user._id).select('+twoFactorSecret');
        if (!user) {
            return res.status(404).json({ message: 'User not found' });
        }
        if (!user.twoFactorEnabled || !user.twoFactorSecret) {
            return res.status(400).json({ message: 'Two-factor authentication is not enabled.' });
        }

        const valid = await verifyAndClaimTotp(User, user, code);
        if (!valid) {
            if (req._tfaKeys) await recordThrottleFailure(lockoutEntries(req._tfaKeys[0], req._tfaKeys[1]));
            return res.status(400).json({ message: 'Invalid verification code — check your authenticator app and try again.' });
        }
        if (req._tfaKeys) await clearThrottle(req._tfaKeys);
        user.twoFactorEnabled = false;
        user.twoFactorSecret = null;
        user.twoFactorLastUsedStep = null;
        user.twoFactorRecoveryCodes = [];
        await user.save();
        res.json({ enabled: false });
    } catch (error) {
        sendError(res, error, 500);
    }
};

// @desc    Regenerate the 2FA recovery codes — the security area's
//          lost-phone safety net (GAP B). Requires the account
//          password AND a current authenticator code, so a hijacked
//          session alone cannot mint fresh codes. The old set dies
//          the moment the new one is issued; the new plain codes are
//          returned exactly once.
// @route   POST /api/auth/2fa/recovery-codes
// @access  Private
const regenerateRecoveryCodes = async (req, res) => {
    try {
        const { password, code } = req.body || {};
        if (!password || !code) {
            return res.status(400).json({ message: 'Your password and a current verification code are required.' });
        }

        const user = await User.findById(req.user._id)
            .select('+password +twoFactorSecret +twoFactorRecoveryCodes');
        if (!user) {
            return res.status(404).json({ message: 'User not found' });
        }
        if (!user.twoFactorEnabled || !user.twoFactorSecret) {
            return res.status(400).json({ message: 'Two-factor authentication is not enabled.' });
        }

        const passwordOk = await user.comparePassword(String(password));
        if (!passwordOk) {
            return res.status(403).json({ message: 'Incorrect password — the recovery codes were not changed.' });
        }
        const valid = await verifyAndClaimTotp(User, user, code);
        if (!valid) {
            return res.status(400).json({ message: 'Invalid verification code — check your authenticator app and try again.' });
        }

        const recovery = generateRecoveryCodeSet();
        user.twoFactorRecoveryCodes = recovery.records;
        await user.save();
        await logActivity(
            'STATUS_CHANGE',
            `${user.email} regenerated their two-factor recovery codes`,
            { customerId: user._id },
        );
        res.json({ recoveryCodes: recovery.plain, recoveryCodesRemaining: recovery.plain.length });
    } catch (error) {
        sendError(res, error, 500);
    }
};

// ── Password reset ──────────────────────────────────────────────────
// The reset token is 32 random bytes, hex-encoded for the link; only
// its SHA-256 hash is stored on the user, with a 1-hour expiry. A new
// request overwrites the old token; a successful reset clears both
// fields, so every link is single-use.
const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;
const hashResetToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
const adminAppUrl = () =>
    (process.env.ADMIN_URL || 'https://ecommerce-admin-teal.vercel.app').replace(/\/+$/, '');

// @desc    Request a password reset email (admin "Forgot password")
// @route   POST /api/auth/forgot-password
// @access  Public — ALWAYS answers with the same generic message, so
//          the endpoint cannot be used to enumerate accounts.
const forgotPassword = async (req, res) => {
    const generic = {
        message: 'If an account with that email exists, a password reset link has been sent.',
    };
    try {
        const email = String(req.body?.email || '').trim().toLowerCase();
        if (email) {
            // Forgot-password throttle (GAP A): past the request
            // limit for this email or IP, the answer stays generic
            // but no token is issued and no email is sent — the
            // endpoint cannot be used to flood an inbox or probe.
            const forgotKeys = [`forgot-staff:${email}`, `forgot-ip:${getClientIp(req)}`];
            const already = await throttleCount(forgotKeys);
            if (already < AUTH_THROTTLE.forgotMaxRequests) {
                await recordThrottleFailure(forgotKeys, Number.MAX_SAFE_INTEGER);
                const user = await User.findOne({ email, ...NOT_DELETED });
                // Panel accounts only — customer accounts never sign in to
                // the admin, so they get no reset email from here either.
                if (user && user.role !== 'Customer' && user.isActive !== false) {
                    const token = crypto.randomBytes(32).toString('hex');
                    user.passwordResetTokenHash = hashResetToken(token);
                    user.passwordResetExpires = new Date(Date.now() + RESET_TOKEN_TTL_MS);
                    await user.save();
                    // Fail-soft: the helper logs and swallows a missing /
                    // failing email service; the response stays generic.
                    await sendPasswordResetEmail({
                        to: user.email,
                        resetUrl: `${adminAppUrl()}/reset-password?token=${token}`,
                    });
                }
            }
        }
        res.json(generic);
    } catch (error) {
        // Even a server error must not leak whether the account exists.
        console.error(`[auth] forgot-password failed: ${error.message}`);
        res.json(generic);
    }
};

// @desc    Complete a password reset with the emailed token
// @route   POST /api/auth/reset-password
// @access  Public (the token is the credential)
const resetPassword = async (req, res) => {
    try {
        const { token, password } = req.body || {};
        if (!token || !password) {
            return res.status(400).json({ message: 'A reset token and a new password are required.' });
        }
        if (String(password).length < 6) {
            return res.status(400).json({ message: 'The new password must be at least 6 characters.' });
        }

        const user = await User.findOne({
            passwordResetTokenHash: hashResetToken(token),
            passwordResetExpires: { $gt: new Date() },
            ...NOT_DELETED,
        }).select('+passwordResetTokenHash');
        if (!user) {
            return res.status(400).json({
                message: 'This reset link is invalid or has expired. Request a new one.',
            });
        }
        if (user.role === 'Customer' || user.isActive === false) {
            return res.status(400).json({
                message: 'This reset link is invalid or has expired. Request a new one.',
            });
        }

        // The pre-save hook bcrypt-hashes the new password; clearing the
        // token fields makes the link single-use.
        user.password = String(password);
        user.tokenVersion = (user.tokenVersion || 0) + 1;
        user.passwordResetTokenHash = null;
        user.passwordResetExpires = null;
        await user.save();

        res.json({ message: 'Your password has been reset. You can now sign in with your new password.' });
    } catch (error) {
        sendError(res, error, 500);
    }
};

// POST /api/auth/logout — ends every session for this account
// server-side by bumping the token generation.
const logout = async (req, res) => {
    try {
        const User = require('../models/User');
        await User.updateOne(
            { _id: req.user._id },
            { $inc: { tokenVersion: 1 } },
        );
        require('../utils/sessionCookie').clearSessionCookie(req, res);
        return res.json({ ok: true });
    } catch (error) {
        return sendError(res, error, 500);
    }
};

module.exports = {
    loginAdmin,
    logout,
    forgotPassword,
    resetPassword,
    verifyTwoFactorLogin,
    enrollSetupTwoFactor,
    enrollConfirmTwoFactor,
    twoFactorStatus,
    setupTwoFactor,
    enableTwoFactor,
    disableTwoFactor,
    regenerateRecoveryCodes
};
