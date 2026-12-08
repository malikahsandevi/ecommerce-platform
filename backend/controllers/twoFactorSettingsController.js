const { Setting } = require('../models');
const { logActivity, actorExtra } = require('../utils/activity');
const { sendError } = require('../utils/apiError');
const { getSettingsDoc } = require('./autoBackupController');
const { twoFactorRequiredOf } = require('../utils/twoFactorPolicy');

// ── Staff two-factor enforcement switch (owner's order, 2026-12-08) ──
// 2FA was built mandatory for every staff account with no control:
// enrolment forced at login, a TOTP code owed on every sign-in. The
// owner asked for an on/off system. The switch lives in the Settings
// store (Setting.security.twoFactorRequired, default TRUE — the
// behaviour the store has always run) and is managed from
// Settings → Users & Roles — the section that administers staff
// accounts — NOT from the Security tab, which holds the caller's OWN
// authenticator and stays exactly as it is.
//
// Gates (on the routes, mirroring the backup schedule / order
// expiry): Super Admin only; the read sits behind the Settings entry
// lock; the write is a Settings save, so the caller's own password is
// verified per save by the Settings Lock gate before this runs.
// Every actual CHANGE is written to the ActivityLog. The login flow
// reads the flag fresh on every attempt (utils/twoFactorPolicy), so
// a change takes effect at the very next sign-in — nothing to flush.

const presentTwoFactorState = (doc) => ({
    required: twoFactorRequiredOf(doc),
});

// GET /api/settings/two-factor
const getTwoFactorSettings = async (req, res) => {
    try {
        const doc = await getSettingsDoc();
        return res.json(presentTwoFactorState(doc));
    } catch (error) {
        return sendError(res, error, 500);
    }
};

// PUT /api/settings/two-factor — { required: boolean }
const updateTwoFactorSettings = async (req, res) => {
    try {
        const { required } = req.body || {};
        if (required === undefined) {
            return res.status(400).json({ message: 'Say whether two-factor authentication is required (true or false).' });
        }
        const next = Boolean(required);
        let doc = await getSettingsDoc();
        if (!doc) doc = await Setting.create({});
        const previous = twoFactorRequiredOf(doc);
        doc.set('security.twoFactorRequired', next);
        await doc.save();
        if (previous !== next) {
            await logActivity(
                'STATUS_CHANGE',
                next
                    ? `${req.user.email} turned two-factor authentication ON for all staff logins`
                    : `${req.user.email} turned two-factor authentication OFF for staff logins (password-only sign-in)`,
                {},
                actorExtra(req, 'Users', 'two-factor'),
            );
        }
        return res.json(presentTwoFactorState(doc));
    } catch (error) {
        return sendError(res, error, 500);
    }
};

module.exports = {
    getTwoFactorSettings,
    updateTwoFactorSettings,
    presentTwoFactorState,
};
