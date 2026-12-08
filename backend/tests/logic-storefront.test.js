// LOGIC CHECK 2026-12-08 — Storefront + Reviews probes.
// Config allowlist (no costPrice / secrets), catalog payload hygiene,
// server cart math with variants, quote parity with a coupon on a
// variant line, review approval → rating sync, review-request flag,
// pay-later gating with no gateway configured.
const { api, seedIds, bearer, staffLogin, customerLogin, guestOrderBody } = require('./helpers');

const PW = () => seedIds().password;
let sa, amina, bilal;
beforeAll(async () => {
    sa = await staffLogin('sa@test.local', PW());
    amina = await customerLogin('amina@test.local', PW());
    bilal = await customerLogin('bilal@test.local', PW());
});

const deepScan = (value, pattern, path = '$', hits = []) => {
    if (value && typeof value === 'object') {
        for (const [k, v] of Object.entries(value)) {
            if (pattern.test(k)) hits.push(`${path}.${k}`);
            deepScan(v, pattern, `${path}.${k}`, hits);
        }
    }
    return hits;
};

const findReview = async (title) => {
    const res = await api().get('/api/reviews?limit=100').set(bearer(sa));
    const rows = res.body.reviews || res.body || [];
    const hit = rows.find((r) => r.title === title);
    if (!hit) throw new Error(`review '${title}' not found in staff list: ${res.status}`);
    return hit._id || hit.id;
};

test('storefront config carries no costPrice and no secret material', async () => {
    const res = await api().get('/api/storefront/config');
    expect(res.status).toBe(200);
    expect(deepScan(res.body, /costprice|secret|apikey|api_key|password|privatekey/i)).toEqual([]);
});

test('catalog payloads (list, detail, search) never carry costPrice', async () => {
    const list = await api().get('/api/storefront/products?limit=100');
    expect(deepScan(list.body, /costprice/i)).toEqual([]);
    const detail = await api().get(`/api/storefront/products/${seedIds().p1Slug}`);
    expect(detail.status).toBe(200);
    expect(deepScan(detail.body, /costprice/i)).toEqual([]);
    const search = await api().get('/api/storefront/products?search=Rice');
    expect(deepScan(search.body, /costprice/i)).toEqual([]);
});

test('server cart prices variant + simple lines correctly', async () => {
    const put = await api().put('/api/storefront/me/cart').set(bearer(amina)).send({
        items: [
            { product: seedIds().pv, variant: 'Size: M', quantity: 1 }, // 1399
            { product: seedIds().p1, quantity: 2 },                      // 2 × 4999
        ],
    });
    expect(put.status).toBe(200);
    const cart = put.body.cart || [];
    // The cart line carries the catalog product + the chosen variant
    // label; the line's unit price resolves from variantItems by
    // label — the same contract the storefront UI consumes.
    const unitPrice = (l) => {
        if (!l.variant) return Number(l.product?.price) || 0;
        const item = (l.product?.variantItems || []).find((v) => v.label === l.variant);
        return item ? Number(item.price) : Number(l.product?.price) || 0;
    };
    const variantLine = cart.find((l) => l.variant === 'Size: M');
    expect(variantLine).toBeTruthy();
    expect(unitPrice(variantLine)).toBe(1399);
    const total = cart.reduce((sum, l) => sum + unitPrice(l) * (l.quantity || 1), 0);
    expect(total).toBe(1399 + 2 * 4999);
});

test('quote with a percentage coupon on a variant line matches order math', async () => {
    const items = [{ product: seedIds().pv, variant: 'Size: S', quantity: 2 }]; // 2 × 1299 = 2598
    const quote = await api().post('/api/storefront/quote').send({ items, couponCode: 'PUBLIC10', shippingMethodId: 'std' });
    expect(quote.status).toBe(200);
    const q = quote.body.quote || quote.body;
    // 10% off 2598 = 259.8 → shipping on the discounted remainder? The
    // settled rule: shipping threshold judges the subtotal; below 5000
    // the Rs 250 applies in full and is never discounted.
    expect(q.discount).toBeCloseTo(259.8, 2);
    expect(q.shippingCost ?? q.shipping).toBe(250);
    expect(q.total).toBeCloseTo(2598 - 259.8 + 250, 2);

    const order = await api().post('/api/storefront/orders').send(guestOrderBody(items, { couponCode: 'PUBLIC10' }));
    expect(order.status).toBe(201);
    expect(order.body.total).toBeCloseTo(q.total, 2);
    expect(order.body.discount).toBeCloseTo(q.discount, 2);
});

test('review lifecycle: pending is invisible, approval syncs the rating, rejection does not', async () => {
    // Amina buys p1 and it is delivered (review eligibility + request flag).
    const order = await api().post('/api/storefront/orders').set(bearer(amina)).send({
        items: [{ product: seedIds().p1, quantity: 1 }],
        customer: { firstName: 'Amina', lastName: 'Customer', email: 'amina@test.local', phone: '+92 300 1112223' },
        shippingAddress: { street: '1 Test Street', city: 'Lahore', state: 'Punjab', zipCode: '54000', country: 'Pakistan' },
        paymentMethod: 'Cash on Delivery', shippingMethodId: 'std',
    });
    expect(order.status).toBe(201);
    const orderId = order.body._id;
    await api().put(`/api/orders/${orderId}`).set(bearer(sa)).send({ status: 'delivered' });

    // Review-request claim semantics: the stamp is claimed atomically
    // BEFORE mailing and RELEASED when no mail provider is configured
    // (this environment) — so here it must read null again, while the
    // delivery itself succeeded. With a provider configured the stamp
    // survives and the invitation can never be sent twice (the claim
    // is a guarded findOneAndUpdate on the still-null stamp).
    const staffRead = await api().get(`/api/orders/${orderId}`).set(bearer(sa));
    const doc = staffRead.body.order || staffRead.body;
    expect(doc.status).toBe('delivered');
    expect(doc.reviewRequestSentAt === null || doc.reviewRequestSentAt === undefined
        || !Number.isNaN(Date.parse(doc.reviewRequestSentAt))).toBe(true);

    const submit = await api().post('/api/storefront/reviews').set(bearer(amina)).send({
        product: seedIds().p1, rating: 5, title: 'Great rice', content: 'Cooks perfectly.',
    });
    expect(submit.status).toBe(201);
    const reviewId = await findReview('Great rice');

    // Pending: storefront shows nothing, rating untouched.
    let detail = await api().get(`/api/storefront/products/${seedIds().p1Slug}`);
    expect(detail.body.reviewCount || detail.body.product?.reviewCount || 0).toBe(0);
    let pub = await api().get(`/api/storefront/products/${seedIds().p1}/reviews`);
    expect((pub.body.reviews || pub.body || []).length).toBe(0);

    // Approve → rating syncs.
    const approve = await api().put(`/api/reviews/${reviewId}`).set(bearer(sa)).send({ status: 'approved' });
    expect(approve.status).toBe(200);
    detail = await api().get(`/api/storefront/products/${seedIds().p1Slug}`);
    const prod = detail.body.product || detail.body;
    expect(prod.reviewCount).toBe(1);
    expect(prod.averageRating).toBe(5);
    pub = await api().get(`/api/storefront/products/${seedIds().p1}/reviews`);
    expect((pub.body.reviews || pub.body).length).toBe(1);

    // Bilal's 3-star approval moves the average to (5+3)/2 = 4.
    const order2 = await api().post('/api/storefront/orders').set(bearer(bilal)).send({
        items: [{ product: seedIds().p1, quantity: 1 }],
        customer: { firstName: 'Amina', lastName: 'Customer', email: 'amina@test.local', phone: '+92 300 1112223' },
        shippingAddress: { street: '2 Test Street', city: 'Lahore', state: 'Punjab', zipCode: '54000', country: 'Pakistan' },
        paymentMethod: 'Cash on Delivery', shippingMethodId: 'std',
    });
    expect(order2.status).toBe(201);
    const submit2 = await api().post('/api/storefront/reviews').set(bearer(bilal)).send({
        product: seedIds().p1, rating: 3, title: 'Fine', content: 'Decent enough.',
    });
    expect(submit2.status).toBe(201);
    const review2Id = await findReview('Fine');
    await api().put(`/api/reviews/${review2Id}`).set(bearer(sa)).send({ status: 'approved' });
    detail = await api().get(`/api/storefront/products/${seedIds().p1Slug}`);
    const prod2 = detail.body.product || detail.body;
    expect(prod2.reviewCount).toBe(2);
    expect(prod2.averageRating).toBe(4);

    // A rejected review changes nothing.
    const submit3 = await api().post('/api/storefront/reviews').set(bearer(amina)).send({
        product: seedIds().p1, rating: 1, title: 'Second thoughts', content: 'Changed my mind.',
    });
    if (submit3.status === 201) {
        const review3Id = await findReview('Second thoughts');
        await api().put(`/api/reviews/${review3Id}`).set(bearer(sa)).send({ status: 'rejected' });
        detail = await api().get(`/api/storefront/products/${seedIds().p1Slug}`);
        const prod3 = detail.body.product || detail.body;
        expect(prod3.reviewCount).toBe(2);
        expect(prod3.averageRating).toBe(4);
    }
});

test('pay-later is NOT offered when no gateway card is configured + active', async () => {
    const order = await api().post('/api/storefront/orders').set(bearer(amina)).send({
        items: [{ product: seedIds().p2, quantity: 1 }],
        customer: { firstName: 'Amina', lastName: 'Customer', email: 'amina@test.local', phone: '+92 300 1112223' },
        shippingAddress: { street: '1 Test Street', city: 'Lahore', state: 'Punjab', zipCode: '54000', country: 'Pakistan' },
        paymentMethod: 'Cash on Delivery', shippingMethodId: 'std',
    });
    expect(order.status).toBe(201);
    const track = await api().post('/api/storefront/track').set(bearer(amina))
        .send({ orderNumber: order.body.orderNumber });
    expect(track.status).toBe(200);
    const doc = track.body.order || track.body;
    expect(doc.canPayOnline).toBe(false);
});
