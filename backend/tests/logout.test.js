// Server-side logout (2026-12-11): logging out bumps the account's
// token generation, so every earlier session token dies at once.
const { api, seedIds, bearer, staffLogin } = require('./helpers');

describe('server-side logout', () => {
    test('staff token dies after logout', async () => {
        const ids = seedIds();
        const token = await staffLogin(ids.saEmail, ids.password);
        const before = await api().get('/api/errors').set(bearer(token));
        expect(before.status).toBe(200);
        const out = await api().post('/api/auth/logout').set(bearer(token));
        expect(out.status).toBe(200);
        const after = await api().get('/api/errors').set(bearer(token));
        expect(after.status).toBe(401);
        // A fresh login works and carries the new generation.
        // (Reset the enrolment the first login created so the
        // helper can sign in again without a TOTP secret.)
        const User = require('../models/User');
        await User.updateOne(
            { email: ids.saEmail },
            { $set: { twoFactorRequired: false }, $unset: { twoFactorSecret: '' } },
        );
        const token2 = await staffLogin(ids.saEmail, ids.password);
        const again = await api().get('/api/errors').set(bearer(token2));
        expect(again.status).toBe(200);
    });
});
