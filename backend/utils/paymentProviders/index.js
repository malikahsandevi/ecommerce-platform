// Payment providers — the ONE place that decides which payment
// methods the storefront may offer and which online gateways may
// take money.
//
// Three providers exist:
//   cod     — Cash on Delivery. Built into the order flow; ALWAYS
//             enabled, always offered, always first/default.
//   stripe  — card payments via the configured Stripe entry.
//   paypal  — payments via the configured PayPal entry.
//
// SINGLE SOURCE OF TRUTH (owner's order, 2026-12-07): an online
// provider is CHECKOUT-AVAILABLE exactly when its service card in
// Settings → Payment Methods is CONFIGURED (its keys are stored)
// AND its card Active toggle is ON — which is precisely what the
// resolvers in utils/stripePay and utils/paypalPay already judge
// (connected entry + credentials present). There is no second
// switch: the Phase A Setting.paymentGateways flags duplicated the
// card toggle, so they were retired — the admin block is gone and
// nothing reads the stored flags any more (the schema field stays
// so old documents load and save untouched).
//
// Turning a card OFF (or clearing its keys) makes the gateway
// unavailable everywhere at once — config list, session endpoints,
// verification — and turning it back on restores it exactly as it
// was; no code, keys or webhook are ever deleted by toggling.
const { resolveStripeCheckout, isStripePaymentMethod } = require('../stripePay');
const { resolvePaypalCheckout, isPaypalPaymentMethod } = require('../paypalPay');
const { isCodPayment } = require('../shipping');

/** True when the provider may take a payment right now: COD
 *  always; an online gateway only while its service card is
 *  configured AND active (the resolver answering non-null IS that
 *  judgement — there is no separate flag left to consult). */
const isProviderEnabled = async (providerId) => {
    if (providerId === 'cod') return true;
    if (providerId === 'stripe') return (await resolveStripeCheckout()) !== null;
    if (providerId === 'paypal') return (await resolvePaypalCheckout()) !== null;
    return false;
};

/** The provider's live gateway config when it is configured AND
 *  its card is active, else null. This is the resolver checkout
 *  code must use. */
const resolveStripeIfEnabled = async () => resolveStripeCheckout();

const resolvePaypalIfEnabled = async () => resolvePaypalCheckout();

/** True when the provider may take a payment right now. Kept as
 *  the availability-spelled alias of isProviderEnabled — since the
 *  duplicate flag was retired the two questions are one. */
const isProviderAvailable = async (providerId) => isProviderEnabled(providerId);

/** Which provider a stored order payment-method NAME belongs to. */
const providerIdForPaymentMethod = (paymentMethod) => {
    if (isStripePaymentMethod(paymentMethod)) return 'stripe';
    if (isPaypalPaymentMethod(paymentMethod)) return 'paypal';
    if (isCodPayment(paymentMethod)) return 'cod';
    return null;
};

module.exports = {
    isProviderEnabled,
    isProviderAvailable,
    resolveStripeIfEnabled,
    resolvePaypalIfEnabled,
    providerIdForPaymentMethod,
};
