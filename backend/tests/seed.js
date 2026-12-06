// Minimal self-contained seed for the Jest suites — mirrors the live
// Phase A configuration: PKR, COD only, Standard Delivery Rs 250 /
// free above Rs 5,000. Runs once per test file against that file's own
// database (see setup.js), so suites never see each other's data.
const Product = require('../models/Product');
const Category = require('../models/Category');
const Brand = require('../models/Brand');
const Setting = require('../models/Setting');
const User = require('../models/User');
const Coupon = require('../models/Coupon');
const RolePermission = require('../models/RolePermission');

const PASSWORD = 'PhaseC123!';

async function seed() {
    const ids = { password: PASSWORD };

    // Permission matrix: one custom, deliberately limited staff role.
    // CatalogOnly may view/create/edit Products but NOT delete them,
    // and has no Orders access at all.
    await RolePermission.create({
        key: 'matrix',
        customRoles: ['CatalogOnly'],
        matrix: {
            CatalogOnly: {
                Products: { view: true, create: true, edit: true, delete: false },
                Orders: { view: false, create: false, edit: false, delete: false },
            },
        },
    });

    const sa = await User.create({
        username: 'testsa', email: 'sa@test.local', password: PASSWORD,
        firstName: 'Test', lastName: 'Admin', role: 'Super Admin', isVerified: true,
    });
    ids.sa = String(sa._id); ids.saEmail = 'sa@test.local';

    const staff = await User.create({
        username: 'teststaff', email: 'staff@test.local', password: PASSWORD,
        firstName: 'Limited', lastName: 'Staff', role: 'CatalogOnly', isVerified: true,
    });
    ids.staff = String(staff._id); ids.staffEmail = 'staff@test.local';

    const mkCustomer = async (name, email) => User.create({
        username: email.split('@')[0], email, password: PASSWORD,
        firstName: name, lastName: 'Customer', role: 'Customer', isVerified: true,
    });
    const custA = await mkCustomer('Amina', 'amina@test.local');
    const custB = await mkCustomer('Bilal', 'bilal@test.local');
    ids.custA = String(custA._id); ids.custB = String(custB._id);
    ids.custAEmail = 'amina@test.local'; ids.custBEmail = 'bilal@test.local';

    const main = await Category.create({ name: 'Grocery', slug: 'grocery', isActive: true, description: 'Main category.' });
    const sub = await Category.create({ name: 'Rice & Grains', slug: 'rice-grains', isActive: true, parent: main._id, description: 'Sub category.' });
    const brand = await Brand.create({ name: 'Acme', slug: 'acme', isActive: true, description: 'Brand.' });
    ids.category = String(sub._id); ids.brand = String(brand._id);

    const mk = (name, slug, sku, price, stock, extra = {}) => Product.create({
        name, slug, sku, description: `${name} description.`,
        category: sub._id, brand: brand._id, price, costPrice: 100, stock,
        status: 'published', lowStockThreshold: 0, ...extra,
    });
    const p1 = await mk('Basmati Rice 5kg', 'basmati-rice-5kg', 'TST-001', 4999, 20);
    const p2 = await mk('Cooking Oil 1L', 'cooking-oil-1l', 'TST-002', 5999, 10);
    const pLast = await mk('Last One Tea', 'last-one-tea', 'TST-004', 999, 1);
    ids.p1 = String(p1._id); ids.p2 = String(p2._id); ids.pLast = String(pLast._id);
    ids.p1Slug = 'basmati-rice-5kg'; ids.p2Slug = 'cooking-oil-1l'; ids.pLastSlug = 'last-one-tea';

    const pv = await Product.create({
        name: 'Variant Tee', slug: 'variant-tee', sku: 'TST-TEE', description: 'A tee with sizes.',
        category: sub._id, brand: brand._id, price: 1299, costPrice: 500, stock: 10,
        status: 'published', lowStockThreshold: 0,
        variants: [{ name: 'Size', options: ['S', 'M'] }],
        variantItems: [
            { label: 'Size: S', selections: [{ name: 'Size', option: 'S' }], sku: 'TEE-S', price: 1299, stock: 4 },
            { label: 'Size: M', selections: [{ name: 'Size', option: 'M' }], sku: 'TEE-M', price: 1399, stock: 6 },
        ],
    });
    ids.pv = String(pv._id); ids.pvSlug = 'variant-tee';

    const V = { validFrom: new Date('2026-01-01'), validUntil: new Date('2027-12-31') };
    const c = (body) => Coupon.create(body);
    await c({ code: 'PUBLIC10', description: '10% off', discountType: 'percentage', discountValue: 10, isActive: true, showOnStorefront: true, ...V });
    await c({ code: 'MIN10000', description: 'Rs 1,500 off orders Rs 10,000+', discountType: 'fixed', discountValue: 1500, minOrderAmount: 10000, isActive: true, ...V });
    await c({ code: 'FIRST20', description: '20% off first order', discountType: 'percentage', discountValue: 20, firstOrderOnly: true, isActive: true, ...V });
    await c({ code: 'EXPIRED10', description: 'Expired', discountType: 'percentage', discountValue: 10, isActive: true, validFrom: new Date('2024-01-01'), validUntil: new Date('2025-01-01') });
    await c({ code: 'PERCUST1', description: 'One use per customer', discountType: 'percentage', discountValue: 10, isActive: true, perCustomerLimit: 1, ...V });

    await Setting.create({
        general: {
            storeName: 'Ahsan Mart', currency: 'PKR', timeZone: 'Asia/Karachi', returnWindowDays: 14,
            email: 'care@test.local', phone: '+92 300 0000000', whatsapp: '+92 300 0000000',
            workingHours: 'Mon-Sat, 9am-9pm',
        },
        paymentMethods: [{ name: 'Cash on Delivery', description: 'Pay when your order arrives', enabled: true }],
        paymentGateways: { stripeEnabled: false, paypalEnabled: false },
        shipping: {
            deliveryInitialized: true,
            methods: [
                { id: 'std', name: 'Standard Delivery', charge: 250, freeAbove: 5000, estimatedDays: '3-5 days', isActive: true },
            ],
            defaultMethodId: 'std',
            deliveryOptions: [
                { id: 'home-delivery', name: 'Home Delivery', chargeAdjustment: 0, isPickup: false, isActive: true },
            ],
            defaultDeliveryOptionId: 'home-delivery',
            deliveryZones: [],
            couriersInitialized: true,
            couriers: [],
            defaultCourierId: '',
            autoAssignCourier: false,
            codPaidOnDelivery: true,
        },
        integrations: [],
    });

    return ids;
}

module.exports = seed;
