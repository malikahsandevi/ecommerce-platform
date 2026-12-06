// Authorization: the RolePermission matrix is enforced on staff routes.
// Seed role "CatalogOnly": Products view/create/edit, NO Products
// delete, NO Orders access at all. Super Admin is hard-ruled full access.
const { api, seedIds, bearer, staffLogin, customerLogin } = require('./helpers');

let saToken; let staffToken; let custToken;

beforeAll(async () => {
    saToken = await staffLogin(seedIds().saEmail, seedIds().password);
    staffToken = await staffLogin(seedIds().staffEmail, seedIds().password);
    custToken = await customerLogin(seedIds().custAEmail, seedIds().password);
});

describe('authentication gates', () => {
    test('no token on a staff route -> 401', async () => {
        const res = await api().get('/api/products');
        expect(res.status).toBe(401);
    });

    test('garbage token on a staff route -> 401', async () => {
        const res = await api().get('/api/products').set(bearer('not-a-real-token'));
        expect(res.status).toBe(401);
    });

    test('customer token on staff product routes -> 401 or 403', async () => {
        const res = await api().get('/api/products').set(bearer(custToken));
        expect([401, 403]).toContain(res.status);
    });

    test('customer token on staff order routes -> 401 or 403', async () => {
        const res = await api().get('/api/orders').set(bearer(custToken));
        expect([401, 403]).toContain(res.status);
    });
});

describe('permission matrix (CatalogOnly staff)', () => {
    test('allowed where granted: list products', async () => {
        const res = await api().get('/api/products').set(bearer(staffToken));
        expect(res.status).toBe(200);
    });

    test('allowed where granted: create a product', async () => {
        const res = await api().post('/api/products').set(bearer(staffToken)).send({
            name: 'Staff Made Soap', sku: 'TST-SOAP', price: 350, stock: 5,
            category: seedIds().category, brand: seedIds().brand, status: 'published',
            description: 'Made by the limited staff account.',
        });
        expect(res.status).toBe(201);
    });

    test('denied where not granted: Orders module is fully closed', async () => {
        const res = await api().get('/api/orders').set(bearer(staffToken));
        expect(res.status).toBe(403);
        expect(res.body.message).toMatch(/permission/i);
    });

    test('denied where not granted: product DELETE', async () => {
        const res = await api().delete(`/api/products/${seedIds().p2}`).set(bearer(staffToken));
        expect(res.status).toBe(403);
    });
});

describe('Super Admin', () => {
    test('can list products and orders', async () => {
        const products = await api().get('/api/products').set(bearer(saToken));
        expect(products.status).toBe(200);
        const orders = await api().get('/api/orders').set(bearer(saToken));
        expect(orders.status).toBe(200);
    });
});
