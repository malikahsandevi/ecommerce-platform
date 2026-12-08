const { Setting } = require('../models');

// ── Staff two-factor enforcement policy (owner's order, 2026-12-08) ──
// Whether staff logins must pass the second factor lives in the
// Settings store (Setting.security.twoFactorRequired) and is managed
// from Settings → Users & Roles by a Super Admin. This reader is the
// ONE place the auth flow consults:
//
//  • FRESH READ, NO CACHE — the settings document is queried on every
//    call, exactly like the platform's other settings readers
//    (autoBackupController.getSettingsDoc, credentials). There is no
//    in-memory copy to go stale: a toggle change is effective at the
//    very next login attempt, on every instance.
//
//  • DEFAULT TRUE — a missing document or a document that predates
//    the field means enforcement ON, the behaviour the store has
//    always run. The switch can only relax logins when a Super Admin
//    has explicitly turned it off.
//
// Storefront (customer) auth never imports this — the flag governs
// the ADMIN panel's staff logins only.

/** The policy as a stored settings document states it. */
const twoFactorRequiredOf = (doc) => {
    const security = doc?.security?.toObject ? doc.security.toObject() : doc?.security || {};
    return security.twoFactorRequired !== false;
};

/** Live read for the login flow: true = 2FA enforced for staff. */
const isTwoFactorRequired = async () => {
    const doc = await Setting.findOne().sort({ createdAt: 1 }).select('security').lean();
    return twoFactorRequiredOf(doc);
};

module.exports = { twoFactorRequiredOf, isTwoFactorRequired };
