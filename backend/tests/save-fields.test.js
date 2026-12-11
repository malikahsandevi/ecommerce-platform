// Fields the admin edit forms show must actually save: the media
// Caption (model + update allowlist) and the order edit's cleared
// fulfilment fields + shipping choices.
const { api, seedIds, bearer, staffLogin, ADDRESS } = require('./helpers');
const { Media } = require('../models');

const PW = () => seedIds().password;
let sa;
beforeAll(async () => {
    sa = await staffLogin('sa@test.local', PW());
});

test('media caption saves through the metadata update and reads back', async () => {
    const media = await Media.create({
        filename: 'caption-probe', originalName: 'caption-probe.png',
        url: 'https://example.test/caption-probe.png', path: 'caption-probe',
        mimeType: 'image/png', size: 10, extension: 'png',
        uploadedBy: seedIds().sa, title: 'Caption Probe',
    });
    const put = await api().put(`/api/media/${media._id}`).set(bearer(sa))
        .send({ title: 'Caption Probe', caption: 'A bag of rice' });
    expect(put.status).toBe(200);
    expect(put.body.caption).toBe('A bag of rice');

    const cleared = await api().put(`/api/media/${media._id}`).set(bearer(sa))
        .send({ caption: '' });
    expect(cleared.status).toBe(200);
    expect(cleared.body.caption).toBe('');
});

test('order edit saves cleared carrier/tracking and shipping choices', async () => {
    const ids = seedIds();
    const created = await api().post('/api/orders').set(bearer(sa)).send({
        user: ids.custA,
        items: [{ product: ids.p1, quantity: 1 }],
        shippingAddress: ADDRESS,
        billingAddress: ADDRESS,
        paymentMethod: 'cod',
        shippingCarrier: 'TCS',
        trackingNumber: 'TRK-1',
    });
    expect(created.status).toBeLessThan(300);
    const id = created.body._id || created.body.order?._id;
    expect(id).toBeTruthy();

    const put = await api().put(`/api/orders/${id}`).set(bearer(sa)).send({
        shippingCarrier: '',
        trackingNumber: '',
        shippingMethodId: 'std',
        deliveryOptionId: 'home-delivery',
        shippingAddress: { ...ADDRESS, street: '2 New Street' },
    });
    expect(put.status).toBe(200);
    expect(put.body.shippingCarrier || '').toBe('');
    expect(put.body.trackingNumber || '').toBe('');
    expect(put.body.shippingMethodId).toBe('std');
    expect(put.body.shippingMethodName).toBe('Standard Delivery');
    expect(put.body.deliveryOptionId).toBe('home-delivery');
    expect(put.body.deliveryOptionName).toBe('Home Delivery');
    expect(put.body.shippingAddress.street).toBe('2 New Street');
});
