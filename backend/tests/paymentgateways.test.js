// Payment gateway single-control (2026-12-07) + PC3-06 ownership.
//
// The Phase A paymentGateways flags were retired: a gateway is
// available exactly when its Settings → Payment Methods service
// CARD is configured (keys stored) AND its Active toggle is on.
// This file runs with the seed's flags at false/false unless a
// test sets them otherwise — everything that works here works
// through the card alone, and setting a flag true must NOT revive
// a card that is off or unconfigured.
//
// The Stripe/PayPal APIs are a local stub server; the entries'
// stored baseUrls point at it, exactly like the flowcheck stub
// pattern — resolution, sessions, verification and capture all
// run for real against it.
//
// PC3-06: the payment-session endpoints prove ownership first —
// a signed-in customer must own the order; a guest proves it
// with the order number + checkout email or phone. Failures
// answer the same 404 as a missing order.
const http = require('http');
const { api, seedIds, bearer, customerLogin, guestOrderBody, ADDRESS } = require('./helpers');
const Setting = require('../models/Setting');
const Order = require('../models/Order');

// ── Gateway stub ────────────────────────────────────────────────
const stubState = { intent: null, paypalAmount: null, paypalCustomId: null };
let stubServer;
let stubPort;

const stubHandler = (req, res) => {
    const send = (code, obj) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
    };
    const url = req.url || '';
    if (req.method === 'POST' && url === '/v1/payment_intents') {
        return send(200, { id: 'pi_stub_1', client_secret: 'pi_stub_1_secret_x' });
    }
    if (req.method === 'GET' && url.startsWith('/v1/payment_intents/')) {
        return send(200, stubState.intent || { id: 'pi_stub_1', status: 'requires_payment_method', amount: 0, currency: 'pkr', metadata: {} });
    }
    if (req.method === 'POST' && url === '/v1/checkout/sessions') {
        return send(200, { id: 'cs_stub_1', url: 'https://checkout.stripe.test/cs_stub_1' });
    }
    if (req.method === 'POST' && url === '/v1/oauth2/token') {
        return send(200, { access_token: 'stub-token', token_type: 'Bearer' });
    }
    if (req.method === 'POST' && url === '/v2/checkout/orders') {
        return send(201, { id: 'PP-STUB-1', links: [{ rel: 'approve', href: 'https://paypal.test/approve/PP-STUB-1' }] });
    }
    if (req.method === 'GET' && url.startsWith('/v2/checkout/orders/')) {
        return send(200, {
            id: 'PP-STUB-1',
            status: 'APPROVED',
            purchase_units: [{
                custom_id: stubState.paypalCustomId || '',
                amount: { value: stubState.paypalAmount || '0.00', currency_code: 'PKR' },
            }],
        });
    }
    if (req.method === 'POST' && url.endsWith('/capture')) {
        return send(200, {
            id: 'PP-STUB-1',
            status: 'COMPLETED',
            purchase_units: [{ payments: { captures: [{ id: 'CAP-STUB-1', status: 'COMPLETED' }] } }],
        });
    }
    return send(404, { error: { message: 'stub: unhandled route' } });
};

beforeAll(async () => {
    stubServer = http.createServer(stubHandler);
    await new Promise((resolve) => stubServer.listen(0, '127.0.0.1', resolve));
    stubPort = stubServer.address().port;
});

afterAll(async () => {
    if (stubServer) await new Promise((resolve) => stubServer.close(resolve));
});

// ── Setting shaping ─────────────────────────────────────────────
const setIntegrations = (entries) => Setting.updateOne({}, { $set: { integrations: entries } });
const setFlags = (stripeEnabled, paypalEnabled) =>
    Setting.updateOne({}, { $set: { paymentGateways: { stripeEnabled, paypalEnabled } } });

const stripeEntry = (overrides = {}) => ({
    usageType: 'PAYMENT',
    subService: 'stripe',
    serviceSlug: 'stripe-test',
    title: 'stripe test',
    baseUrl: `http://127.0.0.1:${stubPort}/v1`,
    isConnected: true,
    fields: { secretKey: 'sk_test_stub', publishableKey: 'pk_test_stub' },
    ...overrides,
});

const paypalEntry = (overrides = {}) => ({
    usageType: 'PAYMENT',
    subService: 'paypal',
    serviceSlug: 'paypal-test',
    title: 'paypal test',
    baseUrl: `http://127.0.0.1:${stubPort}`,
    isConnected: true,
    fields: { clientId: 'cid-stub', clientSecret: 'secret-stub', mode: 'Sandbox' },
    ...overrides,
});

const configMethods = async () => {
    const res = await api().get('/api/storefront/config');
    expect(res.status).toBe(200);
    return res.body;
};

// ── Order placement ─────────────────────────────────────────────
const placeCustomerOrder = async (token, email, paymentMethod) => {
    const res = await api().post('/api/storefront/orders')
        .set(bearer(token))
        .send({
            // The checkout page always sends the contact block,
            // signed in or not (the backend validates the phone
            // from it; the token decides the identity).
            customer: { firstName: 'Test', lastName: 'Customer', email, phone: '+92 300 1112223' },
            items: [{ product: seedIds().p1, quantity: 1 }],
            paymentMethod,
            shippingAddress: ADDRESS,
            shippingMethodId: 'std',
        });
    expect(res.status).toBe(201);
    return res.body;
};

const placeGuestOrder = async (paymentMethod) => {
    const res = await api().post('/api/storefront/orders')
        .send(guestOrderBody([{ product: seedIds().p2, quantity: 1 }], { paymentMethod }));
    expect(res.status).toBe(201);
    return res.body;
};

// ── Config gating: the card is the only switch ──────────────────
describe('store config gating', () => {
    test('flags true but NO service entries: nothing is offered', async () => {
        await setIntegrations([]);
        await setFlags(true, true);
        const body = await configMethods();
        expect(body.stripePayAvailable).toBe(false);
        expect(body.paymentMethods.map((m) => m.name)).toEqual(['Cash on Delivery']);
    });

    test('Stripe card configured + active offers Stripe even with its flag false', async () => {
        await setFlags(false, false);
        await setIntegrations([stripeEntry()]);
        const body = await configMethods();
        expect(body.stripePayAvailable).toBe(true);
        expect(body.stripePublishableKey).toBe('pk_test_stub');
        expect(body.paymentMethods.map((m) => m.name)).toContain('Stripe');
        expect(body.paymentMethods.map((m) => m.name)).toContain('Cash on Delivery');
    });

    test('Stripe card toggled OFF is not offered even with its flag true', async () => {
        await setFlags(true, true);
        await setIntegrations([stripeEntry({ isConnected: false })]);
        const body = await configMethods();
        expect(body.stripePayAvailable).toBe(false);
        expect(body.paymentMethods.map((m) => m.name)).not.toContain('Stripe');
    });

    test('Stripe card active but missing its secret key is not offered', async () => {
        await setIntegrations([stripeEntry({ fields: { secretKey: '', publishableKey: 'pk_test_stub' } })]);
        const body = await configMethods();
        expect(body.stripePayAvailable).toBe(false);
        expect(body.paymentMethods.map((m) => m.name)).not.toContain('Stripe');
    });

    test('PayPal card configured + active offers PayPal; card off removes it', async () => {
        await setFlags(false, false);
        await setIntegrations([paypalEntry()]);
        let body = await configMethods();
        expect(body.paymentMethods.map((m) => m.name)).toContain('PayPal');

        await setIntegrations([paypalEntry({ isConnected: false })]);
        body = await configMethods();
        expect(body.paymentMethods.map((m) => m.name)).not.toContain('PayPal');
    });
});

// ── Stripe sessions: gating + ownership ─────────────────────────
describe('stripe payment sessions', () => {
    let custAToken;
    let custBToken;
    let order; // custA's Stripe order
    let guestOrder; // guest Stripe order

    beforeAll(async () => {
        await setFlags(false, false);
        await setIntegrations([stripeEntry(), paypalEntry()]);
        custAToken = await customerLogin(seedIds().custAEmail, seedIds().password);
        custBToken = await customerLogin(seedIds().custBEmail, seedIds().password);
        order = await placeCustomerOrder(custAToken, seedIds().custAEmail, 'Stripe');
        guestOrder = await placeGuestOrder('Stripe');
    });

    test('a signed-in stranger is refused with the missing-order 404', async () => {
        const res = await api().post(`/api/storefront/orders/${order._id}/stripe-intent`)
            .set(bearer(custBToken)).send({});
        expect(res.status).toBe(404);
        expect(res.body.message).toBe('Order not found.');
    });

    test('no session and no guest proof is refused with the same 404', async () => {
        const res = await api().post(`/api/storefront/orders/${order._id}/stripe-intent`).send({});
        expect(res.status).toBe(404);
        expect(res.body.message).toBe('Order not found.');
    });

    test('a wrong guest proof is refused with the same 404', async () => {
        const res = await api().post(`/api/storefront/orders/${order._id}/stripe-intent`)
            .send({ orderNumber: order.orderNumber, email: 'stranger@test.local' });
        expect(res.status).toBe(404);
    });

    test('the owning customer opens an intent; the intent id is stored on the order', async () => {
        const res = await api().post(`/api/storefront/orders/${order._id}/stripe-intent`)
            .set(bearer(custAToken)).send({});
        expect(res.status).toBe(200);
        expect(res.body.clientSecret).toBe('pi_stub_1_secret_x');
        const stored = await Order.findById(order._id).lean();
        expect(stored.paymentId).toBe('pi_stub_1');
    });

    test('a guest opens an intent with order number + checkout email', async () => {
        const res = await api().post(`/api/storefront/orders/${guestOrder._id}/stripe-intent`)
            .send({ orderNumber: guestOrder.orderNumber, email: 'guest@test.local' });
        expect(res.status).toBe(200);
        expect(res.body.clientSecret).toBe('pi_stub_1_secret_x');
    });

    test('a guest opens an intent with order number + checkout phone', async () => {
        const res = await api().post(`/api/storefront/orders/${guestOrder._id}/stripe-intent`)
            .send({ orderNumber: guestOrder.orderNumber, phone: '0300 1112223' });
        expect(res.status).toBe(200);
    });

    test('a signed-in stranger cannot fall back to quoting the guest proof', async () => {
        const res = await api().post(`/api/storefront/orders/${guestOrder._id}/stripe-intent`)
            .set(bearer(custBToken))
            .send({ orderNumber: guestOrder.orderNumber, email: 'guest@test.local' });
        expect(res.status).toBe(404);
    });

    test('with the card removed the owner is refused 403 (gateway unavailable)', async () => {
        await setIntegrations([]);
        const res = await api().post(`/api/storefront/orders/${guestOrder._id}/stripe-intent`)
            .send({ orderNumber: guestOrder.orderNumber, email: 'guest@test.local' });
        expect(res.status).toBe(403);
        expect(res.body.message).toBe('This payment method is not available.');
        await setIntegrations([stripeEntry(), paypalEntry()]);
    });

    test('the owning customer opens a hosted session (pay-later path)', async () => {
        const hosted = await placeCustomerOrder(custAToken, seedIds().custAEmail, 'Stripe');
        const res = await api().post(`/api/storefront/orders/${hosted._id}/stripe-session`)
            .set(bearer(custAToken)).set('Origin', 'https://storefront.test').send({});
        expect(res.status).toBe(200);
        expect(res.body.url).toBe('https://checkout.stripe.test/cs_stub_1');
    });

    test('stripe-verify settles the order on Stripe\u2019s own record (flags false throughout)', async () => {
        stubState.intent = {
            id: 'pi_stub_1',
            status: 'succeeded',
            amount: Math.round(order.total * 100),
            currency: 'pkr',
            metadata: { orderId: String(order._id), orderNumber: order.orderNumber },
        };
        const res = await api().post(`/api/storefront/orders/${order._id}/stripe-verify`)
            .set(bearer(custAToken)).send({});
        expect(res.status).toBe(200);
        expect(res.body.paid).toBe(true);
        const stored = await Order.findById(order._id).lean();
        expect(stored.paymentStatus).toBe('paid');
    });

    test('stripe-verify refuses a signed-in stranger before judging anything', async () => {
        const other = await placeCustomerOrder(custAToken, seedIds().custAEmail, 'Stripe');
        await Order.updateOne({ _id: other._id }, { $set: { paymentId: 'pi_stub_1' } });
        const res = await api().post(`/api/storefront/orders/${other._id}/stripe-verify`)
            .set(bearer(custBToken)).send({});
        expect(res.status).toBe(404);
        const stored = await Order.findById(other._id).lean();
        expect(stored.paymentStatus).not.toBe('paid');
    });
});

// ── PayPal sessions + capture ───────────────────────────────────
describe('paypal payment sessions', () => {
    let custAToken;
    let custBToken;
    let order;

    beforeAll(async () => {
        await setFlags(false, false);
        await setIntegrations([stripeEntry(), paypalEntry()]);
        custAToken = await customerLogin(seedIds().custAEmail, seedIds().password);
        custBToken = await customerLogin(seedIds().custBEmail, seedIds().password);
        order = await placeCustomerOrder(custAToken, seedIds().custAEmail, 'PayPal');
    });

    test('a signed-in stranger cannot open a PayPal session', async () => {
        const res = await api().post(`/api/storefront/orders/${order._id}/paypal-session`)
            .set(bearer(custBToken)).set('Origin', 'https://storefront.test').send({});
        expect(res.status).toBe(404);
        expect(res.body.message).toBe('Order not found.');
    });

    test('the owner opens a session; the PayPal order id is stored', async () => {
        const res = await api().post(`/api/storefront/orders/${order._id}/paypal-session`)
            .set(bearer(custAToken)).set('Origin', 'https://storefront.test').send({});
        expect(res.status).toBe(200);
        expect(res.body.url).toBe('https://paypal.test/approve/PP-STUB-1');
        const stored = await Order.findById(order._id).lean();
        expect(stored.paymentId).toBe('PP-STUB-1');
    });

    test('capture on the return page (no session) settles on PayPal\u2019s own record', async () => {
        stubState.paypalCustomId = String(order._id);
        stubState.paypalAmount = Number(order.total).toFixed(2);
        const res = await api().post(`/api/storefront/orders/${order._id}/paypal-capture`)
            .send({ paypalOrderId: 'PP-STUB-1' });
        expect(res.status).toBe(200);
        expect(res.body.paid).toBe(true);
        const stored = await Order.findById(order._id).lean();
        expect(stored.paymentStatus).toBe('paid');
        expect(stored.paymentId).toBe('CAP-STUB-1');
    });

    test('capture refuses a signed-in stranger', async () => {
        const other = await placeCustomerOrder(custAToken, seedIds().custAEmail, 'PayPal');
        const opened = await api().post(`/api/storefront/orders/${other._id}/paypal-session`)
            .set(bearer(custAToken)).set('Origin', 'https://storefront.test').send({});
        expect(opened.status).toBe(200);
        stubState.paypalCustomId = String(other._id);
        stubState.paypalAmount = Number(other.total).toFixed(2);
        const res = await api().post(`/api/storefront/orders/${other._id}/paypal-capture`)
            .set(bearer(custBToken)).send({ paypalOrderId: 'PP-STUB-1' });
        expect(res.status).toBe(404);
        const stored = await Order.findById(other._id).lean();
        expect(stored.paymentStatus).not.toBe('paid');
    });
});
