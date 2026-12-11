// TOTP verification with replay prevention.
//
// A code is valid for its whole 30-second step plus the ±1-step
// clock-drift window — without a claim, the same code could be
// replayed for up to ~90 seconds (a second login, a disable, a
// recovery-code regeneration). verifyAndClaimTotp therefore:
//   1. resolves WHICH step the submitted code belongs to
//      (authenticator.checkDelta), and
//   2. atomically claims that step on the user record
//      (twoFactorLastUsedStep only ever moves forward).
// A code whose step was already claimed — or an older step presented
// after a newer one was used — is refused, and two concurrent
// presentations of the same code cannot both win the claim.
const { authenticator } = require('otplib');
authenticator.options = { window: 1 };

const STEP_SECONDS = 30;

const currentStep = (nowMs = Date.now()) => Math.floor(nowMs / 1000 / STEP_SECONDS);

/**
 * Verify `code` against the user's secret and claim its step.
 * `user` must carry _id and twoFactorSecret. Returns true only when
 * the code is valid AND its step had not been used before.
 */
const verifyAndClaimTotp = async (User, user, code) => {
    const submitted = String(code ?? '').trim();
    if (!user?._id || !user.twoFactorSecret || !submitted) return false;
    let delta;
    try {
        delta = authenticator.checkDelta(submitted, user.twoFactorSecret);
    } catch {
        return false;
    }
    if (delta === null || delta === undefined) return false;
    const step = currentStep() + delta;
    const claimed = await User.updateOne(
        {
            _id: user._id,
            $or: [
                { twoFactorLastUsedStep: { $lt: step } },
                { twoFactorLastUsedStep: null },
                { twoFactorLastUsedStep: { $exists: false } },
            ],
        },
        { $set: { twoFactorLastUsedStep: step } },
    );
    if (claimed.modifiedCount === 1) {
        user.twoFactorLastUsedStep = step;
        return true;
    }
    return false;
};

module.exports = { verifyAndClaimTotp, currentStep, STEP_SECONDS };
