const express = require('express');
const Setting = require('../models/Setting');
const { paletteById, paletteByPrimary, resolvePaletteId } = require('../config/palettes');
const { protect, optionalProtect } = require('../middleware/auth');
const { syncReservations } = require('../utils/reservations');
const { requireStaff } = require('../middleware/admin');
const { requirePermission } = require('../middleware/permissions');
const { orderLimiter, paymentLimiter, guestTrackLimiter } = require('../middleware/rateLimit');
const { sendError } = require('../utils/apiError');
const {
    getStoreConfig,
    getCatalogProducts,
    getCatalogProductBySlug,
    lookupCatalogProducts,
    getCatalogCategories,
    getProductReviews,
    getShippingOptions,
    quoteCart,
    placeOrder,
    createStripeSession,
    createStripePaymentIntent,
    verifyStripePayment,
    createPaypalSession,
    capturePaypalPayment,
    trackOrder,
    trackGuestOrder,
    trackSignInGate,
    reviewSignInGate,
    submitReview,
    toggleHelpfulVote,
    requireCustomer,
    registerCustomer,
    loginCustomer,
    verifyCustomerTwoFactor,
    setupCustomerTwoFactor,
    enableCustomerTwoFactor,
    disableCustomerTwoFactor,
    customerTwoFactorStatus,
    forgotCustomerPassword,
    resetCustomerPassword,
    getMe,
    updateMe,
    updateMyAvatar,
    changeMyPassword,
    updateCart,
    updateWishlist,
    getMyOrders,
    getMyOrder,
    getMyReviews,
    getOffers,
    getMyOffers,
} = require('../controllers/storefrontController');

const router = express.Router();

// PUBLIC (no auth): the customer storefront reads its theme palette
// from here. ONE palette colours the storefront AND the admin panel
// together (Settings → Appearance → Theme Colors), so this returns
// the same palette the panel resolved: its id and its four role
// colors. Resolution: the kept palette id wins; the legacy
// storefront/admin hexes migrate by primary-color match; otherwise
// the default palette. Nothing else about the settings document is
// exposed — palette ids and brand colors are not sensitive.
// The response also carries the admin's universal theme MODE
// (resolved exactly like the panel's applyAppearance: the `mode`
// field wins, the legacy `theme` select maps Dark/Light, System and
// unset resolve to null). The admin's root layout reads this endpoint
// SERVER-side so the set palette + mode are the first painted frame
// on every device — the login screens included — instead of only
// reaching the panel through the auth-gated appearance fetch after
// sign-in (the orange login popup + startup blink defect). A
// dark/light preference is not sensitive either.
router.get('/theme', async (req, res) => {
    try {
        const settings = await Setting.findOne().sort({ createdAt: 1 }).select('appearance').lean();
        const resolvedPaletteId = resolvePaletteId(settings?.appearance);
        const palette = paletteById(resolvedPaletteId);
        const appearance = settings?.appearance;
        const mode =
            appearance?.mode === 'dark' || appearance?.mode === 'light'
                ? appearance.mode
                : appearance?.theme === 'Dark'
                  ? 'dark'
                  : appearance?.theme === 'Light'
                    ? 'light'
                    : null;
        res.json({
            palette: palette.id,
            colors: { ...palette.dark },
            colorsLight: { ...palette.light },
            mode,
            // Whether the palette came from stored settings (a kept
            // palette id or a legacy hex) rather than the default —
            // the admin layout only lets the document's palette paint
            // over a device's own stores when something was actually
            // set, so a never-configured store renders exactly as
            // before. (resolvePaletteId itself falls back to the
            // default id, so "kept" is judged from the raw fields.)
            kept:
                (typeof appearance?.palette === 'string' && !!paletteById(appearance.palette)) ||
                !!paletteByPrimary(appearance?.adminColor) ||
                !!paletteByPrimary(appearance?.storefrontColor),
        });
    } catch (error) {
        sendError(res, error, 500);
    }
});

// PUBLIC: the store's public identity + formatting (name, logo,
// currency, timezone, contact) and the enabled payment method names.
// Allowlisted in the controller — nothing else from Settings leaks.
router.get('/config', getStoreConfig);

// PUBLIC catalog: published products only, slug URLs, approved
// reviews only. The raw /api/products + /api/reviews payloads are
// the admin's (every status); these are the shopper's.
// PUBLIC offers: only the coupons flagged "Show on storefront".
router.get('/offers', getOffers);

router.get('/products', getCatalogProducts);
router.post('/products/lookup', lookupCatalogProducts);
router.get('/products/:slug', getCatalogProductBySlug);
router.get('/products/:id/reviews', getProductReviews);
router.get('/categories', getCatalogCategories);

// PUBLIC commerce: delivery choices, a server-priced cart quote,
// and guest/signed-in checkout (through the admin's own
// createOrder). Order tracking and review submission are NOT
// public — both are account-only and guarded below.
router.get('/shipping-options', getShippingOptions);
router.post('/quote', paymentLimiter, quoteCart);

// Newsletter signup from the storefront band. Public + rate-capped
// by the order limiter; one row per email, re-subscribing
// reactivates. Staff read the list through GET /newsletter (below,
// permission-gated in the customers module sense: staff only).
router.post('/newsletter', orderLimiter, async (req, res) => {
    try {
        const email = String(req.body?.email || '').trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return res.status(400).json({ message: 'Enter a valid email address.' });
        }
        const NewsletterSubscriber = require('../models/NewsletterSubscriber');
        await NewsletterSubscriber.findOneAndUpdate(
            { email },
            { $set: { active: true, source: 'storefront' } },
            { upsert: true },
        );
        return res.status(201).json({ ok: true, message: 'Subscribed.' });
    } catch (error) {
        return sendError(res, error, 500);
    }
});

// Subscriber emails are customer data: staff alone is not enough —
// the caller must hold Customers view, like every other customer read.
router.get('/newsletter/subscribers', protect, requireStaff, requirePermission('Customers', 'view'), async (req, res) => {
    try {
        const NewsletterSubscriber = require('../models/NewsletterSubscriber');
        const subscribers = await NewsletterSubscriber.find({ active: true })
            .sort({ createdAt: -1 })
            .limit(1000)
            .lean();
        return res.json({ subscribers, total: subscribers.length });
    } catch (error) {
        return sendError(res, error, 500);
    }
});

router.post('/newsletter/unsubscribe', orderLimiter, async (req, res) => {
    try {
        const email = String(req.body?.email || '').trim().toLowerCase();
        const NewsletterSubscriber = require('../models/NewsletterSubscriber');
        await NewsletterSubscriber.updateOne({ email }, { $set: { active: false } });
        return res.json({ ok: true });
    } catch (error) {
        return sendError(res, error, 500);
    }
});

// Cart stock holds: the storefront syncs the whole cart whenever it
// changes; quantities are held for this shopper for 30 minutes
// (refreshed each sync) and capped at what is actually available
// after other shoppers' holds. Guests identify with a random id
// kept in their browser; signed-in shoppers hold under their account.
router.post('/reservations', optionalProtect, async (req, res) => {
    try {
        const guestId = String(req.body?.guestId || '');
        const holderKey = req.user
            ? `user:${req.user._id}`
            : /^[a-zA-Z0-9-]{8,64}$/.test(guestId)
              ? `guest:${guestId}`
              : null;
        if (!holderKey) {
            return res.status(400).json({ message: 'A guest id is required.' });
        }
        const { granted, expiresAt } = await syncReservations(
            holderKey,
            req.body?.items,
        );
        return res.json({ items: granted, expiresAt });
    } catch (error) {
        return sendError(res, error, 500);
    }
});
router.post('/orders', orderLimiter, placeOrder);
// Online card payment: opens a Stripe Checkout session for a placed
// order whose method is the Stripe entry (amount/identity server-side
// only; the webhook in routes/payments.js settles it to Paid).
router.post('/orders/:id/stripe-session', paymentLimiter, createStripeSession);
// Embedded card payment at checkout (the session route above now
// serves the pay-later Pay actions on the account/track pages).
router.post('/orders/:id/stripe-intent', paymentLimiter, createStripePaymentIntent);
// Direct verification on the shopper's return/landing: the backend
// re-reads the PaymentIntent from Stripe and settles the order
// itself, so a paid order never waits on webhook delivery alone.
router.post('/orders/:id/stripe-verify', paymentLimiter, verifyStripePayment);
// PayPal: hosted approval session + verified capture on return
// (the backend re-reads the PayPal order and captures it; the
// browser's word alone never marks an order paid).
router.post('/orders/:id/paypal-session', paymentLimiter, createPaypalSession);
router.post('/orders/:id/paypal-capture', paymentLimiter, capturePaypalPayment);
// Order tracking is account-only: the gate gives a guest the human
// refusal, then the standard customer guard stack applies and the
// controller checks the order actually belongs to the caller.
router.post('/track', trackSignInGate, protect, requireCustomer, trackOrder);
// Guest tracking (Phase A): PUBLIC, no sign-in gate — the caller
// proves ownership with the order number + the checkout email or
// phone, every failure answers the identical 404, and the endpoint
// carries its own tight rate limit (10/min/IP).
router.post('/track-guest', guestTrackLimiter, trackGuestOrder);
// Reviews are account-only: the gate gives a guest the human
// refusal, then the standard customer guard stack applies and
// the review is attributed to the signed-in account.
router.post('/reviews', reviewSignInGate, protect, requireCustomer, submitReview);
router.post('/reviews/:id/helpful', reviewSignInGate, protect, requireCustomer, toggleHelpfulVote);

// Customer accounts: register + login (no staff 2FA — that flow is
// the admin panel's), then the token-guarded account area. `protect`
// verifies the shared session JWT; requireCustomer scopes it to
// Customer accounts.
router.post('/auth/register', registerCustomer);
router.post('/auth/login', loginCustomer);
router.post('/auth/2fa/verify', verifyCustomerTwoFactor);
// Server-side logout: bumps the account's token generation so every
// earlier session token dies immediately.
router.post('/auth/logout', protect, requireCustomer, async (req, res) => {
    try {
        const User = require('../models/User');
        await User.updateOne({ _id: req.user._id }, { $inc: { tokenVersion: 1 } });
        require('../utils/sessionCookie').clearSessionCookie(req, res);
        return res.json({ ok: true });
    } catch (error) {
        return sendError(res, error, 500);
    }
});
router.post('/auth/forgot-password', forgotCustomerPassword);
router.post('/auth/reset-password', resetCustomerPassword);
router.get('/me', protect, requireCustomer, getMe);
router.put('/me', protect, requireCustomer, updateMe);
router.post('/me/avatar', protect, requireCustomer, updateMyAvatar);
router.put('/me/password', protect, requireCustomer, changeMyPassword);
router.put('/me/cart', protect, requireCustomer, updateCart);
router.get('/me/2fa', protect, requireCustomer, customerTwoFactorStatus);
const accountSettings = require('../controllers/accountSettingsController');
router.get('/me/stats', protect, requireCustomer, accountSettings.getAccountStats);
router.put('/me/notification-prefs', protect, requireCustomer, accountSettings.updateNotificationPrefs);
router.get('/me/cards', protect, requireCustomer, accountSettings.listSavedCards);
router.post('/me/cards', protect, requireCustomer, accountSettings.addSavedCard);
router.delete('/me/cards/:id', protect, requireCustomer, accountSettings.deleteSavedCard);
router.put('/me/cards/:id/default', protect, requireCustomer, accountSettings.setDefaultCard);
router.get('/me/sessions', protect, requireCustomer, accountSettings.listLoginSessions);
router.post('/me/sessions/revoke-all', protect, requireCustomer, accountSettings.revokeAllSessions);
router.post('/me/delete-account', protect, requireCustomer, accountSettings.deleteMyAccount);
router.post('/me/2fa/setup', protect, requireCustomer, setupCustomerTwoFactor);
router.post('/me/2fa/enable', protect, requireCustomer, enableCustomerTwoFactor);
router.post('/me/2fa/disable', protect, requireCustomer, disableCustomerTwoFactor);
router.put('/me/wishlist', protect, requireCustomer, updateWishlist);
router.get('/me/orders', protect, requireCustomer, getMyOrders);
router.get('/me/orders/:id', protect, requireCustomer, getMyOrder);
// Returns / RMA (Phase 11): own orders only, enforced in the controller.
const { createReturn, getOrderReturns, getMyReturns, cancelReturn } = require('../controllers/returnController');
router.post('/me/orders/:id/returns', protect, requireCustomer, createReturn);
router.get('/me/orders/:id/returns', protect, requireCustomer, getOrderReturns);
router.get('/me/returns', protect, requireCustomer, getMyReturns);
router.post('/me/returns/:id/cancel', protect, requireCustomer, cancelReturn);
router.get('/me/reviews', protect, requireCustomer, getMyReviews);
router.get('/me/offers', protect, requireCustomer, getMyOffers);

module.exports = router;
