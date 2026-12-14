const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { User, Product, Category, Brand, Order, Review, Setting, Coupon } = require('../models');
const { createOrder } = require('./orderController');
const { createReview } = require('./reviewController');
const { NOT_DELETED } = require('../utils/softDelete');
const { sendError, translateError } = require('../utils/apiError');
const { getJwtSecret, getJwtSignSecret } = require('../utils/credentials');
const { resolveCoupon, couponExpired } = require('../utils/coupon');
const { hasVariants, findVariant } = require('../utils/variants');
const { getShippingConfig, computeShippingCharge, shipmentBlock } = require('../utils/shipping');
const { paletteById, resolvePaletteId } = require('../config/palettes');
const { isStripePaymentMethod, createCheckoutSession, createPaymentIntent, retrievePaymentIntent, findPaymentIntentsForOrder, retrieveCheckoutSession, toMinorUnits } = require('../utils/stripePay');
const { isPaypalPaymentMethod, createPaypalOrder, capturePaypalOrder } = require('../utils/paypalPay');
const { resolveStripeIfEnabled, resolvePaypalIfEnabled } = require('../utils/paymentProviders');
const { logActivity } = require('../utils/activity');
const { sendCustomerPasswordResetEmail } = require('../utils/emailTemplates');
const cloudinary = require('../config/cloudinary');
const cloudinaryClient = require('../utils/cloudinaryClient');
const {
    isCloudinaryActive,
    resolveUploadTargetDetailed,
    getDefaultStorageEntry,
} = require('../utils/credentials');
const { canonicalUrl } = require('../utils/cloudinaryUrl');
const {
    AUTH_THROTTLE,
    getClientIp,
    throttleLock,
    recordThrottleFailure,
    lockoutEntries,
    clearThrottle,
    throttleCount,
} = require('../utils/authThrottle');

// PUBLIC storefront endpoints. These never re-implement business
// rules: order placement goes through the SAME createOrder the admin
// panel uses (server-side pricing, stock reservation, coupon
// resolver, shipping calculator, order numbers, activity log), and
// review submission goes through the SAME createReview. Prices and
// totals are always computed from the Product documents — the client
// only ever sends product ids and quantities, never prices.
//
// Every catch answers through sendError (utils/apiError): raw system
// text never leaves this API.

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const roundMoney = (value) => Math.round((Number(value) || 0) * 100) / 100;

// ── Catalog shaping ────────────────────────────────────────────────
// The storefront speaks a trimmed product contract: everything a
// shopper may see, and nothing else — the internal costPrice, the
// admin bookkeeping fields and the legacy gallery key names never
// leave through here (the raw /api/products payload is the admin's).
const shapeCatalogProduct = (product) => {
    if (!product) return product;
    const obj = typeof product.toObject === 'function' ? product.toObject() : { ...product };
    const raw = Array.isArray(obj.images) ? obj.images : [];
    const entries = raw
        .filter((entry) => entry && entry.url)
        .map((entry) => ({ entry, wantsMain: Boolean(entry.isMain ?? entry.isPrimary) }));
    const mainIndex = Math.max(0, entries.findIndex((e) => e.wantsMain));
    const ordered = entries.length
        ? [entries[mainIndex], ...entries.filter((_, i) => i !== mainIndex)]
        : [];
    const images = ordered.map((e, i) => ({
        url: e.entry.url,
        alt: e.entry.alt ?? e.entry.altText ?? '',
        isMain: i === 0,
    }));
    const category = obj.category && typeof obj.category === 'object'
        ? { _id: obj.category._id, name: obj.category.name, slug: obj.category.slug }
        : null;
    const brand = obj.brand && typeof obj.brand === 'object'
        ? { _id: obj.brand._id, name: obj.brand.name, slug: obj.brand.slug || '', logo: obj.brand.logo || '' }
        : null;
    return {
        _id: obj._id,
        name: obj.name,
        slug: obj.slug,
        sku: obj.sku,
        description: obj.description || '',
        price: obj.price,
        comparePrice: obj.comparePrice ?? null,
        stock: obj.stock,
        image: images[0]?.url || (typeof obj.image === 'string' ? obj.image : ''),
        images,
        category,
        brand,
        variants: Array.isArray(obj.variants) ? obj.variants : [],
        // The sellable combinations (Phase 10): label, selections,
        // SKU, absolute price and own stock — everything the picker
        // needs, nothing internal.
        variantItems: (Array.isArray(obj.variantItems) ? obj.variantItems : []).map((item) => ({
            label: item.label,
            selections: (item.selections || []).map((s) => ({ name: s.name, option: s.option })),
            sku: item.sku || '',
            price: Number(item.price) || 0,
            stock: Number(item.stock) || 0,
        })),
        attributes: Array.isArray(obj.attributes) ? obj.attributes : [],
        tags: Array.isArray(obj.tags) ? obj.tags : [],
        averageRating: obj.averageRating || 0,
        reviewCount: obj.reviewCount || 0,
        metaTitle: obj.metaTitle || '',
        metaDescription: obj.metaDescription || '',
        createdAt: obj.createdAt,
    };
};

const PUBLISHED = { status: 'published', ...NOT_DELETED };

// ── Public store configuration ─────────────────────────────────────
// ONLY the public-safe general settings: the store's display identity
// and how its money is formatted. Nothing else from the settings
// document (credentials, integrations, payment secrets) is exposed.
// @route   GET /api/storefront/config
// @access  Public
// ── Storefront appearance ──────────────────────────────────────────
// The theme the ADMIN keeps (Settings → Appearance): ONE palette
// colours the admin panel and this storefront together. The public
// config serves the resolved palette id, the resolved mode and the
// palette's own colour values (from backend/config/palettes.js — the
// single source the admin mirrors), so the storefront never keeps a
// colour copy that can drift. Mode resolution mirrors the admin's:
// the universal mode field wins, then the legacy theme field
// (Dark/Light), else "system" (the client picks via its OS setting,
// using colorsDark/colorsLight below).
const resolveStorefrontAppearance = (appearance) => {
    const palette = paletteById(resolvePaletteId(appearance));
    let mode = 'system';
    if (appearance && (appearance.mode === 'dark' || appearance.mode === 'light')) {
        mode = appearance.mode;
    } else if (appearance && appearance.theme === 'Dark') {
        mode = 'dark';
    } else if (appearance && appearance.theme === 'Light') {
        mode = 'light';
    }
    return {
        palette: palette.id,
        mode,
        colors: { ...(mode === 'light' ? palette.light : palette.dark) },
        colorsDark: { ...palette.dark },
        colorsLight: { ...palette.light },
    };
};

const getStoreConfig = async (req, res) => {
    try {
        const settings = await Setting.findOne().sort({ createdAt: 1 }).select('general paymentMethods appearance storeInfo pageManagement').lean();
        const general = settings?.general || {};
        // Resolved ONCE through the payment-providers abstraction: a
        // gateway offers its method only when its service card in
        // Settings → Payments is CONFIGURED (keys stored) AND its
        // Active toggle is on — the card is the single control
        // (the Phase A paymentGateways flags were retired
        // 2026-12-07). Drives both the booleans below and the
        // auto-offered methods — no keys or entry details ever
        // leave the backend.
        const stripeCheckout = await resolveStripeIfEnabled();
        const paypalCheckout = await resolvePaypalIfEnabled();
        const paymentMethods = (settings?.paymentMethods || [])
            .filter((method) => method && method.enabled !== false && method.name)
            // A stored Stripe/PayPal entry is served only while its
            // provider is available — a disabled gateway never shows
            // at checkout, whatever the legacy list still carries.
            .filter((method) => {
                const name = String(method.name).trim().toLowerCase();
                if (name === 'stripe') return stripeCheckout !== null;
                if (name === 'paypal') return paypalCheckout !== null;
                return true;
            })
            .map((method) => ({ name: method.name, description: method.description || '' }));
        // Cash on Delivery is the system's built-in method — the
        // order flow, the COD auto-paid-on-delivery automation and
        // the checkout copy all assume it exists — so it is ALWAYS
        // offered: appended when the stored list doesn't already
        // carry it (a stored entry is served as-is, never
        // duplicated), and ahead of the auto-offered Stripe method
        // below so it stays the checkout's default selection.
        if (!paymentMethods.some((method) => String(method.name).trim().toLowerCase() === 'cash on delivery')) {
            paymentMethods.push({ name: 'Cash on Delivery', description: '' });
        }
        // The legacy paymentMethods array is no longer editable in the
        // admin (the services system replaced it), so a configured
        // Stripe gateway offers its method itself — appended only when
        // the stored list doesn't already carry one under that name.
        if (stripeCheckout && !paymentMethods.some((method) => String(method.name).trim().toLowerCase() === 'stripe')) {
            paymentMethods.push({ name: 'Stripe', description: '' });
        }
        // Same auto-offer rule for PayPal: an enabled + configured
        // PayPal gateway offers its method itself (the legacy list is
        // not editable), appended only when the stored list doesn't
        // already carry one under that name. Other catalogue gateways
        // have no checkout consumer and are never auto-offered.
        if (paypalCheckout && !paymentMethods.some((method) => String(method.name).trim().toLowerCase() === 'paypal')) {
            paymentMethods.push({ name: 'PayPal', description: '' });
        }
        const address = settings?.storeInfo?.address || {};
        res.json({
            appearance: resolveStorefrontAppearance(settings?.appearance),
            storeName: general.storeName || '',
            tagline: general.storeTagline || '',
            logo: general.logo || '',
            footerText: general.footerText || '',
            favicon: general.favicon || '',
            currency: general.currency || 'PKR',
            exchangeRates: (general.exchangeRates || [])
                .filter((entry) => entry.code && Number(entry.rate) > 0)
                .map((entry) => ({
                    code: String(entry.code).toUpperCase(),
                    rate: Number(entry.rate),
                })),
            timeZone: general.timeZone || 'Asia/Karachi',
            contactEmail: general.storeEmail || '',
            phone: general.phone || '',
            // Public contact channels (Phase A): plain fields, empty
            // string when unset — the storefront hides empty ones.
            whatsapp: general.whatsapp || '',
            workingHours: general.workingHours || '',
            socials: {
                facebook: general.socialFacebook || '',
                instagram: general.socialInstagram || '',
                tiktok: general.socialTiktok || '',
            },
            address: {
                addressLine1: address.addressLine1 || '',
                addressLine2: address.addressLine2 || '',
                city: address.city || '',
                state: address.state || '',
                postalCode: address.postalCode || '',
                country: address.country || '',
            },
            paymentMethods,
            stripePayAvailable: stripeCheckout !== null,
            // The publishable key is public by design (it ships in
            // every Stripe.js page load); the embedded checkout
            // needs it to mount the Payment Element. Empty when
            // the gateway is not configured.
            stripePublishableKey: stripeCheckout?.publishableKey || '',
            // Page Management (Settings → Page Management): only
            // enabled promos leave the backend; defaults keep the
            // auto announcement/deals behaviour untouched.
            pageManagement: (() => {
                const pm = settings?.pageManagement || {};
                return {
                    announcement: {
                        enabled: pm.announcement?.enabled !== false,
                        mode: pm.announcement?.mode === 'custom' ? 'custom' : 'auto',
                        text: pm.announcement?.text || '',
                        link: pm.announcement?.link || '',
                        style: pm.announcement?.style || 'primary',
                    },
                    promos: (pm.promos || [])
                        .filter((promo) => promo.enabled && (promo.title || promo.subtitle))
                        .sort((a, b) => (a.order || 0) - (b.order || 0))
                        .map((promo) => ({
                            id: promo.id, template: promo.template || 'gradient',
                            title: promo.title || '', subtitle: promo.subtitle || '',
                            ctaText: promo.ctaText || '', ctaLink: promo.ctaLink || '',
                            placement: promo.placement || 'below-hero',
                        })),
                    sections: (pm.sections || []).map((entry) => ({
                        id: entry.id, enabled: entry.enabled !== false, order: entry.order || 0,
                    })),
                    hero: {
                        title: pm.hero?.title || '', subtitle: pm.hero?.subtitle || '',
                        ctaText: pm.hero?.ctaText || '', ctaLink: pm.hero?.ctaLink || '',
                    },
                    newsletter: {
                        enabled: pm.newsletter?.enabled !== false,
                        title: pm.newsletter?.title || '', text: pm.newsletter?.text || '',
                    },
                    dealsTitle: pm.dealsTitle || '',
                };
            })(),
        });
    } catch (error) {
        sendError(res, error, 500);
    }
};

// ── Catalog ────────────────────────────────────────────────────────
// @route   GET /api/storefront/products
// @access  Public — published products only (drafts/archived/trashed
//          never reach a shopper), with search / category / price /
//          sort / pagination for the Shop page.
const getCatalogProducts = async (req, res) => {
    try {
        const filter = { ...PUBLISHED };
        const { category, brand, search, minPrice, maxPrice } = req.query;

        if (category) {
            const cat = await Category.findOne({
                $or: [{ slug: String(category).toLowerCase() }, { previousSlugs: String(category).toLowerCase() }, ...(String(category).match(/^[a-f0-9]{24}$/i) ? [{ _id: category }] : [])],
                ...NOT_DELETED,
            }).select('_id').lean();
            if (!cat) return res.json({ products: [], total: 0, page: 1, pages: 0 });
            // A parent category's page includes its subcategories'
            // products — a shopper browsing "Electronics" expects the
            // phones inside it too.
            const children = await Category.find({ $or: [{ parent: cat._id }, { alsoParents: cat._id }], ...NOT_DELETED }).select('_id').lean();
            const grandChildren = children.length
                ? await Category.find({ parent: { $in: children.map((c) => c._id) }, ...NOT_DELETED }).select('_id').lean()
                : [];
            filter.category = { $in: [cat._id, ...children.map((c) => c._id), ...grandChildren.map((c) => c._id)] };
        }
        if (brand) {
            const br = await Brand.findOne({
                $or: [{ slug: String(brand).toLowerCase() }, ...(String(brand).match(/^[a-f0-9]{24}$/i) ? [{ _id: brand }] : [])],
                ...NOT_DELETED,
            }).select('_id').lean();
            if (!br) return res.json({ products: [], total: 0, page: 1, pages: 0 });
            filter.brand = br._id;
        }
        if (search) {
            const pattern = new RegExp(escapeRegex(String(search).trim()), 'i');
            filter.$or = [{ name: pattern }, { description: pattern }, { tags: pattern }];
        }
        const min = Number(minPrice);
        const max = Number(maxPrice);
        if (Number.isFinite(min) && min > 0) filter.price = { ...(filter.price || {}), $gte: min };
        if (Number.isFinite(max) && max > 0) filter.price = { ...(filter.price || {}), $lte: max };

        const sorts = {
            newest: { createdAt: -1 },
            'price-asc': { price: 1 },
            'price-desc': { price: -1 },
            rating: { averageRating: -1, reviewCount: -1 },
            name: { name: 1 },
            featured: { reviewCount: -1, averageRating: -1, createdAt: -1 },
        };
        const sort = sorts[String(req.query.sort || 'newest')] || sorts.newest;

        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 24));

        const [total, products] = await Promise.all([
            Product.countDocuments(filter),
            Product.find(filter).sort(sort).skip((page - 1) * limit).limit(limit)
                .populate('category', 'name slug').populate('brand', 'name slug logo').lean(),
        ]);
        // Typo tolerance: an exact search that finds nothing falls
        // back to edit-distance matching over names/tags/brands, so
        // "hedphones" still finds Headphones. Same category/price
        // filters apply; only the text match relaxes.
        if (search && total === 0) {
            const { fuzzySearch } = require('../utils/fuzzySearch');
            const relaxed = { ...filter };
            delete relaxed.$or;
            const candidates = await Product.find(relaxed)
                .limit(2000)
                .populate('category', 'name slug').populate('brand', 'name slug logo').lean();
            const matched = fuzzySearch(candidates, String(search));
            const pageItems = matched.slice((page - 1) * limit, page * limit);
            return res.json({
                products: pageItems.map(shapeCatalogProduct),
                total: matched.length,
                page,
                pages: Math.ceil(matched.length / limit),
                fuzzy: true,
            });
        }
        return res.json({
            products: products.map(shapeCatalogProduct),
            total,
            page,
            pages: Math.ceil(total / limit),
        });
    } catch (error) {
        sendError(res, error, 500);
    }
};

// @route   POST /api/storefront/products/lookup
// @access  Public — fresh facts for cart/wishlist revalidation:
//          a renamed/repriced/re-imaged product must show its
//          CURRENT name/price/image everywhere, never a stale
//          localStorage snapshot. Deleted/unpublished ids are
//          simply absent from the answer.
const lookupCatalogProducts = async (req, res) => {
    try {
        const ids = Array.isArray(req.body?.ids) ? req.body.ids.slice(0, 100).map(String) : [];
        const valid = ids.filter((id) => /^[a-f0-9]{24}$/i.test(id));
        if (!valid.length) return res.json({ products: [] });
        const products = await Product.find({ _id: { $in: valid }, ...PUBLISHED })
            .populate('category', 'name slug').populate('brand', 'name slug logo').lean();
        res.json({ products: products.map(shapeCatalogProduct) });
    } catch (error) {
        sendError(res, error, 500);
    }
};

// @route   GET /api/storefront/products/:slug
// @access  Public
const getCatalogProductBySlug = async (req, res) => {
    try {
        const wantedSlug = String(req.params.slug).toLowerCase();
        const product = await Product.findOne({ $or: [{ slug: wantedSlug }, { previousSlugs: wantedSlug }], ...PUBLISHED })
            .populate('category', 'name slug').populate('brand', 'name slug logo').lean();
        if (!product) return res.status(404).json({ message: 'Product not found.' });
        res.json(shapeCatalogProduct(product));
    } catch (error) {
        sendError(res, error, 500);
    }
};

// @route   GET /api/storefront/categories
// @access  Public — live categories with their PUBLISHED product
//          counts (the raw /api/categories counts every status).
const getCatalogCategories = async (req, res) => {
    try {
        const [categories, counts] = await Promise.all([
            Category.find({ ...NOT_DELETED, isActive: { $ne: false } }).sort({ sortOrder: 1, name: 1 })
                .populate('parent', 'name slug').lean(),
            Product.aggregate([
                { $match: { ...PUBLISHED } },
                { $group: { _id: '$category', count: { $sum: 1 } } },
            ]),
        ]);
        const byId = new Map(counts.map((entry) => [String(entry._id), entry.count]));
        // Counts follow the catalog's own rule: a category page lists
        // its descendants' products too (products live in subcategories
        // under the Main → Sub → Product model), so each category's
        // count is its whole subtree's published total — a main
        // category must not read 0 while its page shows products.
        const childrenOf = new Map();
        for (const category of categories) {
            const parentIds = [
                ...(category.parent ? [String(category.parent._id)] : []),
                ...(category.alsoParents || []).map(String),
            ];
            for (const parentId of parentIds) {
                if (!childrenOf.has(parentId)) childrenOf.set(parentId, []);
                childrenOf.get(parentId).push(String(category._id));
            }
        }
        const subtreeCount = (id, seen = new Set()) => {
            if (seen.has(id)) return 0;
            seen.add(id);
            let total = byId.get(id) || 0;
            for (const childId of childrenOf.get(id) || []) total += subtreeCount(childId, seen);
            return total;
        };
        res.json(categories.map((category) => ({
            _id: category._id,
            name: category.name,
            slug: category.slug,
            description: category.description || '',
            image: category.image || '',
            parent: category.parent
                ? { _id: category.parent._id, name: category.parent.name, slug: category.parent.slug }
                : null,
            alsoParents: (category.alsoParents || []).map(String),
            productsCount: subtreeCount(String(category._id)),
        })));
    } catch (error) {
        sendError(res, error, 500);
    }
};

// @route   GET /api/storefront/products/:id/reviews
// @access  Public — APPROVED reviews only. Pending/rejected reviews
//          are the moderation queue's business, never a shopper's.
const getProductReviews = async (req, res) => {
    try {
        const product = await Product.findOne({ _id: req.params.id, ...PUBLISHED }).select('_id').lean();
        if (!product) return res.status(404).json({ message: 'Product not found.' });
        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 100));
        const reviews = await Review.find({ product: product._id, status: 'approved', ...NOT_DELETED })
            .sort({ createdAt: -1 })
            .skip((page - 1) * limit)
            .limit(limit)
            .populate('user', 'firstName lastName avatar')
            .lean();
        res.json(reviews.map((review) => ({
            _id: review._id,
            rating: review.rating,
            title: review.title,
            content: review.content,
            createdAt: review.createdAt,
            // Store reply (Phase 8): only approved reviews reach this
            // serializer, so a reply stored on a pending review stays
            // invisible here until the review itself is approved.
            // `content` is the pre-Phase-8 field name, kept as a
            // fallback for any legacy document.
            reply: (review.reply?.text || review.reply?.content)
                ? {
                    text: review.reply.text || review.reply.content,
                    repliedAt: review.reply.repliedAt || null,
                    updatedAt: review.reply.updatedAt || null,
                }
                : null,
            author: review.user
                ? {
                    name: [review.user.firstName, review.user.lastName].filter(Boolean).join(' ').trim() || 'Customer',
                    avatar: review.user.avatar || '',
                }
                : { name: 'Customer', avatar: '' },
        })));
    } catch (error) {
        sendError(res, error, 500);
    }
};

// ── Cart pricing (shared by the quote and checkout) ────────────────
// Prices every requested line from the Product documents. A line
// whose product is not purchasable (unpublished or trashed) refuses
// the whole request with a shopper-readable sentence — a stale cart
// must never silently sell, or silently drop, an item.
const priceCartItems = async (items) => {
    if (!Array.isArray(items) || items.length === 0) {
        throw new Error('Your cart is empty.');
    }
    const lines = [];
    const couponLines = [];
    let subtotal = 0;
    for (const item of items) {
        const quantity = Number(item?.quantity);
        if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999) {
            throw new Error('Invalid item quantity — each item quantity must be a whole number between 1 and 999.');
        }
        const product = await Product.findOne({ _id: item.product, ...PUBLISHED })
            .select('name sku price image category stock variantItems').lean();
        if (!product) {
            throw new Error('One of the items in your cart is no longer available.');
        }
        // Variant lines price from their combination (Phase 10) and
        // refuse honestly when the choice is missing or gone — the
        // same rule createOrder enforces at placement.
        const variantItem = hasVariants(product) ? findVariant(product, item.variant) : null;
        if (hasVariants(product) && !variantItem) {
            throw new Error(item.variant
                ? `The variant "${item.variant}" is no longer available for "${product.name}".`
                : `Please choose a variant for "${product.name}".`);
        }
        const price = variantItem ? Number(variantItem.price) || 0 : Number(product.price) || 0;
        subtotal += price * quantity;
        lines.push({ product: product._id, name: product.name, price, quantity, variant: variantItem ? variantItem.label : undefined });
        couponLines.push({ product: product._id, category: product.category || null, lineTotal: price * quantity });
    }
    return { lines, couponLines, subtotal: roundMoney(subtotal) };
};

// @route   GET /api/storefront/shipping-options
// @access  Public — the checkout's delivery choices: method names,
//          charges and free-above thresholds are the store's public
//          rates (the same numbers a shopper is charged by).
const getShippingOptions = async (req, res) => {
    try {
        const config = await getShippingConfig();
        const methods = (config.methods || [])
            .filter((method) => method.isActive !== false)
            .map((method) => ({
                id: method.id,
                name: method.name,
                charge: Number(method.charge) || 0,
                freeAbove: method.freeAbove ?? null,
                estimatedDays: method.estimatedDays || '',
            }));
        const deliveryOptions = (config.deliveryOptions || [])
            .filter((option) => option.isActive !== false)
            .map((option) => ({
                id: option.id,
                name: option.name,
                chargeAdjustment: Number(option.chargeAdjustment) || 0,
                isPickup: Boolean(option.isPickup),
            }));
        res.json({
            configured: methods.length > 0,
            methods,
            deliveryOptions,
            defaultMethodId: config.defaultMethodId || '',
            defaultDeliveryOptionId: config.defaultDeliveryOptionId || '',
        });
    } catch (error) {
        sendError(res, error, 500);
    }
};

// @route   POST /api/storefront/quote
// @access  Public — prices a cart exactly as checkout will: product
//          prices from the documents, the coupon through the shared
//          resolver, shipping through the shared calculator.
const quoteCart = async (req, res) => {
    try {
        const { items, city, shippingMethodId, deliveryOptionId, couponCode, email } = req.body || {};
        const { couponLines, subtotal } = await priceCartItems(items);

        let discount = 0;
        let coupon = null;
        let couponFreeShipping = false;
        const code = typeof couponCode === 'string' ? couponCode.trim() : '';
        if (code) {
            let userId = null;
            const customer = await optionalCustomer(req);
            if (customer) userId = customer._id;
            else if (email) {
                const byEmail = await User.findOne({ email: String(email).trim().toLowerCase(), ...NOT_DELETED }).select('_id').lean();
                if (byEmail) userId = byEmail._id;
            }
            // A shopper identified only by a typed email is a GUEST
            // for coupon purposes: a first-order-only coupon needs a
            // signed-in account to prove the first order.
            const resolved = await resolveCoupon(code, {
                subtotal,
                userId,
                lines: couponLines,
                authenticated: Boolean(customer),
            });
            discount = resolved.discount;
            couponFreeShipping = Boolean(resolved.freeShipping);
            coupon = { code: resolved.coupon.code, discount, freeShipping: couponFreeShipping };
        }

        const config = await getShippingConfig();
        const quote = computeShippingCharge(config, {
            subtotal,
            methodId: shippingMethodId,
            deliveryOptionId,
            city,
        });
        // Free-shipping coupon: the quote shows shipping 0, exactly
        // what the placed order will record (quote↔order parity).
        const shippingCost = couponFreeShipping ? 0 : (quote.configured ? quote.charge : 0);
        res.json({
            subtotal,
            discount,
            shippingCost,
            total: roundMoney(subtotal - discount + shippingCost),
            coupon,
            shipping: quote.configured
                ? {
                    methodId: quote.methodId,
                    methodName: quote.methodName,
                    deliveryOptionId: quote.deliveryOptionId,
                    deliveryOptionName: quote.deliveryOptionName,
                    zoneName: quote.zoneName,
                    freeApplied: quote.freeApplied,
                }
                : null,
        });
    } catch (error) {
        sendError(res, error, 400);
    }
};

// ── Customers ──────────────────────────────────────────────────────
// Storefront customers are User documents with the 'Customer' role
// (the same records the admin Customers page lists). A guest checkout
// is matched by email; a new guest gets an account whose password is
// random and never disclosed — the account exists so the order has an
// owner and the address book/history have a home.
async function findOrCreateCustomer(customer = {}) {
    const email = String(customer.email || '').trim().toLowerCase();
    if (!email) return null;
    const existing = await User.findOne({ email, ...NOT_DELETED });
    if (existing) {
        if (existing.role !== 'Customer') {
            throw new Error('This email is already registered with an account.');
        }
        return existing;
    }
    const firstName = String(customer.firstName || '').trim();
    const lastName = String(customer.lastName || '').trim();
    const usernameBase = (email.split('@')[0] || 'guest').replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 24) || 'guest';
    return new User({
        username: `${usernameBase}-${crypto.randomBytes(2).toString('hex')}`,
        email,
        // Random, never disclosed; the model's pre-save hook hashes it.
        password: crypto.randomBytes(24).toString('hex'),
        firstName,
        lastName,
        phone: String(customer.phone || '').trim(),
        role: 'Customer',
    }).save();
}

// The signed-in customer behind a Bearer token, or null. Session
// tokens are shared with the admin (same signer), so the role check
// is what keeps a staff token from acting as a shopper here — and a
// purpose-scoped temp token never counts as a session.
async function optionalCustomer(req) {
    // Same session validation as protect: Bearer OR httpOnly
    // cookie, token version (logout/password change revokes),
    // anonymised accounts never count as signed in.
    const token = require('../utils/sessionCookie').tokenFromRequest(req);
    if (!token) return null;
    try {
        const decoded = jwt.verify(token, await getJwtSecret(), { algorithms: ['HS256'] });
        if (decoded.purpose) return null;
        const user = await User.findOne({ _id: decoded.id, ...NOT_DELETED });
        if (!user || user.role !== 'Customer' || user.isActive === false || user.anonymised) return null;
        if ((decoded.tv || 0) !== (user.tokenVersion || 0)) return null;
        return user;
    } catch {
        return null;
    }
}

// Runs an existing (req, res) controller with a captured response so
// the storefront can reuse it without an HTTP round-trip. The inner
// controllers already translate their own errors; the fallback here
// translates too, so a raw system message can never ride out.
function invoke(controller, body) {
    return new Promise((resolve) => {
        const mockRes = {
            _code: 200,
            status(code) { this._code = code; return this; },
            json(payload) { resolve({ code: this._code, payload }); return this; },
        };
        Promise.resolve(controller({ body }, mockRes)).catch((error) =>
            resolve({ code: 500, payload: { message: translateError(error, 500).message } })
        );
    });
}

// @desc    Place an order from the storefront (guest or signed-in)
// @route   POST /api/storefront/orders
// @access  Public — placement itself is createOrder: totals, stock,
//          coupon and shipping are ALL recomputed there.
const placeOrder = async (req, res) => {
    try {
        const { customer, shippingAddress, items, paymentMethod, couponCode, shippingMethodId, deliveryOptionId } = req.body || {};

        const signedIn = await optionalCustomer(req);
        const guest = customer || {};
        if (!signedIn && (!String(guest.firstName || '').trim() || !String(guest.email || '').trim())) {
            return res.status(400).json({ message: 'Your name and email are required to place an order.' });
        }
        const addr = shippingAddress || {};
        for (const field of ['street', 'city', 'state', 'zipCode', 'country']) {
            if (!String(addr[field] || '').trim()) {
                return res.status(400).json({ message: 'Please complete the shipping address.' });
            }
        }
        if (!Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ message: 'Your cart is empty.' });
        }
        // Phone (Phase C, PC1-03): the checkout collects it for the
        // courier and for guest tracking, but it was never validated —
        // orders were placed with no phone or with "abc". Require a
        // plausible number: digits, spaces, dashes, parentheses and
        // one leading +, 10–15 digits in total.
        const phoneRaw = String(guest.phone || '').trim();
        const phoneDigits = phoneRaw.replace(/\D/g, '');
        if (!/^\+?[0-9\s()-]+$/.test(phoneRaw) || phoneDigits.length < 10 || phoneDigits.length > 15) {
            return res.status(400).json({ message: 'Please enter a valid phone number.' });
        }
        // Purchasability is checked here (published + live); pricing,
        // stock and totals are createOrder's job below.
        await priceCartItems(items);

        const user = signedIn || (await findOrCreateCustomer({
            firstName: guest.firstName,
            lastName: guest.lastName,
            email: guest.email,
            phone: guest.phone,
        }));
        if (!user) return res.status(400).json({ message: 'A valid email is required.' });

        // Idempotency (Phase C, PC1-04/PC1-05): the checkout page
        // mints one key per checkout attempt; a double-click, retry
        // or refresh mid-submit repeats the SAME key, and the order
        // it already created is the answer — never a second order,
        // never a second stock decrement. Keys are scoped to the
        // ordering customer, so a key can never surface another
        // customer's order.
        const rawKey = req.body?.idempotencyKey;
        const idempotencyKey = typeof rawKey === 'string' && rawKey.length >= 8 && rawKey.length <= 64
            ? rawKey
            : null;
        const shapeOrder = (order) => ({
            _id: order._id,
            orderNumber: order.orderNumber,
            status: order.status,
            paymentStatus: order.paymentStatus,
            paymentMethod: order.paymentMethod,
            subtotal: order.subtotal,
            discount: order.discount,
            shippingCost: order.shippingCost,
            total: order.total,
            items: (order.items || []).map((item) => ({
                name: item.name, price: item.price, quantity: item.quantity, image: item.image || '',
                variant: item.variant || '',
            })),
            createdAt: order.createdAt,
        });
        if (idempotencyKey) {
            const existing = await Order.findOne({ idempotencyKey, user: user._id, ...NOT_DELETED }).lean();
            if (existing) {
                return res.status(201).json(shapeOrder(existing));
            }
        }

        const result = await invoke(createOrder, {
            user: user._id,
            items: items.map((item) => ({
                product: item.product,
                quantity: parseInt(item.quantity, 10) || 0,
                ...(typeof item.variant === 'string' && item.variant ? { variant: item.variant } : {}),
            })),
            tax: 0,
            shippingAddress: addr,
            billingAddress: addr,
            paymentMethod: String(paymentMethod || 'Cash on Delivery'),
            paymentStatus: 'pending',
            ...(typeof couponCode === 'string' && couponCode.trim() ? { couponCode: couponCode.trim() } : {}),
            // Guest placement (no signed-in customer) cannot redeem a
            // first-order-only coupon — createOrder's resolver refuses
            // it with the sign-in message when this flag rides along.
            ...(!signedIn ? { couponGuest: true } : {}),
            ...(shippingMethodId ? { shippingMethodId: String(shippingMethodId) } : {}),
            ...(deliveryOptionId ? { deliveryOptionId: String(deliveryOptionId) } : {}),
            ...(idempotencyKey ? { idempotencyKey } : {}),
        });
        if (result.code >= 400) {
            return res.status(result.code).json(result.payload);
        }
        const order = result.payload || {};
        // The cart's stock holds are spent — release them so the
        // quantities are not double-counted against availability.
        const { releaseReservations } = require('../utils/reservations');
        await releaseReservations(`user:${user._id}`);
        const guestId = String(req.body?.guestId || '');
        if (/^[a-zA-Z0-9-]{8,64}$/.test(guestId)) {
            await releaseReservations(`guest:${guestId}`);
        }
        return res.status(201).json(shapeOrder(order));
    } catch (error) {
        sendError(res, error, 400);
    }
};

// The storefront's own origin, for the payment return URLs Stripe
// requires to be absolute. The shopper's browser calls this API
// cross-origin, so its Origin (or Referer) IS the storefront; the
// STOREFRONT_URL env is a last-resort fallback. Anything that does
// not parse as http(s) is ignored.
const storefrontOrigin = (req) => {
    const candidates = [req.headers.origin, req.headers.referer, process.env.STOREFRONT_URL];
    for (const candidate of candidates) {
        if (!candidate) continue;
        try {
            const url = new URL(String(candidate));
            if (url.protocol === 'http:' || url.protocol === 'https:') return url.origin;
        } catch {
            // Not a URL — try the next candidate.
        }
    }
    return '';
};

// @desc    Start Stripe Checkout for an already-placed storefront
//          order: creates the hosted-page session and returns its
//          URL for the browser to redirect to. Amount, currency and
//          identity come ONLY from the stored order — the client
//          names the order, never a price.
// @route   POST /api/storefront/orders/:id/stripe-session
// @access  Public
// One source of truth for "this order can still be paid online":
// the serializers expose it so the account + tracking pages render a
// Pay action exactly when createStripeSession would accept the
// order — unpaid, not cancelled, placed with the card method, a real
// amount, and the gateway configured right now.
const orderCanPayOnline = async (order) => {
    if (!order) return false;
    if (order.paymentStatus === 'paid' || order.status === 'cancelled' || order.status === 'refunded') return false;
    if (!(Number(order.total) > 0)) return false;
    if (isStripePaymentMethod(order.paymentMethod)) {
        return Boolean(await resolveStripeIfEnabled());
    }
    if (isPaypalPaymentMethod(order.paymentMethod)) {
        return Boolean(await resolvePaypalIfEnabled());
    }
    return false;
};

// ── Payment ownership (PC3-06, closed 2026-12-07) ──────────────
// Opening or settling an online payment against a placed order
// first proves the caller owns that order. Two proof styles,
// mirroring the rest of the storefront:
//   - a valid customer SESSION decides alone: the signed-in
//     customer must BE the order's customer (a staff token never
//     counts as a shopper session — optionalCustomer enforces
//     the role);
//   - with no session, the GUEST proof from guest tracking: the
//     order number PLUS the email or phone given at checkout
//     must match the order's customer record.
// A failed proof answers exactly like a missing order (the
// callers return the same 404), so the endpoints never confirm
// whether an order id exists or what state it is in.
const sessionOwnership = async (req, order) => {
    const customer = await optionalCustomer(req);
    if (!customer) return null;
    return String(order.user) === String(customer._id);
};

const guestProofOwnership = async (req, order) => {
    const orderNumber = String(req.body?.orderNumber || '').trim().toUpperCase();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const phone = String(req.body?.phone || '').trim();
    if (!orderNumber || orderNumber !== String(order.orderNumber || '').toUpperCase()) return false;
    if (!email && !phone) return false;
    const customer = await User.findById(order.user).select('email phone').lean();
    if (!customer) return false;
    const emailMatches = email !== '' && String(customer.email || '').toLowerCase() === email;
    const phoneMatches = phone !== '' && phonesMatch(phone, customer.phone);
    return emailMatches || phoneMatches;
};

/** Full ownership verdict for the payment-SESSION endpoints:
 *  a session decides when one is presented, the guest proof
 *  decides otherwise. */
const paymentCallerOwnsOrder = async (req, order) => {
    const bySession = await sessionOwnership(req, order);
    if (bySession !== null) return bySession;
    return guestProofOwnership(req, order);
};

const createStripeSession = async (req, res) => {
    try {
        const { id } = req.params;
        if (!/^[a-f0-9]{24}$/i.test(String(id || ''))) {
            return res.status(404).json({ message: 'Order not found.' });
        }
        const order = await Order.findOne({ _id: id, ...NOT_DELETED });
        if (!order) return res.status(404).json({ message: 'Order not found.' });
        if (!(await paymentCallerOwnsOrder(req, order))) {
            return res.status(404).json({ message: 'Order not found.' });
        }
        if (order.paymentStatus === 'paid') {
            return res.status(400).json({ message: 'This order is already paid.' });
        }
        if (order.status === 'cancelled') {
            return res.status(400).json({ message: 'This order was cancelled.' });
        }
        if (order.status === 'refunded') {
            return res.status(400).json({ message: 'This order was refunded.' });
        }
        if (!isStripePaymentMethod(order.paymentMethod)) {
            return res.status(400).json({ message: 'This order was not placed with online card payment.' });
        }
        const stripe = await resolveStripeIfEnabled();
        if (!stripe) {
            return res.status(403).json({ message: 'This payment method is not available.' });
        }
        if (!(Number(order.total) > 0)) {
            return res.status(400).json({ message: 'This order has no amount to pay.' });
        }
        const origin = storefrontOrigin(req);
        if (!origin) {
            return res.status(400).json({ message: 'The store address for returning from payment could not be determined.' });
        }
        const settings = await Setting.findOne().sort({ createdAt: 1 }).select('general').lean();
        const currency = settings?.general?.currency || 'USD';

        let session;
        try {
            session = await createCheckoutSession({ config: stripe, order, currency, origin });
        } catch {
            // The real Stripe reason was logged in the util; the
            // shopper gets one clean sentence and the order simply
            // stays placed + unpaid.
            return res.status(502).json({ message: 'Online payment could not be started — your order is placed but unpaid.' });
        }
        // The session id becomes the order's paymentId — the first
        // key the webhook matcher tries for checkout.session.completed.
        order.paymentId = session.id;
        await order.save();
        return res.json({ url: session.url });
    } catch (error) {
        return sendError(res, error, 500);
    }
};

// @desc    Open EMBEDDED card payment for a placed storefront
//          order: creates the PaymentIntent and returns its
//          client secret — the checkout page confirms it in
//          place with the Payment Element, no redirect anywhere
//          (Ahsan, 2026-11-26: "details wha hi leni chahiyee").
//          The guards mirror the hosted-session endpoint beside
//          it; amount, currency and identity come ONLY from the
//          stored order. This endpoint only OPENS the intent;
//          settling is Stripe-truth either way it arrives — the
//          webhook, or the direct verification beside it
//          (verifyStripePayment) when the shopper lands back.
// @route   POST /api/storefront/orders/:id/stripe-intent
// @access  Public
const createStripePaymentIntent = async (req, res) => {
    try {
        const { id } = req.params;
        if (!/^[a-f0-9]{24}$/i.test(String(id || ''))) {
            return res.status(404).json({ message: 'Order not found.' });
        }
        const order = await Order.findOne({ _id: id, ...NOT_DELETED });
        if (!order) return res.status(404).json({ message: 'Order not found.' });
        if (!(await paymentCallerOwnsOrder(req, order))) {
            return res.status(404).json({ message: 'Order not found.' });
        }
        if (order.paymentStatus === 'paid') {
            return res.status(400).json({ message: 'This order is already paid.' });
        }
        if (order.status === 'cancelled') {
            return res.status(400).json({ message: 'This order was cancelled.' });
        }
        if (order.status === 'refunded') {
            return res.status(400).json({ message: 'This order was refunded.' });
        }
        if (!isStripePaymentMethod(order.paymentMethod)) {
            return res.status(400).json({ message: 'This order was not placed with online card payment.' });
        }
        const stripe = await resolveStripeIfEnabled();
        if (!stripe) {
            return res.status(403).json({ message: 'This payment method is not available.' });
        }
        if (!(Number(order.total) > 0)) {
            return res.status(400).json({ message: 'This order has no amount to pay.' });
        }
        const settings = await Setting.findOne().sort({ createdAt: 1 }).select('general').lean();
        const currency = settings?.general?.currency || 'USD';

        let intent;
        try {
            intent = await createPaymentIntent({ config: stripe, order, currency });
        } catch {
            // The real Stripe reason was logged in the util; the
            // shopper gets one clean sentence and the order simply
            // stays placed + unpaid.
            return res.status(502).json({ message: 'Online payment could not be started — your order is placed but unpaid.' });
        }
        // The intent id becomes the order's paymentId — the first
        // key the webhook matcher tries for payment_intent events.
        order.paymentId = intent.id;
        await order.save();
        return res.json({ clientSecret: intent.clientSecret, paymentIntentId: intent.id });
    } catch (error) {
        return sendError(res, error, 500);
    }
};

// @desc    Settle a Stripe payment by DIRECT verification. The
//          browser only says "Stripe took the card"; the backend
//          re-reads the order's PaymentIntent from Stripe with the
//          shop's own secret key and marks the order paid ONLY
//          when Stripe itself reports the intent 'succeeded' for
//          exactly this order and exactly this amount. This path
//          exists beside the webhook, not instead of it: the
//          webhook stays the asynchronous truth, but a shop whose
//          webhook endpoint is missing/unsubscribed/mis-secreted
//          in the Stripe dashboard must not leave a paid order
//          'pending' forever (live proof 2026-12-01:
//          ORD-261201-8783 — Stripe showed the payment succeeded
//          while the store still showed pending, because paid-
//          marking rested on the webhook alone). Verification
//          judges the stored intent first, then EVERY intent
//          Stripe holds under this order's metadata — the stored
//          id is only the last intent created, and a shopper can
//          pay a different one for the same order (second live
//          proof 2026-12-01: ORD-261201-8783's stored intent was
//          incomplete while its paid intent sat beside it).
//          Idempotent: an already-paid order is acknowledged
//          with no change, and whichever of webhook/verify lands
//          second is a no-op.
// @route   POST /api/storefront/orders/:id/stripe-verify
// @access  Public
const verifyStripePayment = async (req, res) => {
    try {
        const { id } = req.params;
        if (!/^[a-f0-9]{24}$/i.test(String(id || ''))) {
            return res.status(404).json({ message: 'Order not found.' });
        }
        const order = await Order.findOne({ _id: id, ...NOT_DELETED });
        if (!order) return res.status(404).json({ message: 'Order not found.' });
        // A presented session must own the order (PC3-06); the
        // no-session path stays as it was — settlement below is
        // judged entirely on Stripe's own record (metadata +
        // exact amount), never on the caller's word.
        if ((await sessionOwnership(req, order)) === false) {
            return res.status(404).json({ message: 'Order not found.' });
        }
        if (order.paymentStatus === 'paid') {
            return res.json({ paid: true, alreadyPaid: true });
        }
        if (order.status === 'cancelled') {
            return res.status(400).json({ message: 'This order was cancelled.' });
        }
        if (order.status === 'refunded') {
            return res.status(400).json({ message: 'This order was refunded.' });
        }
        if (!isStripePaymentMethod(order.paymentMethod)) {
            return res.status(400).json({ message: 'This order was not placed with online card payment.' });
        }
        const paymentRef = String(order.paymentId || '').trim();
        if (!paymentRef.startsWith('pi_') && !paymentRef.startsWith('cs_')) {
            return res.status(400).json({ message: 'This order has no card payment to verify yet.' });
        }
        const stripe = await resolveStripeIfEnabled();
        if (!stripe) {
            return res.status(403).json({ message: 'This payment method is not available.' });
        }
        const settings = await Setting.findOne().sort({ createdAt: 1 }).select('general').lean();
        const currency = settings?.general?.currency || 'USD';

        // ONE settle rule for every candidate intent, however it
        // is found: Stripe must report it 'succeeded', the
        // metadata it was created with must name THIS order, and
        // its amount + currency must equal the order total
        // exactly. Anything less proves nothing about this order.
        const judge = (intent) => {
            if (!intent) return 'incomplete';
            if (String(intent.metadata?.orderId || '') !== String(order._id)) return 'foreign';
            if (intent.status !== 'succeeded') return 'incomplete';
            if (Number(intent.amount) !== toMinorUnits(order.total, currency)
                || String(intent.currency || '').toLowerCase() !== String(currency).toLowerCase()) return 'amount';
            return 'settled';
        };
        const settle = async (intent) => {
            // The settled intent becomes the stored paymentId, so
            // refunds and the webhook matcher work against the
            // intent that actually took the money — which is not
            // always the one stored before verification ran.
            order.paymentId = intent.id;
            order.paymentStatus = 'paid';
            order.paymentDate = new Date();
            await order.save();
            await logActivity(
                'STATUS_CHANGE',
                `Order ${order.orderNumber}: Payment marked Paid automatically — Stripe payment confirmed`,
                { orderId: order._id, customerId: order.user || undefined },
            );
            return res.json({ paid: true });
        };

        // Candidate 1: the stored reference. Embedded orders store
        // the PaymentIntent id; hosted (pay-later) orders store
        // the Checkout Session id, resolved to its intent first —
        // the intent itself is then judged, never the session's
        // word alone.
        let storedIntentId = paymentRef;
        if (paymentRef.startsWith('cs_')) {
            let session;
            try {
                session = await retrieveCheckoutSession({ config: stripe, sessionId: paymentRef, orderNumber: order.orderNumber });
            } catch {
                return res.status(502).json({ message: 'Your payment could not be confirmed yet — your order is placed; its status will update as soon as the payment is confirmed.' });
            }
            storedIntentId = session.paymentIntentId || '';
        }
        const verdicts = [];
        const checked = new Set();
        if (storedIntentId) {
            let storedIntent;
            try {
                storedIntent = await retrievePaymentIntent({ config: stripe, paymentIntentId: storedIntentId, orderNumber: order.orderNumber });
            } catch {
                // Stripe could not be reached / refused the read:
                // the util logged the real reason; the order stays
                // unpaid and the webhook remains a second chance.
                return res.status(502).json({ message: 'Your payment could not be confirmed yet — your order is placed; its status will update as soon as the payment is confirmed.' });
            }
            checked.add(storedIntent.id);
            const verdict = judge(storedIntent);
            if (verdict === 'settled') return settle(storedIntent);
            verdicts.push(verdict);
        }

        // Candidate 2..n: EVERY intent Stripe holds under this
        // order's metadata. The stored id is only "the last
        // intent created" — a shopper can pay a different one
        // (an earlier Payment Element mount, a create that landed
        // after theirs), and that paid intent is this order's
        // payment in every way that matters: its metadata names
        // this order and its amount is this order's total. Live
        // proof 2026-12-01: ORD-261201-8783's stored intent sat
        // incomplete while a second intent for the same order
        // had succeeded — stored-id-only verification refused a
        // payment Stripe had actually taken.
        let found;
        try {
            found = await findPaymentIntentsForOrder({ config: stripe, order });
        } catch {
            return res.status(502).json({ message: 'Your payment could not be confirmed yet — your order is placed; its status will update as soon as the payment is confirmed.' });
        }
        for (const candidate of found) {
            if (checked.has(candidate.id)) continue;
            checked.add(candidate.id);
            const verdict = judge(candidate);
            if (verdict === 'settled') return settle(candidate);
            verdicts.push(verdict);
        }
        if (verdicts.includes('foreign')) {
            return res.status(400).json({ message: 'This payment does not belong to this order.' });
        }
        if (verdicts.includes('amount')) {
            return res.status(400).json({ message: 'The paid amount does not match this order.' });
        }
        return res.status(400).json({ message: 'Stripe has not completed this payment yet.' });
    } catch (error) {
        return sendError(res, error, 500);
    }
};

// ── PayPal (hosted approval + verified capture) ─────────────────
// The guards mirror the Stripe session endpoint beside them;
// amount, currency and identity come ONLY from the stored order.
// @route   POST /api/storefront/orders/:id/paypal-session
// @access  Public
const createPaypalSession = async (req, res) => {
    try {
        const { id } = req.params;
        if (!/^[a-f0-9]{24}$/i.test(String(id || ''))) {
            return res.status(404).json({ message: 'Order not found.' });
        }
        const order = await Order.findOne({ _id: id, ...NOT_DELETED });
        if (!order) return res.status(404).json({ message: 'Order not found.' });
        if (!(await paymentCallerOwnsOrder(req, order))) {
            return res.status(404).json({ message: 'Order not found.' });
        }
        if (order.paymentStatus === 'paid') {
            return res.status(400).json({ message: 'This order is already paid.' });
        }
        if (order.status === 'cancelled') {
            return res.status(400).json({ message: 'This order was cancelled.' });
        }
        if (order.status === 'refunded') {
            return res.status(400).json({ message: 'This order was refunded.' });
        }
        if (!isPaypalPaymentMethod(order.paymentMethod)) {
            return res.status(400).json({ message: 'This order was not placed with PayPal.' });
        }
        const paypal = await resolvePaypalIfEnabled();
        if (!paypal) {
            return res.status(403).json({ message: 'This payment method is not available.' });
        }
        if (!(Number(order.total) > 0)) {
            return res.status(400).json({ message: 'This order has no amount to pay.' });
        }
        const origin = storefrontOrigin(req);
        if (!origin) {
            return res.status(400).json({ message: 'The store address for returning from payment could not be determined.' });
        }
        const settings = await Setting.findOne().sort({ createdAt: 1 }).select('general').lean();
        const currency = settings?.general?.currency || 'USD';

        let session;
        try {
            session = await createPaypalOrder({ config: paypal, order, currency, origin });
        } catch {
            // The real PayPal reason was logged in the util; the
            // shopper gets one clean sentence and the order simply
            // stays placed + unpaid.
            return res.status(502).json({ message: 'PayPal payment could not be started — your order is placed but unpaid.' });
        }
        // The PayPal order id becomes the order's paymentId — the
        // handle the return page hands back for verified capture.
        order.paymentId = session.id;
        await order.save();
        return res.json({ url: session.url });
    } catch (error) {
        return sendError(res, error, 500);
    }
};

// @desc    Settle a PayPal payment on the shopper's return. The
//          browser only NAMES the PayPal order; the backend
//          re-reads it from PayPal, verifies it belongs to this
//          order for this amount, captures it, and marks the order
//          paid ONLY when PayPal answers COMPLETED. Idempotent: an
//          already-paid order is acknowledged with no change.
// @route   POST /api/storefront/orders/:id/paypal-capture
// @access  Public
const capturePaypalPayment = async (req, res) => {
    try {
        const { id } = req.params;
        if (!/^[a-f0-9]{24}$/i.test(String(id || ''))) {
            return res.status(404).json({ message: 'Order not found.' });
        }
        const order = await Order.findOne({ _id: id, ...NOT_DELETED });
        if (!order) return res.status(404).json({ message: 'Order not found.' });
        // A presented session must own the order (PC3-06). The
        // no-session return flow stays bound by PayPal's own
        // record instead: capturePaypalOrder re-reads the PayPal
        // order and captures only when it names THIS order for
        // THIS exact amount in an APPROVED state.
        if ((await sessionOwnership(req, order)) === false) {
            return res.status(404).json({ message: 'Order not found.' });
        }
        if (order.paymentStatus === 'paid') {
            return res.json({ paid: true, alreadyPaid: true });
        }
        if (order.status === 'cancelled') {
            return res.status(400).json({ message: 'This order was cancelled.' });
        }
        if (order.status === 'refunded') {
            return res.status(400).json({ message: 'This order was refunded.' });
        }
        if (!isPaypalPaymentMethod(order.paymentMethod)) {
            return res.status(400).json({ message: 'This order was not placed with PayPal.' });
        }
        const paypalOrderId = String(req.body?.paypalOrderId || order.paymentId || '').trim();
        if (!paypalOrderId) {
            return res.status(400).json({ message: 'The PayPal payment reference is missing.' });
        }
        const paypal = await resolvePaypalIfEnabled();
        if (!paypal) {
            return res.status(403).json({ message: 'This payment method is not available.' });
        }
        const settings = await Setting.findOne().sort({ createdAt: 1 }).select('general').lean();
        const currency = settings?.general?.currency || 'USD';

        let result;
        try {
            result = await capturePaypalOrder({ config: paypal, order, paypalOrderId, currency });
        } catch (error) {
            // Verification failures (wrong order, wrong amount, not
            // approved) are shopper-facing truths, not 500s: the
            // util logged the detail; the order stays unpaid.
            return res.status(400).json({ message: error?.message || 'PayPal payment could not be confirmed.' });
        }
        order.paymentStatus = 'paid';
        order.paymentDate = new Date();
        order.paymentId = result.captureId;
        await order.save();
        await logActivity(
            'STATUS_CHANGE',
            `Order ${order.orderNumber}: Payment marked Paid automatically — PayPal payment confirmed`,
            { orderId: order._id, customerId: order.user || undefined },
        );
        return res.json({ paid: true });
    } catch (error) {
        return sendError(res, error, 500);
    }
};

// ── Guest order tracking (Phase A) ─────────────────────────────
// PUBLIC counterpart of the account-only tracking below: a guest
// proves the order is theirs with the order number PLUS the email
// or phone given at checkout. Every failure — no such order, wrong
// email, wrong phone, missing fields — returns the IDENTICAL 404
// body, so the endpoint never confirms whether an order number
// exists. The success payload is deliberately minimal: status,
// items (names + quantities), money totals, courier facts and a
// MASKED phone. No email, no street address, no internal ids.
const GUEST_TRACK_NOT_FOUND = { message: 'No order matches those details.' };

const phoneDigits = (value) => String(value || '').replace(/\D/g, '');

// Phone comparison tolerant of how PK numbers get typed: local
// 03XX-XXXXXXX, international +92 3XX XXXXXXX and bare digit strings
// all reduce to the same trailing-10-digit significant part.
const phonesMatch = (given, stored) => {
    const a = phoneDigits(given);
    const b = phoneDigits(stored);
    if (!a || !b) return false;
    if (a.length < 10 || b.length < 10) return a === b;
    return a.slice(-10) === b.slice(-10);
};

// 03001234567 → "03**-***4567": first two and last four digits only.
const maskPhone = (phone) => {
    const digits = phoneDigits(phone);
    if (!digits) return '';
    return `${digits.slice(0, 2)}**-***${digits.slice(-4)}`;
};

// @desc    Track an order as a guest: order number + checkout email
//          or phone.
// @route   POST /api/storefront/track-guest
// @access  Public (rate-limited at the route: 10/min/IP)
const trackGuestOrder = async (req, res) => {
    const fail = () => res.status(404).json({ ...GUEST_TRACK_NOT_FOUND });
    try {
        const orderNumber = String(req.body?.orderNumber || '').trim().toUpperCase();
        const email = String(req.body?.email || '').trim().toLowerCase();
        const phone = String(req.body?.phone || '').trim();
        if (!orderNumber || (!email && !phone)) return fail();
        const order = await Order.findOne({ orderNumber, ...NOT_DELETED })
            .populate('user', 'email phone')
            .lean();
        if (!order) return fail();
        const emailMatches = email !== '' && String(order.user?.email || '').toLowerCase() === email;
        const phoneMatches = phone !== '' && phonesMatch(phone, order.user?.phone);
        if (!emailMatches && !phoneMatches) return fail();

        const config = await getShippingConfig();
        const shipment = shipmentBlock(config, order);
        const timeline = [{ status: 'pending', at: order.createdAt }];
        if (order.shippedAt) timeline.push({ status: 'shipped', at: order.shippedAt });
        if (order.deliveredAt) timeline.push({ status: 'delivered', at: order.deliveredAt });
        if (order.status === 'cancelled' || order.status === 'refunded') {
            timeline.push({ status: order.status, at: order.updatedAt || null });
        }
        const storedPhone = String(order.user?.phone || '').trim();
        return res.json({
            orderNumber: order.orderNumber,
            status: order.status,
            timeline,
            items: (order.items || []).map((item) => ({ name: item.name, quantity: item.quantity })),
            subtotal: order.subtotal,
            discount: order.discount,
            shippingCost: order.shippingCost,
            total: order.total,
            paymentMethod: order.paymentMethod,
            paymentStatus: order.paymentStatus,
            courierName: shipment.courierName,
            trackingNumber: shipment.trackingNumber,
            trackingUrl: shipment.trackingUrl,
            ...(storedPhone ? { phoneMasked: maskPhone(storedPhone) } : {}),
            city: order.shippingAddress?.city || '',
            createdAt: order.createdAt,
        });
    } catch (error) {
        return sendError(res, error, 500);
    }
};

// Order tracking is account-only (Ahsan, 2026-11-26: "user must
// be login for this"): same gate shape as the review gate — a
// guest attempt is refused before `protect` runs so the refusal
// can carry the sentence a shopper understands, not an auth
// error. A request WITH a token passes through to the normal
// guard stack.
const trackSignInGate = (req, res, next) => {
    if (!/^Bearer\s+\S+/i.test(String(req.headers.authorization || ''))) {
        return res.status(401).json({ message: 'Please sign in to track your order.' });
    }
    return next();
};

// @desc    Track one of the signed-in customer's own orders by its
//          order number. The email is never asked: it comes from
//          the account. An order belongs to the caller when it sits
//          on their account, or when the email it was placed with
//          is the account's email (so an order placed as guest
//          becomes trackable once that email's account is claimed
//          and signed in). A stranger's order and a nonexistent
//          number get the SAME answer — the lookup never confirms
//          someone else's order exists.
// @route   POST /api/storefront/track
// @access  Customer (signed in)
const trackOrder = async (req, res) => {
    try {
        const orderNumber = String(req.body?.orderNumber || '').trim().toUpperCase();
        if (!orderNumber) {
            return res.status(400).json({ message: 'Enter your order number.' });
        }
        const order = await Order.findOne({ orderNumber, ...NOT_DELETED })
            .populate('user', 'email')
            .lean();
        const accountEmail = String(req.user?.email || '').toLowerCase();
        const owns = Boolean(order) && (
            String(order.user?._id || '') === String(req.user?._id || '') ||
            (accountEmail !== '' && String(order.user?.email || '').toLowerCase() === accountEmail)
        );
        if (!owns) {
            return res.status(404).json({ message: 'No order matches that order number.' });
        }
        const config = await getShippingConfig();
        res.json({
            orderNumber: order.orderNumber,
            _id: order._id,
            canPayOnline: await orderCanPayOnline(order),
            status: order.status,
            paymentStatus: order.paymentStatus,
            paymentMethod: order.paymentMethod,
            items: (order.items || []).map((item) => ({
                name: item.name, price: item.price, quantity: item.quantity, image: item.image || '',
                variant: item.variant || '',
            })),
            subtotal: order.subtotal,
            discount: order.discount,
            shippingCost: order.shippingCost,
            total: order.total,
            shippingMethodName: order.shippingMethodName || '',
            deliveryOptionName: order.deliveryOptionName || '',
            createdAt: order.createdAt,
            city: order.shippingAddress?.city || '',
            country: order.shippingAddress?.country || '',
            shipment: shipmentBlock(config, order),
        });
    } catch (error) {
        sendError(res, error, 500);
    }
};

// Reviews are account-only (Ahsan, 2026-11-26): a guest attempt
// is refused before `protect` runs so the refusal can carry the
// sentence a shopper understands, not an auth error. A request
// WITH a token passes through to the normal guard stack.
const reviewSignInGate = (req, res, next) => {
    if (!/^Bearer\s+\S+/i.test(String(req.headers.authorization || ''))) {
        return res.status(401).json({ message: 'Please sign in to leave a review.' });
    }
    return next();
};

// @desc    Submit a product review from the storefront (lands in the
//          admin moderation queue as 'pending'). The reviewer is
//          the signed-in account — any name/email in the body is
//          ignored entirely; the review carries the account's own
//          identity through its user link.
// @route   POST /api/storefront/reviews
// @access  Customer (signed in)
// Toggle a helpful vote on an approved review. One vote per
// customer; helpfulCount is maintained atomically with the vote
// array so the two can never drift.
const toggleHelpfulVote = async (req, res) => {
    try {
        const review = await Review.findOne({ _id: req.params.id, status: 'approved' }).select('_id helpfulVotes').lean();
        if (!review) return res.status(404).json({ message: 'Review not found.' });
        const voted = (review.helpfulVotes || []).some((v) => String(v) === String(req.user._id));
        const updated = await Review.findOneAndUpdate(
            voted
                ? { _id: review._id, helpfulVotes: req.user._id }
                : { _id: review._id, helpfulVotes: { $ne: req.user._id } },
            voted
                ? { $pull: { helpfulVotes: req.user._id }, $inc: { helpfulCount: -1 } }
                : { $addToSet: { helpfulVotes: req.user._id }, $inc: { helpfulCount: 1 } },
            { new: true },
        ).select('helpfulCount').lean();
        const count = updated ? Math.max(0, updated.helpfulCount || 0) : Math.max(0, (review.helpfulVotes || []).length + (voted ? -1 : 1));
        if (updated && updated.helpfulCount < 0) {
            await Review.updateOne({ _id: review._id }, { $set: { helpfulCount: 0 } });
        }
        res.json({ helpfulCount: count, voted: !voted });
    } catch (error) {
        sendError(res, error, 500);
    }
};

const submitReview = async (req, res) => {
    try {
        const { product, rating, title, content } = req.body || {};
        if (!product || !rating || !String(title || '').trim() || !String(content || '').trim()) {
            return res.status(400).json({ message: 'Please complete the review form.' });
        }
        const target = await Product.findOne({ _id: product, ...PUBLISHED }).select('_id').lean();
        if (!target) return res.status(400).json({ message: 'This product is not available.' });

        const result = await invoke(createReview, {
            product,
            user: req.user._id,
            rating: Number(rating),
            title: String(title).trim(),
            content: String(content).trim(),
            status: 'pending',
        });
        if (result.code >= 400) return res.status(result.code).json(result.payload);
        return res.status(201).json({ message: 'Thank you — your review is awaiting approval.' });
    } catch (error) {
        sendError(res, error, 400);
    }
};

// ── Customer accounts ──────────────────────────────────────────────
// Customer sign-in is deliberately SEPARATE from the admin login:
// no staff 2FA enrolment, no Settings Lock, and staff accounts are
// refused here (the admin login refuses customers the same way).
// Tokens are the platform's ordinary session JWTs (same signer), so
// the shared `protect` middleware verifies them; the role check in
// requireCustomer is what scopes them to the storefront.
const customerSession = async (user) => ({
    _id: user._id,
    firstName: user.firstName || '',
    lastName: user.lastName || '',
    email: user.email,
    role: user.role,
    avatar: user.avatar,
    token: jwt.sign({ id: user._id, tv: user.tokenVersion || 0 }, await getJwtSignSecret(), { expiresIn: '30d' }),
});

const publicCustomer = (user) => ({
    _id: user._id,
    firstName: user.firstName || '',
    lastName: user.lastName || '',
    email: user.email,
    phone: user.phone || '',
    avatar: user.avatar,
    role: user.role,
    addresses: (user.addresses || []).map((address) => ({
        street: address.street, city: address.city, state: address.state,
        zipCode: address.zipCode, country: address.country, isDefault: Boolean(address.isDefault),
    })),
    createdAt: user.createdAt,
});

// Route guard for the account endpoints: runs after `protect` (which
// loaded req.user from the session token) and keeps staff tokens out.
const requireCustomer = (req, res, next) => {
    if (!req.user || req.user.role !== 'Customer') {
        return res.status(403).json({ message: 'This area is for customer accounts.' });
    }
    if (req.user.isActive === false) {
        return res.status(403).json({ message: 'This account has been deactivated.' });
    }
    return next();
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ── Coupon offers (distribution setup) ─────────────────────────────
// The customer-safe shape of a coupon: the code and the offer terms,
// never ids, usage counters or scoping internals.
const shapeOffer = (coupon, extra = {}) => ({
    code: coupon.code,
    description: coupon.description || '',
    discountType: coupon.discountType,
    discountValue: coupon.discountValue,
    // Phase 7 conditions, served so the storefront can state them
    // honestly ("Free shipping", "on orders over X", "First order
    // only"). minPurchaseAmount stays as the legacy mirror of
    // minOrderAmount for older storefront builds.
    minOrderAmount: coupon.minOrderAmount ?? (coupon.minPurchaseAmount || null),
    minPurchaseAmount: coupon.minOrderAmount ?? coupon.minPurchaseAmount ?? 0,
    firstOrderOnly: Boolean(coupon.firstOrderOnly),
    validUntil: coupon.validUntil || null,
    ...extra,
});

// An offer is listable only while it can actually be redeemed: active,
// inside its validity window, and with global usage left. (Per-order
// rules — minimum purchase, product scoping — still run through
// resolveCoupon when the code is applied.)
const offerIsLive = (coupon, now = new Date()) =>
    coupon.isActive &&
    (!coupon.validFrom || new Date(coupon.validFrom) <= now) &&
    !couponExpired(coupon.validUntil, now) &&
    (coupon.usageLimit === null || coupon.usageLimit === undefined || coupon.usedCount < coupon.usageLimit);

// Public offers: ONLY coupons the shop flagged "Show on storefront".
// The welcome coupon is never listed here — it is a personal grant,
// even if both flags were set on the same coupon.
const listPublicOffers = async () => {
    const coupons = await Coupon.find({
        showOnStorefront: true,
        isWelcome: { $ne: true },
        isActive: true,
        ...NOT_DELETED,
    }).sort({ createdAt: -1 }).lean();
    return coupons.filter((coupon) => offerIsLive(coupon)).map((coupon) => shapeOffer(coupon));
};

// @route   GET /api/storefront/offers
// @access  Public
const getOffers = async (req, res) => {
    try {
        return res.json({ offers: await listPublicOffers() });
    } catch (error) {
        return sendError(res, error, 500);
    }
};

// @route   GET /api/storefront/me/offers
// @access  Customer — public offers plus the customer's own granted
//          welcome coupon (marked welcome: true) while it is live.
const getMyOffers = async (req, res) => {
    try {
        const offers = await listPublicOffers();
        if (req.user?.welcomeCoupon) {
            const welcome = await Coupon.findOne({ _id: req.user.welcomeCoupon, ...NOT_DELETED }).lean();
            if (welcome && offerIsLive(welcome)) {
                offers.unshift(shapeOffer(welcome, { welcome: true }));
            }
        }
        return res.json({ offers });
    } catch (error) {
        return sendError(res, error, 500);
    }
};

// @route   POST /api/storefront/auth/register
// @access  Public
const registerCustomer = async (req, res) => {
    try {
        // Registration throttle (GAP A): attempts are counted per IP —
        // past the limit the endpoint refuses with the standard
        // too-many-attempts sentence before any account work happens.
        const registerKeys = [`customer-register-ip:${getClientIp(req)}`];
        const attempts = await throttleCount(registerKeys);
        if (attempts >= AUTH_THROTTLE.registerMaxAttempts) {
            const lock = await throttleLock(registerKeys);
            return res.status(429).json({
                message: lock.message || 'Too many attempts. Try again later.',
            });
        }
        await recordThrottleFailure(registerKeys, AUTH_THROTTLE.registerMaxAttempts);

        const { firstName, lastName, email, password, phone } = req.body || {};
        const cleanEmail = String(email || '').trim().toLowerCase();
        if (!String(firstName || '').trim() || !cleanEmail || !String(password || '')) {
            return res.status(400).json({ message: 'Please fill all required fields.' });
        }
        if (!EMAIL_PATTERN.test(cleanEmail)) {
            return res.status(400).json({ message: 'Enter a valid email address.' });
        }
        if (String(password).length < 6) {
            return res.status(400).json({ message: 'The password must be at least 6 characters.' });
        }
        const existing = await User.findOne({ email: cleanEmail, ...NOT_DELETED }).select('_id').lean();
        if (existing) {
            return res.status(400).json({ message: 'An account with this email already exists — sign in instead.' });
        }
        const usernameBase = (cleanEmail.split('@')[0] || 'customer').replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 24) || 'customer';
        const user = await new User({
            username: `${usernameBase}-${crypto.randomBytes(2).toString('hex')}`,
            email: cleanEmail,
            password: String(password),
            firstName: String(firstName).trim(),
            lastName: String(lastName || '').trim(),
            phone: String(phone || '').trim(),
            role: 'Customer',
        }).save();
        // Welcome-coupon grant (coupon distribution setup): when the
        // shop has flagged a welcome coupon, the new customer is
        // granted it automatically — it rides along in this response
        // (the signup notice) and in their signed-in offers, and
        // resolveCoupon honours it only for this customer.
        let welcomeCoupon = null;
        const welcome = await Coupon.findOne({ isWelcome: true, isActive: true, ...NOT_DELETED }).lean();
        if (welcome) {
            user.welcomeCoupon = welcome._id;
            await user.save();
            welcomeCoupon = shapeOffer(welcome, { welcome: true });
        }
        const session = await customerSession(user);
        require('../utils/sessionCookie').setSessionCookie(req, res, session.token);
        await require('./accountSettingsController').recordLoginSession(req, user);
        return res.status(201).json({ ...session, welcomeCoupon });
    } catch (error) {
        sendError(res, error, 400);
    }
};

// @route   POST /api/storefront/auth/login
// @access  Public — password only; the staff 2FA flow never applies
//          to customer accounts.
const loginCustomer = async (req, res) => {
    try {
        const email = String(req.body?.email || '').trim().toLowerCase();
        const password = String(req.body?.password || '');
        if (!email || !password) {
            return res.status(400).json({ message: 'Enter your email and password.' });
        }
        // Brute-force throttle (GAP A) — same rules as the staff
        // login: per account + per IP, one human sentence, and the
        // lock reveals nothing about whether the account exists.
        const throttleKeys = [`customer-login:${email}`, `customer-login-ip:${getClientIp(req)}`];
        const lock = await throttleLock(throttleKeys);
        if (lock.locked) {
            return res.status(429).json({ message: lock.message });
        }
        const user = await User.findOne({ email, ...NOT_DELETED }).select('+password');
        if (!user || user.role !== 'Customer') {
            await recordThrottleFailure(lockoutEntries(throttleKeys[0], throttleKeys[1]));
            return res.status(401).json({ message: 'Invalid email or password.' });
        }
        // Anonymised check FIRST: the scrub also sets isActive=false,
        // so checking deactivation first would shadow this message.
        if (user.anonymised) {
            return res.status(403).json({ message: 'This account has been closed.' });
        }
        if (user.isActive === false) {
            return res.status(403).json({ message: 'This account has been deactivated.' });
        }
        const isMatch = await user.comparePassword(password);
        if (!isMatch) {
            await recordThrottleFailure(lockoutEntries(throttleKeys[0], throttleKeys[1]));
            return res.status(401).json({ message: 'Invalid email or password.' });
        }
        await clearThrottle(throttleKeys);
        // Optional customer 2FA: an enrolled account owes a code
        // before any session exists (temp token, 5 minutes).
        if (user.twoFactorEnabled) {
            const tempToken = jwt.sign(
                { id: user._id, purpose: 'customer-2fa' },
                await getJwtSignSecret(),
                { expiresIn: '5m' },
            );
            return res.json({ twoFactorRequired: true, tempToken });
        }
        const session = await customerSession(user);
        require('../utils/sessionCookie').setSessionCookie(req, res, session.token);
        await require('./accountSettingsController').recordLoginSession(req, user);
        return res.json(session);
    } catch (error) {
        if (error.code === 'JWT_SIGNING_DISABLED') return sendError(res, error, 403);
        return sendError(res, error, 500);
    }
};

// ── Optional customer two-factor authentication ────────────────────
// Same TOTP + recovery-code machinery as staff, opt-in per customer
// from the account page. Setup stores an unconfirmed secret; only a
// live code enables it. Disabling needs the account password.
const { authenticator } = require('otplib');
authenticator.options = { window: 1 };
const { verifyAndClaimTotp } = require('../utils/totp');
const QRCode = require('qrcode');
const {
    generateRecoveryCodeSet,
    matchRecoveryCode,
} = require('../utils/recoveryCodes');

const generateCustomerTotpKey = () => {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    const bytes = crypto.randomBytes(20);
    let secret = '';
    let buffer = 0;
    let bits = 0;
    for (const byte of bytes) {
        buffer = (buffer << 8) | byte;
        bits += 8;
        while (bits >= 5) {
            secret += alphabet[(buffer >>> (bits - 5)) & 31];
            bits -= 5;
        }
    }
    if (bits > 0) secret += alphabet[(buffer << (5 - bits)) & 31];
    return secret;
};

const verifyCustomerTwoFactor = async (req, res) => {
    try {
        const { tempToken, code } = req.body || {};
        if (!tempToken || !code) {
            return res.status(400).json({ message: 'A verification code is required.' });
        }
        let decoded;
        try {
            decoded = jwt.verify(String(tempToken), await getJwtSecret(), {
                algorithms: ['HS256'],
            });
        } catch {
            return res.status(401).json({ message: 'This sign-in attempt expired — sign in again.' });
        }
        if (decoded.purpose !== 'customer-2fa') {
            return res.status(401).json({ message: 'This sign-in attempt expired — sign in again.' });
        }
        const throttleKeys = [`customer-2fa:${decoded.id}`, `customer-2fa-ip:${getClientIp(req)}`];
        const lock = await throttleLock(throttleKeys);
        if (lock.locked) return res.status(429).json({ message: lock.message });
        const user = await User.findOne({ _id: decoded.id, ...NOT_DELETED })
            .select('+twoFactorSecret +twoFactorRecoveryCodes');
        if (!user || user.role !== 'Customer' || !user.twoFactorEnabled || !user.twoFactorSecret) {
            return res.status(400).json({ message: 'Two-factor authentication is not enabled for this account.' });
        }
        const submitted = String(code).trim();
        if (await verifyAndClaimTotp(User, user, submitted)) {
            await clearThrottle(throttleKeys);
            const session = await customerSession(user);
        require('../utils/sessionCookie').setSessionCookie(req, res, session.token);
        await require('./accountSettingsController').recordLoginSession(req, user);
        return res.json(session);
        }
        const recoveryIndex = matchRecoveryCode(user.twoFactorRecoveryCodes, submitted);
        if (recoveryIndex >= 0) {
            user.twoFactorRecoveryCodes[recoveryIndex].usedAt = new Date();
            await user.save();
            await clearThrottle(throttleKeys);
            const session = await customerSession(user);
        require('../utils/sessionCookie').setSessionCookie(req, res, session.token);
        await require('./accountSettingsController').recordLoginSession(req, user);
        return res.json(session);
        }
        await recordThrottleFailure(lockoutEntries(throttleKeys[0], throttleKeys[1]));
        return res.status(400).json({ message: 'Invalid verification code — check your authenticator app and try again.' });
    } catch (error) {
        if (error.code === 'JWT_SIGNING_DISABLED') return sendError(res, error, 403);
        return sendError(res, error, 500);
    }
};

const setupCustomerTwoFactor = async (req, res) => {
    try {
        // Setting up 2FA changes how the account signs in, so the
        // account password is required before any secret is issued.
        const user = await User.findById(req.user._id).select('+twoFactorSecret +password');
        if (user.twoFactorEnabled) {
            return res.status(400).json({ message: 'Two-factor authentication is already enabled.' });
        }
        const password = String(req.body?.password || '');
        if (!password || !(await user.comparePassword(password))) {
            return res.status(401).json({ message: 'Enter your account password to set up two-factor authentication.' });
        }
        const secret = generateCustomerTotpKey();
        user.twoFactorSecret = secret;
        user.twoFactorLastUsedStep = null;
        await user.save();
        const otpauthUrl = authenticator.keyuri(user.email, 'Ecom Store', secret);
        const qrCode = await QRCode.toDataURL(otpauthUrl);
        return res.json({ secret, otpauthUrl, qrCode, enabled: false });
    } catch (error) {
        return sendError(res, error, 500);
    }
};

const enableCustomerTwoFactor = async (req, res) => {
    try {
        const code = String(req.body?.code || '').trim();
        const user = await User.findById(req.user._id).select('+twoFactorSecret');
        if (user.twoFactorEnabled) {
            return res.status(400).json({ message: 'Two-factor authentication is already enabled.' });
        }
        if (!user.twoFactorSecret) {
            return res.status(400).json({ message: 'Start the setup first, then confirm with a code.' });
        }
        if (!(await verifyAndClaimTotp(User, user, code))) {
            return res.status(400).json({ message: 'Invalid verification code — check your authenticator app and try again.' });
        }
        user.twoFactorEnabled = true;
        const recovery = generateRecoveryCodeSet();
        user.twoFactorRecoveryCodes = recovery.records;
        await user.save();
        return res.json({ enabled: true, recoveryCodes: recovery.plain });
    } catch (error) {
        return sendError(res, error, 500);
    }
};

const disableCustomerTwoFactor = async (req, res) => {
    try {
        const password = String(req.body?.password || '');
        const user = await User.findById(req.user._id).select('+password +twoFactorSecret');
        if (!(await user.comparePassword(password))) {
            return res.status(401).json({ message: 'Password is incorrect.' });
        }
        user.twoFactorEnabled = false;
        user.twoFactorSecret = null;
        user.twoFactorLastUsedStep = null;
        user.twoFactorRecoveryCodes = [];
        await user.save();
        return res.json({ enabled: false });
    } catch (error) {
        return sendError(res, error, 500);
    }
};

const customerTwoFactorStatus = async (req, res) => {
    return res.json({ enabled: Boolean(req.user.twoFactorEnabled) });
};

const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;
const hashResetToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
// The reset link carries a credential, so its host is FIXED (env or
// the production storefront) — never the request's Origin header,
// which anyone can spoof when requesting a reset for someone else's
// email (host-header poisoning). Same pattern as the admin flow's
// adminAppUrl.
const storefrontAppUrl = () =>
    (process.env.STOREFRONT_URL || 'https://storefront-gilt-xi.vercel.app').replace(/\/+$/, '');

// @desc    Request a customer password reset email (storefront
//          "Forgot password"). Mirrors the admin flow's mechanics —
//          hashed single-use token, 1-hour expiry, generic answer —
//          scoped to Customer accounts: staff accounts reset through
//          the admin panel, never from here.
// @route   POST /api/storefront/auth/forgot-password
// @access  Public — ALWAYS the same generic message (no enumeration).
const forgotCustomerPassword = async (req, res) => {
    const generic = {
        message: 'If an account with that email exists, a password reset link has been sent.',
    };
    try {
        const email = String(req.body?.email || '').trim().toLowerCase();
        if (email) {
            // Forgot-password throttle (GAP A): same rule as the staff
            // flow — past the limit the answer stays generic but no
            // token is issued and no email is sent.
            const forgotKeys = [`forgot-customer:${email}`, `forgot-ip:${getClientIp(req)}`];
            const already = await throttleCount(forgotKeys);
            if (already < AUTH_THROTTLE.forgotMaxRequests) {
                await recordThrottleFailure(forgotKeys, Number.MAX_SAFE_INTEGER);
                const user = await User.findOne({ email, ...NOT_DELETED });
                if (user && user.role === 'Customer' && user.isActive !== false) {
                    const token = crypto.randomBytes(32).toString('hex');
                    user.passwordResetTokenHash = hashResetToken(token);
                    user.passwordResetExpires = new Date(Date.now() + RESET_TOKEN_TTL_MS);
                    await user.save();
                    // Fail-soft: the helper logs and swallows a
                    // missing/failing email service; the response
                    // stays generic either way.
                    await sendCustomerPasswordResetEmail({
                        to: user.email,
                        resetUrl: `${storefrontAppUrl()}/reset-password?token=${token}`,
                    });
                }
            }
        }
        res.json(generic);
    } catch (error) {
        // Even a server error must not leak whether the account exists.
        console.error(`[storefront] forgot-password failed: ${error.message}`);
        res.json(generic);
    }
};

// @desc    Complete a customer password reset with the emailed token
// @route   POST /api/storefront/auth/reset-password
// @access  Public (the token is the credential)
const resetCustomerPassword = async (req, res) => {
    try {
        const { token, password } = req.body || {};
        if (!token || !password) {
            return res.status(400).json({ message: 'A reset token and a new password are required.' });
        }
        if (String(password).length < 6) {
            return res.status(400).json({ message: 'The new password must be at least 6 characters.' });
        }

        const user = await User.findOne({
            passwordResetTokenHash: hashResetToken(token),
            passwordResetExpires: { $gt: new Date() },
            ...NOT_DELETED,
        }).select('+passwordResetTokenHash');
        if (!user || user.role !== 'Customer' || user.isActive === false) {
            return res.status(400).json({
                message: 'This reset link is invalid or has expired. Request a new one.',
            });
        }

        // The pre-save hook bcrypt-hashes the new password; clearing
        // the token fields makes the link single-use.
        user.password = String(password);
        user.tokenVersion = (user.tokenVersion || 0) + 1;
        user.passwordResetTokenHash = null;
        user.passwordResetExpires = null;
        await user.save();

        res.json({ message: 'Your password has been reset. You can now sign in with your new password.' });
    } catch (error) {
        sendError(res, error, 500);
    }
};

// The signed-in customer's cart + wishlist, populated with the
// catalog shape so the account pages render without a second call.
// Entries whose product was deleted fall away (delete-impact already
// removes them at delete time; this is the belt to that suspenders).
const populatedLists = async (user) => {
    const populated = await User.findById(user._id)
        .populate({ path: 'cart.product', select: 'name slug price comparePrice image images stock status deletedAt category variants variantItems', populate: { path: 'category', select: 'name slug' } })
        .populate({ path: 'wishlist', select: 'name slug price comparePrice image images stock status deletedAt category variants variantItems', populate: { path: 'category', select: 'name slug' } })
        .lean();
    // Only PUBLISHED, live products may surface here: a product that
    // was unpublished (or trashed) after it entered the cart/wishlist
    // must not leak its name/price/image back to the shopper.
    const isPublishedLive = (product) =>
        Boolean(product) && product.status === 'published' && !product.deletedAt;
    const cart = (populated?.cart || [])
        .filter((entry) => isPublishedLive(entry.product))
        .map((entry) => ({ product: shapeCatalogProduct(entry.product), quantity: entry.quantity || 1, variant: entry.variant || '' }));
    const wishlist = (populated?.wishlist || []).filter(isPublishedLive).map(shapeCatalogProduct);
    return { cart, wishlist };
};

// @route   GET /api/storefront/me
// @access  Customer
const getMe = async (req, res) => {
    try {
        const { cart, wishlist } = await populatedLists(req.user);
        res.json({ ...publicCustomer(req.user), cart, wishlist });
    } catch (error) {
        sendError(res, error, 500);
    }
};

// @route   PUT /api/storefront/me
// @access  Customer — profile fields and the address book only; role,
//          email and security fields are not writable from here.
const updateMe = async (req, res) => {
    try {
        const user = await User.findById(req.user._id);
        if (!user) return res.status(404).json({ message: 'Account not found.' });
        const { firstName, lastName, phone, addresses } = req.body || {};
        if (firstName !== undefined) user.firstName = String(firstName).trim();
        if (lastName !== undefined) user.lastName = String(lastName).trim();
        if (phone !== undefined) user.phone = String(phone).trim();
        if (addresses !== undefined) {
            if (!Array.isArray(addresses)) {
                return res.status(400).json({ message: 'Addresses must be a list.' });
            }
            for (const address of addresses) {
                for (const field of ['street', 'city', 'state', 'zipCode', 'country']) {
                    if (!String(address?.[field] || '').trim()) {
                        return res.status(400).json({ message: 'Please complete every address.' });
                    }
                }
            }
            user.addresses = addresses.map((address) => ({
                street: String(address.street).trim(),
                city: String(address.city).trim(),
                state: String(address.state).trim(),
                zipCode: String(address.zipCode).trim(),
                country: String(address.country).trim(),
                isDefault: Boolean(address.isDefault),
            }));
        }
        await user.save();
        const { cart, wishlist } = await populatedLists(user);
        return res.json({ ...publicCustomer(user), cart, wishlist });
    } catch (error) {
        sendError(res, error, 400);
    }
};

// ── Customer avatar ────────────────────────────────────────────────
// The photo rides the platform's own storage resolution (Settings →
// Integrations): the rotation policy picks the entry, the original
// entry uploads through the SDK singleton and any other through the
// per-entry REST client — the same split as POST /api/media/upload.
// Like every asset in this system it is an AUTHENTICATED-type
// upload stored in canonical form: the response signer
// (utils/cloudinaryUrl signDeep) turns it into a signed delivery
// URL in every response that carries it (/me, the customer's
// reviews), which is what the storefront's <img> tags load. The
// folder is the media system's own profiles purpose
// (routes/media.js PURPOSE_FOLDERS).
const AVATAR_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const AVATAR_MAX_BYTES = 2 * 1024 * 1024;
const AVATAR_FOLDER = 'ecommerce-media/profiles';

// @route   POST /api/storefront/me/avatar
// @access  Customer — replace the signed-in customer's own profile
//          photo; the body is a base64 data URL, exactly the
//          contract POST /api/media/upload accepts from staff.
const updateMyAvatar = async (req, res) => {
    try {
        const { dataUrl } = req.body || {};
        if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) {
            return res.status(400).json({ message: 'Choose a photo to upload.' });
        }
        const mimeType = dataUrl.slice(5, dataUrl.indexOf(';'));
        if (!AVATAR_MIME_TYPES.includes(mimeType)) {
            return res.status(400).json({ message: 'Use a JPG, PNG or WebP photo.' });
        }
        const { dataUrlMatchesClaim } = require('../utils/fileSniff');
        if (!dataUrlMatchesClaim(dataUrl)) {
            return res.status(400).json({ message: 'That file is not really a photo.' });
        }
        // A base64 payload's byte size is 3/4 of its character length
        // (the same arithmetic POST /api/media/upload uses).
        const comma = dataUrl.indexOf(',');
        const fileSize = comma > 0 ? Math.floor(((dataUrl.length - comma - 1) * 3) / 4) : 0;
        if (!fileSize || fileSize > AVATAR_MAX_BYTES) {
            return res.status(400).json({ message: 'The photo must be 2 MB or smaller.' });
        }
        if (!(await isCloudinaryActive())) {
            return res.status(403).json({ message: 'Photo upload is not available right now.' });
        }
        const detail = await resolveUploadTargetDetailed({ fileSize });
        if (detail.blocked) {
            return res.status(400).json({ message: detail.blockMessage });
        }
        const target = detail.entry;
        if (!target || !target.configured || !target.isConnected) {
            return res.status(400).json({ message: 'Photo upload is not available right now.' });
        }
        const fallback = await getDefaultStorageEntry();
        const isDefault = Boolean(fallback) && target.slug === fallback.slug;
        // Avatars are PRIVATE (Phase A split): they upload as
        // authenticated-type and the stored URL records that type, so
        // the response signer keeps signing them — never public.
        const uploadParams = { folder: AVATAR_FOLDER, resource_type: 'image', type: 'authenticated' };
        const result = isDefault
            ? await cloudinary.uploader.upload(dataUrl, uploadParams)
            : await cloudinaryClient.upload(
                  { cloudName: target.cloudName, apiKey: target.apiKey, apiSecret: target.apiSecret },
                  dataUrl,
                  uploadParams,
              );
        if (!result?.public_id) {
            return res.status(502).json({ message: 'The photo could not be uploaded. Try again.' });
        }
        const user = await User.findById(req.user._id);
        if (!user) return res.status(404).json({ message: 'Account not found.' });
        user.avatar = canonicalUrl({
            resourceType: result.resource_type || 'image',
            publicId: result.public_id,
            format: result.format || mimeType.split('/')[1],
            cloudName: target.cloudName,
            deliveryType: 'authenticated',
        });
        await user.save();
        const { cart, wishlist } = await populatedLists(user);
        return res.json({ ...publicCustomer(user), cart, wishlist });
    } catch (error) {
        sendError(res, error, 400);
    }
};

// @route   PUT /api/storefront/me/password
// @access  Customer — change own password: the current password is
//          the credential, the new one must differ and meet the same
//          minimum as registration.
const changeMyPassword = async (req, res) => {
    try {
        const { currentPassword, newPassword } = req.body || {};
        if (!String(currentPassword || '') || !String(newPassword || '')) {
            return res.status(400).json({ message: 'Enter your current password and a new password.' });
        }
        if (String(newPassword).length < 6) {
            return res.status(400).json({ message: 'The new password must be at least 6 characters.' });
        }
        if (String(newPassword) === String(currentPassword)) {
            return res.status(400).json({ message: 'The new password must be different from your current password.' });
        }
        const user = await User.findById(req.user._id).select('+password');
        if (!user) return res.status(404).json({ message: 'Account not found.' });
        const isMatch = await user.comparePassword(String(currentPassword));
        if (!isMatch) {
            return res.status(400).json({ message: 'Your current password is incorrect.' });
        }
        user.password = String(newPassword);
        user.passwordChangedAt = new Date();
        user.tokenVersion = (user.tokenVersion || 0) + 1;
        await user.save();
        return res.json({ message: 'Your password has been changed.' });
    } catch (error) {
        sendError(res, error, 500);
    }
};

// @route   PUT /api/storefront/me/cart
// @access  Customer — replaces the saved cart (the storefront syncs
//          its local cart here while signed in).
const updateCart = async (req, res) => {
    try {
        const { items } = req.body || {};
        if (!Array.isArray(items)) {
            return res.status(400).json({ message: 'Cart items must be a list.' });
        }
        const cart = [];
        for (const item of items) {
            const quantity = parseInt(item?.quantity, 10);
            if (!item?.product || !Number.isFinite(quantity) || quantity < 1) continue;
            const product = await Product.findOne({ _id: item.product, ...PUBLISHED }).select('_id variantItems').lean();
            if (!product) continue;
            // The saved cart keeps the line's combination label
            // (Phase 10) — validated against the product: a variant
            // product line whose combination is gone is dropped, not
            // silently re-pointed at another combination.
            if (hasVariants(product)) {
                const variantItem = findVariant(product, item.variant);
                if (!variantItem) continue;
                cart.push({ product: product._id, quantity, variant: variantItem.label });
            } else {
                cart.push({ product: product._id, quantity, variant: '' });
            }
        }
        const user = await User.findById(req.user._id);
        user.cart = cart;
        user.cartUpdatedAt = new Date();
        if (cart.length === 0) user.cartReminderSentAt = null;
        await user.save();
        const { cart: populated } = await populatedLists(user);
        return res.json({ cart: populated });
    } catch (error) {
        sendError(res, error, 400);
    }
};

// @route   PUT /api/storefront/me/wishlist
// @access  Customer — replaces the wishlist with the given products.
const updateWishlist = async (req, res) => {
    try {
        const { productIds } = req.body || {};
        if (!Array.isArray(productIds)) {
            return res.status(400).json({ message: 'Wishlist items must be a list.' });
        }
        const valid = await Product.find({ _id: { $in: productIds }, ...PUBLISHED }).select('_id').lean();
        const validIds = new Set(valid.map((entry) => String(entry._id)));
        const user = await User.findById(req.user._id);
        user.wishlist = productIds.filter((id) => validIds.has(String(id)));
        await user.save();
        const { wishlist } = await populatedLists(user);
        return res.json({ wishlist });
    } catch (error) {
        sendError(res, error, 400);
    }
};

const shapeMyOrder = async (order, config) => {
    const obj = typeof order.toObject === 'function' ? order.toObject() : { ...order };
    // Item names ride the snapshot taken at order time; legacy lines
    // that predate it resolve from the product record in ANY state
    // (a deleted product still names the line — customers never see
    // a "deleted" marker, the name simply keeps displaying).
    const legacyIds = [...new Set(
        (obj.items || []).filter((item) => !item.name && item.product).map((item) => String(item.product)),
    )];
    const legacyNames = new Map();
    if (legacyIds.length) {
        const products = await Product.find({ _id: { $in: legacyIds } }).select('name').lean();
        for (const product of products) legacyNames.set(String(product._id), product.name);
    }
    return {
        _id: obj._id,
        orderNumber: obj.orderNumber,
        status: obj.status,
        paymentStatus: obj.paymentStatus,
        paymentMethod: obj.paymentMethod,
        items: (obj.items || []).map((item) => ({
            name: item.name || legacyNames.get(String(item.product)) || '',
            price: item.price, quantity: item.quantity, image: item.image || '',
            variant: item.variant || '',
        })),
        subtotal: obj.subtotal,
        discount: obj.discount,
        shippingCost: obj.shippingCost,
        shippingMethodName: obj.shippingMethodName || '',
        deliveryOptionName: obj.deliveryOptionName || '',
        total: obj.total,
        shippingAddress: obj.shippingAddress || null,
        createdAt: obj.createdAt,
        shipment: shipmentBlock(config, obj),
    };
};

// @route   GET /api/storefront/me/orders
// @access  Customer
const getMyOrders = async (req, res) => {
    try {
        const config = await getShippingConfig();
        const orders = await Order.find({ user: req.user._id, ...NOT_DELETED }).sort({ createdAt: -1 });
        const shaped = [];
        for (const order of orders) shaped.push(await shapeMyOrder(order, config));
        res.json(shaped);
    } catch (error) {
        sendError(res, error, 500);
    }
};

// @route   GET /api/storefront/me/orders/:id
// @access  Customer — only ever the caller's own orders.
const getMyOrder = async (req, res) => {
    try {
        const order = await Order.findOne({ _id: req.params.id, user: req.user._id, ...NOT_DELETED });
        if (!order) return res.status(404).json({ message: 'Order not found.' });
        const config = await getShippingConfig();
        const shaped = await shapeMyOrder(order, config);
        shaped.canPayOnline = await orderCanPayOnline(order);
        res.json(shaped);
    } catch (error) {
        sendError(res, error, 500);
    }
};

// @route   GET /api/storefront/me/reviews
// @access  Customer — the caller's OWN reviews, every status
//          (pending ones included: the account page shows the
//          customer what they wrote, not only what is public).
const getMyReviews = async (req, res) => {
    try {
        const reviews = await Review.find({ user: req.user._id, ...NOT_DELETED })
            .sort({ createdAt: -1 })
            .populate('product', 'name slug image images')
            .lean();
        res.json(reviews.map((review) => {
            const product = review.product || null;
            const shaped = product ? shapeCatalogProduct(product) : null;
            return {
                _id: review._id,
                rating: review.rating,
                title: review.title,
                content: review.content,
                status: review.status,
                createdAt: review.createdAt,
                product: {
                    name: product?.name || '',
                    slug: product?.slug || '',
                    image: shaped?.image || '',
                },
            };
        }));
    } catch (error) {
        sendError(res, error, 500);
    }
};

module.exports = {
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
};
