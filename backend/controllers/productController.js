const Product = require('../models/Product');
const Category = require('../models/Category');
const Brand = require('../models/Brand');
const mongoose = require('mongoose');
const { logActivity, actorExtra } = require('../utils/activity');
const { formatStoreMoney } = require('../utils/money');
const { NOT_DELETED, applySoftDelete } = require('../utils/softDelete');
const { detachForDelete } = require('../utils/deleteImpact');
const { sendError } = require('../utils/apiError');
const { normalizeVariantData, derivePriceStock } = require('../utils/variants');
const { resolveSlug, slugify } = require('../utils/slug');
const { wantsPagination, sendPaginatedList } = require('../utils/listQuery');

// Every catch answers through sendError (utils/apiError): a
// duplicate slug/SKU gets its clean sentence, a Mongoose validation
// failure becomes a short main-point message, and deliberate
// hand-thrown sentences pass through byte-identical — raw system
// text never leaves the API (Ahsan's toast rule).

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const resolveReference = async (Model, value, label, required = false) => {
    if (value === undefined || value === null || value === '') {
        if (required) throw new Error(`${label} is required`);
        return undefined;
    }

    const reference = typeof value === 'object' ? value._id || value.name : value;
    // A syntactically valid ObjectId is not enough on its own: the
    // referenced record must actually exist (and be live), exactly as
    // the name lookup below already demands. Without this check a
    // made-up or long-deleted id passed validation untouched and was
    // stored as a dangling reference (found by the deep check: a
    // product kept a brand id that exists nowhere).
    if (mongoose.isValidObjectId(reference)) {
        const byId = await Model.findOne({ _id: reference, ...NOT_DELETED }).select('_id');
        if (!byId) throw new Error(`${label} "${reference}" not found`);
        return byId._id;
    }

    const record = await Model.findOne({
        name: { $regex: `^${escapeRegex(String(reference).trim())}$`, $options: 'i' },
        ...NOT_DELETED
    }).select('_id');

    if (!record) throw new Error(`${label} "${reference}" not found`);
    return record._id;
};

// A placeholder SKU for a draft saved before its real SKU was typed
// (the outside-click draft save): derived from the product's name so
// it stays recognisable in the list, suffixed until it is free. The
// user replaces it with the real SKU when finishing the draft — the
// normal save path never generates one.
const generateDraftSku = async (name) => {
    const stem = (slugify(name || 'product') || 'product')
        .toUpperCase()
        .replace(/^-+|-+$/g, '')
        .slice(0, 24) || 'PRODUCT';
    for (let attempt = 0; attempt < 8; attempt++) {
        const candidate = `${stem}-D${Math.floor(1000 + Math.random() * 9000)}${attempt ? `-${attempt}` : ''}`;
        // eslint-disable-next-line no-await-in-loop
        if (!(await Product.exists({ sku: candidate }))) return candidate;
    }
    return `${stem}-D${Date.now()}`;
};

const MAX_PRODUCT_IMAGES = 7;

// One gallery entry in the canonical shape the API speaks: `alt` and
// `isMain`. The legacy names (altText / isPrimary) are mirrored alongside
// so anything still reading the raw document sees the same values.
const canonicalEntry = (entry, isMain) => {
    const out = {
        url: String(entry.url || '').trim(),
        alt: entry.alt ?? entry.altText ?? '',
        isMain: Boolean(isMain),
        altText: entry.alt ?? entry.altText ?? '',
        isPrimary: Boolean(isMain),
    };
    if (entry.publicId) out.publicId = entry.publicId;
    if (entry.mediaId && mongoose.isValidObjectId(entry.mediaId)) {
        out.mediaId = entry.mediaId;
    }
    return out;
};

// Turns whatever the client sent — a gallery array, or the legacy single
// `image` string — into the stored contract: at most 7 entries, exactly
// one main, the main entry FIRST, and the top-level `image` mirroring the
// main URL. Keys absent from the request stay absent, so a partial update
// cannot wipe the gallery by omission.
const normalizeGallery = (data, normalized) => {
    if (Array.isArray(data.images)) {
        const entries = data.images
            .filter((entry) => entry && typeof entry.url === 'string' && entry.url.trim())
            .map((entry) => ({ entry, wantsMain: Boolean(entry.isMain ?? entry.isPrimary) }));

        if (entries.length > MAX_PRODUCT_IMAGES) {
            throw new Error(`A product can have at most ${MAX_PRODUCT_IMAGES} images.`);
        }

        const mainIndex = Math.max(0, entries.findIndex((e) => e.wantsMain));
        const ordered = entries.length
            ? [entries[mainIndex], ...entries.filter((_, i) => i !== mainIndex)]
            : [];

        normalized.images = ordered.map((e, i) => canonicalEntry(e.entry, i === 0));
        normalized.image = normalized.images[0]?.url || '';
        return;
    }

    if (typeof data.image === 'string') {
        const url = data.image.trim();
        normalized.image = url;
        normalized.images = url
            ? [canonicalEntry({ url, alt: data.imageAlt ?? '' }, true)]
            : [];
    }
};

// Responses speak the same contract the writes store. Records written
// before the gallery (altText / isPrimary, main not first, no `image`
// mirror) are reshaped on the way out instead of needing a migration.
const shapeProduct = (product) => {
    if (!product) return product;
    const obj = typeof product.toObject === 'function'
        ? product.toObject()
        : { ...product };

    const raw = Array.isArray(obj.images) ? obj.images : [];
    const entries = raw
        .filter((entry) => entry && entry.url)
        .map((entry) => ({ entry, wantsMain: Boolean(entry.isMain ?? entry.isPrimary) }));
    const mainIndex = Math.max(0, entries.findIndex((e) => e.wantsMain));
    const ordered = entries.length
        ? [entries[mainIndex], ...entries.filter((_, i) => i !== mainIndex)]
        : [];

    obj.images = ordered.map((e, i) => canonicalEntry(e.entry, i === 0));
    obj.image = obj.images[0]?.url || (typeof obj.image === 'string' ? obj.image : '');
    return obj;
};

// Ahsan's product rule (Main → Sub → Product): a product's category
// must be a SUBcategory — a category that itself has a parent. The
// refusal is one short main point (the toast rule).
const assertSubCategory = async (categoryId) => {
    const category = await Category.findOne({ _id: categoryId, ...NOT_DELETED })
        .select('parent')
        .lean();
    if (category && !category.parent) {
        throw new Error('Products can only be added to a sub category.');
    }
};

const normalizeProductInput = async (data, { existingCategoryId = null, existingId = null, existingName = null, existingVariants = null, draft = false, isUpdate = false } = {}) => {
    const normalized = { ...data };

    // The draft-save flag (admin outside-click save) is an instruction
    // for this layer, never a stored field.
    delete normalized.draftSave;

    // The soft-delete stamps are server-owned (soft delete writes
    // them with the tombstone swap; the Deleted Items restore clears
    // them): a create/update body must never carry them — a product
    // born trashed would be invisible everywhere while still holding
    // its slug/SKU, and an update carrying them could trash or
    // un-trash a product while skipping the delete guard entirely.
    delete normalized.deletedAt;
    delete normalized.deletedBy;
    delete normalized.deletedUniques;
    delete normalized.deletedLinks;
    // Slug history is server-written on rename only — a body carrying
    // previousSlugs could reserve/steal other records' redirects.
    delete normalized.previousSlugs;

    // The rating aggregates are server-owned too (Phase C, PC3-01):
    // they are recomputed from approved reviews by the review sync —
    // a create/update body carrying them would let staff (or a
    // compromised staff session) fake a product's rating and review
    // count without a single review existing.
    delete normalized.averageRating;
    delete normalized.reviewCount;

    if (data.category !== undefined) {
        if (draft && (data.category === '' || data.category === null)) {
            // A draft may be uncategorised for now (the schema allows
            // a null category — the same state a category delete
            // detaches a product into); the normal save still demands
            // a real subcategory before the product can go live.
            delete normalized.category;
        } else {
            normalized.category = await resolveReference(Category, data.category, 'Category', true);
            // The sub-category rule binds a CREATE outright, and an UPDATE
            // only when the category actually changes: a product already
            // sitting in a main category (grandfathered — it was filed
            // before the rule) keeps saving its other fields untouched.
            // A DRAFT save skips the rule entirely: the product is not
            // on the storefront, and the normal save enforces the rule
            // before it can be published.
            if (!draft && (!existingCategoryId || String(normalized.category) !== String(existingCategoryId))) {
                await assertSubCategory(normalized.category);
            }
        }
    }
    if (data.brand !== undefined) {
        const resolvedBrand = await resolveReference(Brand, data.brand, 'Brand');
        // Brand is optional: an explicit empty/null from the client
        // means "no brand" — write null so an update actually clears
        // a brand set earlier (resolveReference answers undefined for
        // empty, and an undefined value is dropped from the update,
        // which would silently keep the old brand).
        normalized.brand = resolvedBrand ?? null;
    }
    // Slug (owner's pattern, utils/slug): on CREATE a missing slug is
    // generated from the name; an explicitly provided one is
    // normalised and respected. Either way a collision is suffixed
    // (-2, -3, …) instead of failing the save. On UPDATE an absent
    // slug key leaves the stored slug untouched; an emptied one
    // regenerates from the current name.
    if (existingId) {
        if (data.slug === undefined) {
            delete normalized.slug;
        } else {
            normalized.slug = await resolveSlug(Product, {
                slug: data.slug,
                name: normalized.name ?? existingName,
                excludeId: existingId,
            });
            const existingDoc = await Product.findById(existingId).select('slug previousSlugs').lean();
            if (existingDoc?.slug && existingDoc.slug !== normalized.slug) {
                normalized.previousSlugs = [...new Set([...(existingDoc.previousSlugs || []), existingDoc.slug])].filter((s) => s !== normalized.slug);
            }
        }
    } else {
        normalized.slug = await resolveSlug(Product, {
            slug: normalized.slug,
            name: normalized.name,
        });
    }

    // Draft saves (the admin's outside-click save) are allowed to be
    // incomplete — the record sits in Draft status, off the storefront,
    // until it is finished through the normal save, which keeps full
    // validation. Only the schema's hard-required fields are filled,
    // and only when the form left them blank: a placeholder SKU, the
    // name standing in for an unwritten description, a zero price.
    // On an UPDATE a field the payload never mentions keeps its
    // stored value — only a field that was carried in blank (cleared
    // in the form) is refilled.
    if (draft) {
        if (!normalized.sku && (!isUpdate || 'sku' in data)) {
            normalized.sku = await generateDraftSku(normalized.name);
        }
        if (!normalized.description && (!isUpdate || 'description' in data)) {
            normalized.description = normalized.name || 'Draft product';
        }
        if (
            (normalized.price === undefined || normalized.price === null || normalized.price === '') &&
            (!isUpdate || 'price' in data)
        ) {
            normalized.price = 0;
        }
    }

    normalizeGallery(data, normalized);

    // Variants (Phase 10): only when the payload speaks about them at
    // all — a partial update that omits both keys leaves the stored
    // combinations untouched. When it does speak, the pair is
    // canonicalised together (utils/variants) and, for a variant
    // product, price/stock are DERIVED from the combinations: the
    // payload's own price/stock never win over the combinations.
    if (data.variants !== undefined || data.variantItems !== undefined) {
        // A partial payload merges with the stored combinations: a
        // write carrying only variantItems keeps the stored option
        // groups (and vice versa) instead of failing or wiping the
        // other half. An explicitly EMPTY array on either side —
        // with nothing non-empty on the other — clears variants
        // entirely, back to a simple product.
        const sentGroups = Array.isArray(data.variants) ? data.variants : undefined;
        const sentItems = Array.isArray(data.variantItems) ? data.variantItems : undefined;
        const clearsVariants =
            (sentGroups !== undefined && sentGroups.length === 0 && !(sentItems && sentItems.length))
            || (sentItems !== undefined && sentItems.length === 0 && !(sentGroups && sentGroups.length));
        const { variants, variantItems } = clearsVariants
            ? { variants: [], variantItems: [] }
            : normalizeVariantData(
                {
                    variants: sentGroups ?? existingVariants?.variants ?? [],
                    variantItems: sentItems ?? existingVariants?.variantItems ?? [],
                },
                normalized.sku || data.sku
            );
        normalized.variants = variants;
        normalized.variantItems = variantItems;
        if (variantItems.length) {
            const derived = derivePriceStock(variantItems);
            normalized.price = derived.price;
            normalized.stock = derived.stock;
        }
    } else if (existingVariants?.variantItems?.length) {
        // The payload says nothing about variants, but the stored
        // product HAS combinations: price/stock are derived mirrors,
        // so a partial update carrying its own price/stock must not
        // diverge them. Recompute from the stored combinations —
        // this also self-heals a mirror diverged by an older write.
        const derived = derivePriceStock(existingVariants.variantItems);
        normalized.price = derived.price;
        normalized.stock = derived.stock;
    }

    return normalized;
};

// @desc    Fetch all products
// @route   GET /api/products
// @access  Admin (staff + Products permission — closed in the Claude 8.3 round)
const getProducts = async (req, res) => {
    try {
        const products = await Product.find({ ...NOT_DELETED }).populate('category brand');
        await Product.withCodes(products);
        const shaped = products.map(shapeProduct);
        // Server-side pagination (Phase 15): only when the caller
        // asks for a page — see utils/listQuery.js.
        if (wantsPagination(req)) {
            return await sendPaginatedList(req, res, {
                moduleKey: 'products',
                segment: 'products',
                rows: shaped,
            });
        }
        res.json(shaped);
    } catch (error) {
        sendError(res, error, 500);
    }
};

// @desc    Fetch one product
// @route   GET /api/products/:id
// @access  Admin (staff + Products permission — closed in the Claude 8.3 round)
const getProductById = async (req, res) => {
    try {
        const product = await Product.findOne({ _id: req.params.id, ...NOT_DELETED }).populate('category brand');
        if (!product) {
            return res.status(404).json({ message: 'Product not found' });
        }
        await Product.withCodes(product);
        res.json(shapeProduct(product));
    } catch (error) {
        sendError(res, error, 500);
    }
};

// @desc    Create a product
// @route   POST /api/products
// @access  Admin
const createProduct = async (req, res) => {
    try {
        const product = new Product(await normalizeProductInput(req.body, { draft: req.body?.draftSave === true }));

        const createdProduct = await product.save();
        await logActivity('CREATE', `Product created: ${createdProduct.name}`, { productId: createdProduct._id }, actorExtra(req, 'Products', 'product', createdProduct._id));
        res.status(201).json(shapeProduct(createdProduct));
    } catch (error) {
        sendError(res, error, { status: 400, noun: 'product' });
    }
};

// @desc    Update a product
// @route   PUT /api/products/:id
// @access  Admin
const updateProduct = async (req, res) => {
    try {
        const before = await Product.findOne({ _id: req.params.id, ...NOT_DELETED }).select('price name category variants variantItems').lean();

        const product = await Product.findOneAndUpdate(
            { _id: req.params.id, ...NOT_DELETED },
            await normalizeProductInput(req.body, {
                existingCategoryId: before?.category ?? null,
                existingId: req.params.id,
                existingName: before?.name ?? null,
                existingVariants: before
                    ? { variants: before.variants || [], variantItems: before.variantItems || [] }
                    : null,
                draft: req.body?.draftSave === true,
                isUpdate: true,
            }),
            { new: true, runValidators: true }
        );

        if (!product) {
            return res.status(404).json({ message: 'Product not found' });
        }

        // A price change is one of the events the dashboard's Recent
        // Activity feed exists for.
        if (before && req.body.price !== undefined && Number(req.body.price) !== before.price) {
            await logActivity(
                'PRICE_UPDATE',
                `Price updated for ${product.name}: ${await formatStoreMoney(before.price)} → ${await formatStoreMoney(product.price)}`,
                { productId: product._id },
                actorExtra(req, 'Products', 'product', product._id)
            );
        } else {
            await logActivity('UPDATE', `Product updated: ${product.name}`, { productId: product._id }, actorExtra(req, 'Products', 'product', product._id));
        }

        res.json(shapeProduct(product));
    } catch (error) {
        sendError(res, error, { status: 400, noun: 'product' });
    }
};

// @desc    Delete a product (soft — Settings → Deleted Items)
// @route   DELETE /api/products/:id
// @access  Admin
const deleteProduct = async (req, res) => {
    try {
        const product = await Product.findOne({ _id: req.params.id, ...NOT_DELETED });
        if (!product) {
            return res.status(404).json({ message: 'Product not found' });
        }
        // Delete-impact: the product leaves every customer's cart
        // and favorites/liked/wishlist lists; the removals are
        // snapshotted onto the record so a restore re-links exactly.
        // Orders and reviews are history — never touched.
        const snapshot = await detachForDelete('products', product);
        if (snapshot) product.set('deletedLinks', snapshot);
        applySoftDelete(Product, product, req.user?._id);
        await product.save();
        await logActivity('DELETE', `Product deleted: ${product.name}`, { productId: product._id }, actorExtra(req, 'Products', 'product', product._id));
        res.json({ message: 'Product removed successfully' });
    } catch (error) {
        sendError(res, error, 500);
    }
};

module.exports = {
    getProducts,
    getProductById,
    createProduct,
    updateProduct,
    deleteProduct
};

