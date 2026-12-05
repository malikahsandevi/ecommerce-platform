// Payment providers — the ONE place that decides which payment
// methods the storefront may offer and which online gateways may
// take money (Phase A abstraction).
//
// Three providers exist:
//   cod     — Cash on Delivery. Built into the order flow; ALWAYS
//             enabled, always offered, always first/default.
//   stripe  — card payments via the configured Stripe entry.
//   paypal  — payments via the configured PayPal entry.
//
// An online provider is CHECKOUT-AVAILABLE only when BOTH hold:
//   1. its enable flag on the Setting document is explicitly true
//      (Setting.paymentGateways.stripeEnabled / .paypalEnabled —
//      both default false, so a fresh store is COD-only), AND
//   2. it is CONFIGURED — the existing resolvers in utils/stripePay
//      and utils/paypalPay find a connected entry with credentials.
// Disabling a provider never deletes its code, keys or webhook:
// re-enabling the flag restores it exactly as it was.
const Setting = require('../../models/Setting');
const { resolveStripeCheckout, isStripePaymentMethod } = require('../stripePay');
const { resolvePaypalCheckout, isPaypalPaymentMethod } = require('../paypalPay');
const { isCodPayment } = require('../shipping');

/** The stored enable flags (both false unless explicitly set true). */
const getPaymentGateways = async () => {
    const settings = await Setting.findOne().sort({ createdAt: 1 }).select('paymentGateways').lean();
    return {
        stripeEnabled: settings?.paymentGateways?.stripeEnabled === true,
        paypalEnabled: settings?.paymentGateways?.paypalEnabled === true,
    };
};

/** True only when the provider's Setting flag is explicitly on.
 *  COD has no flag — it is always enabled. */
const isProviderEnabled = async (providerId) => {
    if (providerId === 'cod') return true;
    const flags = await getPaymentGateways();
    if (providerId === 'stripe') return flags.stripeEnabled;
    if (providerId === 'paypal') return flags.paypalEnabled;
    return false;
};

/** The provider's live gateway config when it is BOTH enabled and
 *  configured, else null. This is the resolver checkout code must
 *  use — resolveStripeCheckout / resolvePaypalCheckout alone know
 *  nothing about the enable flags. */
const resolveStripeIfEnabled = async () => {
    if (!(await isProviderEnabled('stripe'))) return null;
    return resolveStripeCheckout();
};

const resolvePaypalIfEnabled = async () => {
    if (!(await isProviderEnabled('paypal'))) return null;
    return resolvePaypalCheckout();
};

/** True when the provider may take a payment right now. */
const isProviderAvailable = async (providerId) => {
    if (providerId === 'cod') return true;
    if (providerId === 'stripe') return (await resolveStripeIfEnabled()) !== null;
    if (providerId === 'paypal') return (await resolvePaypalIfEnabled()) !== null;
    return false;
};

/** Which provider a stored order payment-method NAME belongs to. */
const providerIdForPaymentMethod = (paymentMethod) => {
    if (isStripePaymentMethod(paymentMethod)) return 'stripe';
    if (isPaypalPaymentMethod(paymentMethod)) return 'paypal';
    if (isCodPayment(paymentMethod)) return 'cod';
    return null;
};

module.exports = {
    getPaymentGateways,
    isProviderEnabled,
    isProviderAvailable,
    resolveStripeIfEnabled,
    resolvePaypalIfEnabled,
    providerIdForPaymentMethod,
};
