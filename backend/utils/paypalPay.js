// PayPal Checkout — the PAYMENT category's second runtime consumer
// (after Stripe). Mirrors utils/stripePay.js exactly in shape:
//
//   * Credentials resolve through the SAME single gate every service
//     uses (config/services): the connected PayPal entry in the
//     Setting document's integrations. VALUES live only in the
//     database; the API base is the ENTRY's stored baseUrl when one
//     is saved, else the definition's mode map (Sandbox default).
//   * Money truth NEVER comes from the browser: the shopper is sent
//     to PayPal's hosted approval page, and on return the backend
//     re-reads the PayPal order from PayPal's own API, verifies it
//     names THIS order (custom_id) for THIS amount, and only then
//     captures it. The order is marked paid only when PayPal's
//     capture answers COMPLETED.
//   * Raw HTTP (fetch) with the provider's own OAuth2
//     client-credentials flow — no SDK, exactly like the Stripe
//     consumer's raw form-encoded calls.
//
// Surfaces (wired in controllers/storefrontController.js):
//   POST /api/storefront/orders/:id/paypal-session  → { url }
//   POST /api/storefront/orders/:id/paypal-capture  → verifies +
//        captures, marks the order paid on COMPLETED only.
const Setting = require('../models/Setting');
const { allEntries, getDefinition } = require('../config/services');

/**
 * Resolves the store's usable PayPal configuration, or null when
 * PayPal cannot take a payment right now (no connected entry, or the
 * client id / secret are missing). The baseUrl is the ENTRY's stored
 * one when present (the single source, like every consumer), else
 * the definition's base for the entry's Mode field.
 */
const resolvePaypalCheckout = async () => {
    const settings = await Setting.findOne().sort({ createdAt: 1 }).lean();
    const entries = allEntries(settings);
    const entry = entries.find(
        (candidate) =>
            candidate.subService === 'paypal' &&
            candidate.isConnected &&
            String(candidate.values.clientId || '').trim() !== '' &&
            String(candidate.values.clientSecret || '').trim() !== '',
    );
    if (!entry) return null;
    const definition = getDefinition('paypal');
    let baseUrl = String(entry.baseUrl || '').trim();
    if (!baseUrl) {
        const mode = String(entry.values.mode || 'Sandbox');
        baseUrl =
            definition?.baseUrl?.map?.[mode] ||
            definition?.baseUrl?.default ||
            'https://api-m.sandbox.paypal.com';
    }
    return {
        clientId: String(entry.values.clientId).trim(),
        clientSecret: String(entry.values.clientSecret).trim(),
        webhookId: String(entry.values.webhookId || '').trim(),
        baseUrl: baseUrl.replace(/\/+$/, ''),
    };
};

/** Whether PayPal payment can be offered to shoppers at all. */
const isPaypalCheckoutAvailable = async () => (await resolvePaypalCheckout()) !== null;

/**
 * The payment-method NAME that means "pay with PayPal": the shop's
 * payment methods are free-text names, and the name is the only link
 * between a method and the PayPal service entry (same rule as
 * Stripe's isStripePaymentMethod).
 */
const isPaypalPaymentMethod = (name) => String(name || '').trim().toLowerCase() === 'paypal';

const paypalFetch = async ({ config, path, method = 'POST', token, json, orderNumber }) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let response;
    try {
        response = await fetch(`${config.baseUrl}${path}`, {
            method,
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
            },
            body: json !== undefined ? JSON.stringify(json) : undefined,
            signal: controller.signal,
        });
    } catch (error) {
        console.error(`PayPal request failed for order ${orderNumber}:`, error?.message || error);
        throw new Error('PayPal request could not be completed.');
    } finally {
        clearTimeout(timer);
    }
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
        console.error(
            `PayPal refused a request for order ${orderNumber}:`,
            payload?.message || payload?.name || `HTTP ${response.status}`,
        );
        throw new Error('PayPal refused the request.');
    }
    return payload;
};

/** OAuth2 client-credentials access token for the PayPal API. */
const getAccessToken = async (config, orderNumber) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let response;
    try {
        response = await fetch(`${config.baseUrl}/v1/oauth2/token`, {
            method: 'POST',
            headers: {
                Authorization: `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64')}`,
                'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: 'grant_type=client_credentials',
            signal: controller.signal,
        });
    } catch (error) {
        console.error(`PayPal token request failed for order ${orderNumber}:`, error?.message || error);
        throw new Error('PayPal authentication could not be completed.');
    } finally {
        clearTimeout(timer);
    }
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload?.access_token) {
        console.error(
            `PayPal refused a token request for order ${orderNumber}:`,
            payload?.error_description || payload?.error || `HTTP ${response.status}`,
        );
        throw new Error('PayPal authentication was refused.');
    }
    return payload.access_token;
};

/**
 * Creates a PayPal order (intent CAPTURE) for a placed store order.
 * Returns { id, url } — the hosted approval page. The PayPal order
 * carries this order's id in custom_id and its number in
 * reference_id, which the capture step verifies before taking money.
 */
const createPaypalOrder = async ({ config, order, currency, origin }) => {
    const orderId = String(order._id);
    const orderNumber = String(order.orderNumber);
    const token = await getAccessToken(config, orderNumber);
    const payload = await paypalFetch({
        config,
        path: '/v2/checkout/orders',
        token,
        orderNumber,
        json: {
            intent: 'CAPTURE',
            purchase_units: [
                {
                    reference_id: orderNumber,
                    custom_id: orderId,
                    description: `Order ${orderNumber}`,
                    amount: {
                        currency_code: String(currency || 'USD').toUpperCase(),
                        value: (Number(order.total) || 0).toFixed(2),
                    },
                },
            ],
            application_context: {
                return_url: `${origin}/paypal/return?orderId=${orderId}`,
                cancel_url: `${origin}/paypal/return?orderId=${orderId}&cancelled=1`,
                user_action: 'PAY_NOW',
            },
        },
    });
    const approve = (payload?.links || []).find((link) => link.rel === 'approve');
    if (!payload?.id || !approve?.href) {
        console.error(`PayPal created an order without an approval link for ${orderNumber}:`, payload);
        throw new Error('PayPal order could not be created.');
    }
    return { id: payload.id, url: approve.href };
};

/**
 * Verifies + captures a PayPal order for a store order. The PayPal
 * order is RE-READ from PayPal first: it must name this order
 * (custom_id), carry the exact order total, and be in a capturable
 * state (APPROVED, or already COMPLETED by an earlier capture — the
 * retry case). Only a capture answering COMPLETED is money.
 * Returns { captureId, status } with status 'COMPLETED' on success.
 */
const capturePaypalOrder = async ({ config, order, paypalOrderId, currency }) => {
    const orderId = String(order._id);
    const orderNumber = String(order.orderNumber);
    const token = await getAccessToken(config, orderNumber);

    const read = await paypalFetch({
        config, path: `/v2/checkout/orders/${encodeURIComponent(paypalOrderId)}`, method: 'GET', token, orderNumber,
    });
    const unit = (read?.purchase_units || [])[0] || {};
    if (String(unit.custom_id || '') !== orderId) {
        console.error(`PayPal order ${paypalOrderId} does not name store order ${orderNumber} (custom_id mismatch).`);
        throw new Error('This PayPal payment does not belong to this order.');
    }
    const expected = (Number(order.total) || 0).toFixed(2);
    const offered = String(unit.amount?.value || '');
    const offeredCurrency = String(unit.amount?.currency_code || '');
    if (offered !== expected || offeredCurrency !== String(currency || 'USD').toUpperCase()) {
        console.error(
            `PayPal order ${paypalOrderId} amount ${offered} ${offeredCurrency} != order ${orderNumber} total ${expected}.`,
        );
        throw new Error('The PayPal payment amount does not match this order.');
    }
    if (read.status === 'COMPLETED') {
        const capture = unit.payments?.captures?.[0] || {};
        return { captureId: String(capture.id || paypalOrderId), status: 'COMPLETED' };
    }
    if (read.status !== 'APPROVED') {
        throw new Error(`PayPal payment is not ready to capture (state: ${read.status || 'unknown'}).`);
    }
    const captured = await paypalFetch({
        config, path: `/v2/checkout/orders/${encodeURIComponent(paypalOrderId)}/capture`, token, orderNumber, json: {},
    });
    const captureUnit = (captured?.purchase_units || [])[0] || {};
    const capture = captureUnit.payments?.captures?.[0] || {};
    if (captured?.status !== 'COMPLETED' || !capture.id) {
        console.error(`PayPal capture for order ${orderNumber} did not complete:`, captured?.status);
        throw new Error('PayPal capture did not complete.');
    }
    return { captureId: String(capture.id), status: 'COMPLETED' };
};

/**
 * Refunds a captured PayPal payment IN FULL (mirrors stripePay.createRefund).
 * The capture is RE-READ first; the refund posts to
 * /v2/payments/captures/:id/refund with an idempotency key (order id).
 * Only a refund answering COMPLETED counts as refunded. Returns
 * { id, status, amount, currency } with status 'COMPLETED'|'PENDING'|'FAILED'.
 */
const refundPaypalCapture = async ({ config, order, currency, amount, settlementKey }) => {
    const orderNumber = String(order.orderNumber);
    const captureId = String(order.paymentId || '').trim();
    if (!captureId || /^PPORDER/i.test(captureId)) {
        // paymentId holds a capture id after capture; a PayPal ORDER id is not refundable directly.
        if (!captureId) throw new Error('This order has no PayPal capture to refund.');
    }
    const token = await getAccessToken(config, orderNumber);
    // Re-read capture state (honest failure if it does not exist).
    const capture = await paypalFetch({ config, path: `/v2/payments/captures/${encodeURIComponent(captureId)}`, method: 'GET', token, orderNumber });
    if (String(capture?.status || '') === 'REFUNDED') {
        return { id: String(capture.id || captureId), status: 'COMPLETED', amount: Number(capture.amount?.value) || Number(order.total) || 0, currency: String(capture.amount?.currency_code || currency || 'USD').toUpperCase() };
    }
    let payload;
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 15000);
    try {
        const response = await fetch(`${config.baseUrl}/v2/payments/captures/${encodeURIComponent(captureId)}/refund`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'PayPal-Request-Id': settlementKey || `refund-${String(order._id)}` },
            // Amount-capped settlement: a remainder below the order
            // total is sent explicitly; no amount = full refund.
            body: JSON.stringify(amount != null && Number.isFinite(Number(amount))
                ? { amount: { value: Number(amount).toFixed(2), currency_code: String(currency || 'USD').toUpperCase() } }
                : {}),
            signal: controller.signal,
        });
        payload = await response.json().catch(() => null);
        if (!response.ok) throw new Error('PayPal refused the refund.');
    } catch (e) { throw e instanceof Error && e.message === 'PayPal refused the refund.' ? e : new Error('PayPal request could not be completed.'); }
    finally { clearTimeout(timer); }
    if (!payload?.id) throw new Error('PayPal returned no refund — the refund was not recorded.');
    const st = String(payload.status || '').toUpperCase();
    return { id: String(payload.id), status: st === 'COMPLETED' ? 'COMPLETED' : st === 'PENDING' ? 'PENDING' : 'FAILED', amount: Number(payload.amount?.value) || Number(order.total) || 0, currency: String(payload.amount?.currency_code || currency || 'USD').toUpperCase() };
};

/**
 * Verifies a webhook delivery with PayPal's own
 * verify-webhook-signature API. Returns true only on SUCCESS.
 * Needs the Webhook ID from the PayPal dashboard saved on the entry.
 */
const verifyPaypalWebhook = async (config, headers, event) => {
    if (!config?.webhookId) return false;
    const token = await getAccessToken(config, 'webhook');
    const payload = await paypalFetch({
        config,
        path: '/v1/notifications/verify-webhook-signature',
        token,
        orderNumber: 'webhook',
        json: {
            auth_algo: headers['paypal-auth-algo'],
            cert_url: headers['paypal-cert-url'],
            transmission_id: headers['paypal-transmission-id'],
            transmission_sig: headers['paypal-transmission-sig'],
            transmission_time: headers['paypal-transmission-time'],
            webhook_id: config.webhookId,
            webhook_event: event,
        },
    });
    return payload?.verification_status === 'SUCCESS';
};

module.exports = {
    resolvePaypalCheckout,
    verifyPaypalWebhook,
    isPaypalCheckoutAvailable,
    isPaypalPaymentMethod,
    createPaypalOrder,
    capturePaypalOrder,
    refundPaypalCapture,
};
