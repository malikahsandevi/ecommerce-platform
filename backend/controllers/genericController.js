const {
    NOT_DELETED,
    supportsSoftDelete,
    applySoftDelete,
} = require('../utils/softDelete');
const { detachForDelete } = require('../utils/deleteImpact');
const { sendError } = require('../utils/apiError');
const { slugify, resolveSlug } = require('../utils/slug');
const { logActivity, actorExtra } = require('../utils/activity');
const { wantsPagination, sendPaginatedList } = require('../utils/listQuery');

// Paginated-list wiring per model (Phase 15): moduleKey keys the
// search/filter mirrors, segment the sort-column map. Models not
// listed fall back to a generic field set — their lists are not
// panel modules (Setting), and without a `page` parameter nothing
// changes for them at all.
const LIST_CONFIG_BY_MODEL = {
    Product: { moduleKey: 'products', segment: 'products' },
    Category: { moduleKey: 'categories', segment: 'categories' },
    Brand: { moduleKey: 'brands', segment: 'brands' },
    Coupon: { moduleKey: 'coupons', segment: 'coupons' },
    Media: { moduleKey: 'media', segment: 'media' },
    Review: { moduleKey: 'reviews', segment: 'reviews' },
    User: { moduleKey: 'users', segment: 'customers' },
};

const MODULE_BY_MODEL = { Product: 'Products', Category: 'Categories', Brand: 'Brands', Coupon: 'Coupons', Media: 'Media', Review: 'Reviews', User: 'Users', Setting: 'Settings' };
const labelOf = (doc) => doc?.name || doc?.title || doc?.code || doc?.email || doc?.slug || String(doc?._id || '');

// Delete-impact modules served by this shared controller: deleting a
// category or brand no longer REFUSES while live records point at it
// (the e006341 block) — Ahsan's newer rule supersedes it: the delete
// confirmation WARNS about the links, and the delete DETACHES them
// (products become uncategorized / brandless, subcategories become
// top-level), snapshotting what was removed onto the trashed record
// so a restore re-links exactly (utils/deleteImpact).
const DELETE_IMPACT_MODULES = { Category: 'categories', Brand: 'brands' };

// Every catch answers through utils/apiError's sendError: a
// duplicate unique field (slug / code / …) gets its clean sentence,
// a Mongoose validation failure becomes a short main-point message,
// and deliberate hand-thrown sentences pass through byte-identical —
// raw system text never leaves the API (Ahsan's toast rule).

// The soft-delete stamps are server-owned: soft delete writes them
// (with the tombstone swap of unique values) and the Deleted Items
// restore clears them. A create/update body carrying them could
// birth a record already trashed — invisible in every list yet still
// holding its unique values — or trash/un-trash a record while
// skipping every side effect and guard on those paths.
const stripServerOwnedFields = (body) => {
    const clean = { ...(body || {}) };
    delete clean.deletedAt;
    delete clean.deletedBy;
    delete clean.deletedUniques;
    delete clean.deletedLinks;
    delete clean.usedCount;
    return clean;
};

// Mass-assignment allowlists: a generic create/update body may only
// carry the fields the panel legitimately edits for that model.
// Everything else — identity (_id, code/publicId), slug history
// (previousSlugs, written server-side on rename), counters
// (usedCount/usageCount), ownership (uploadedBy, forced to the
// caller), storage internals and timestamps — is dropped, never
// stored, however the body spells it.
const WRITABLE_FIELDS_BY_MODEL = {
    Category: ['name', 'slug', 'description', 'image', 'parent', 'alsoParents', 'metaTitle', 'metaDescription', 'isActive', 'sortOrder'],
    Brand: ['name', 'slug', 'description', 'logo', 'website', 'metaTitle', 'metaDescription', 'isActive'],
    Coupon: ['code', 'description', 'discountType', 'discountValue', 'minPurchaseAmount', 'minOrderAmount', 'firstOrderOnly', 'maxDiscountAmount', 'usageLimit', 'perCustomerLimit', 'validFrom', 'validUntil', 'applicableProducts', 'applicableCategories', 'applicableUsers', 'isActive', 'showOnStorefront', 'isWelcome'],
    Media: ['filename', 'originalName', 'url', 'path', 'mimeType', 'size', 'extension', 'dimensions', 'storageType', 'storageEntry', 'entityType', 'entityId', 'variants', 'title', 'altText', 'caption', 'description', 'tags', 'status', 'isActive', 'isPublic', 'visibility'],
};
const NEVER_WRITABLE = new Set([
    '_id', 'id', 'code', 'publicId', 'previousSlugs', '__v',
    'createdAt', 'updatedAt', 'deletedAt', 'deletedBy',
    'deletedUniques', 'deletedLinks', 'usedCount', 'usageCount',
    'uploadedBy', 'storageEntry', 'gridFsFileId',
    'optimization', 'optimizationHistory',
]);
const pickWritableFields = (Model, body) => {
    const source = stripServerOwnedFields(body);
    const allowed = WRITABLE_FIELDS_BY_MODEL[Model.modelName];
    const clean = {};
    for (const [key, value] of Object.entries(source)) {
        // Coupon's `code` is its customer-facing redeem code (panel-editable);
        // every other model's code is the server-generated public id.
        if (NEVER_WRITABLE.has(key)
            && !(Model.modelName === 'Coupon' && key === 'code')
            // Media storageEntry only reaches here after the route's
            // ownership-claim check matched it against the claim.
            && !(Model.modelName === 'Media' && key === 'storageEntry')) continue;
        if (allowed ? allowed.includes(key) : Boolean(Model.schema?.path(key))) {
            clean[key] = value;
        }
    }
    return clean;
};

// Shared CRUD for the simple catalogue modules. Models carrying the
// soft-delete fields (utils/softDelete) read as if trashed records do
// not exist and their DELETE stamps the record instead of removing
// it — the record waits in Settings → Deleted Items for a restore or
// a permanent delete. Models without the fields (the Setting document
// itself) keep the original hard behaviour, untouched.
const genericController = (Model) => {
    const soft = supportsSoftDelete(Model);
    const liveFilter = soft ? { ...NOT_DELETED } : {};
    const findLiveById = (id) =>
        soft ? Model.findOne({ _id: id, ...NOT_DELETED }) : Model.findById(id);
    // Slug-bearing modules (Category, Brand) get the owner's slug
    // pattern (utils/slug): auto-generate from the name when missing,
    // respect an explicit slug, suffix -2/-3 on collision instead of
    // failing. Models without a slug path (Setting, Coupon, Media)
    // are untouched.
    const hasSlug = Boolean(Model.schema?.path('slug'));

    return {
        getAll: async (req, res) => {
            try {
                const items = await Model.find(liveFilter);
                // Models with a public `code` backfill it lazily here, so
                // legacy records gain one just by being listed.
                if (typeof Model.withCodes === 'function') await Model.withCodes(items);
                // Server-side pagination (Phase 15): only when the
                // caller asks for a page — see utils/listQuery.js.
                if (wantsPagination(req)) {
                    const cfg = LIST_CONFIG_BY_MODEL[Model.modelName] || {
                        moduleKey: Model.modelName.toLowerCase(),
                        segment: Model.modelName.toLowerCase(),
                    };
                    return await sendPaginatedList(req, res, { ...cfg, rows: items });
                }
                res.json(items);
            } catch (error) { sendError(res, error, 500); }
        },
        getById: async (req, res) => {
            try {
                const item = await findLiveById(req.params.id);
                if (!item) return res.status(404).json({ message: 'Not found' });
                if (typeof Model.withCodes === 'function') await Model.withCodes(item);
                res.json(item);
            } catch (error) { sendError(res, error, 500); }
        },
        create: async (req, res) => {
            try {
                const body = pickWritableFields(Model, req.body);
                if (Model.modelName === 'Media' && req.user?._id) body.uploadedBy = req.user._id;
                if (hasSlug) {
                    body.slug = await resolveSlug(Model, { slug: body.slug, name: body.name });
                }
                const item = new Model(body);
                const saved = await item.save();
                await logActivity('CREATE', `${Model.modelName} created: ${labelOf(saved)}`, {}, actorExtra(req, MODULE_BY_MODEL[Model.modelName] || Model.modelName, Model.modelName.toLowerCase(), saved._id));
                res.status(201).json(saved);
            } catch (error) { sendError(res, error, { status: 400, noun: 'record' }); }
        },
        update: async (req, res) => {
            try {
                const body = pickWritableFields(Model, req.body);
                // An absent slug key leaves the stored slug alone; an
                // emptied one regenerates from the current name (the
                // body's name when present, else the stored record's).
                if (hasSlug && 'slug' in body) {
                    let nameForSlug = body.name;
                    if (!slugify(body.slug) && !nameForSlug) {
                        const existing = await findLiveById(req.params.id);
                        nameForSlug = existing?.name;
                    }
                    body.slug = await resolveSlug(Model, {
                        slug: body.slug,
                        name: nameForSlug,
                        excludeId: req.params.id,
                    });
                    // Slug history: the old slug keeps resolving.
                    if (Model.schema?.path('previousSlugs')) {
                        const existing = await findLiveById(req.params.id);
                        if (existing?.slug && existing.slug !== body.slug) {
                            body.previousSlugs = [...new Set([...(existing.previousSlugs || []), existing.slug])].filter((s) => s !== body.slug);
                        }
                    }
                }
                const updated = soft
                    ? await Model.findOneAndUpdate(
                          { _id: req.params.id, ...NOT_DELETED },
                          body,
                          { new: true, runValidators: true }
                      )
                    : await Model.findByIdAndUpdate(req.params.id, body, { new: true, runValidators: true });
                if (!updated) return res.status(404).json({ message: 'Not found' });
                await logActivity('UPDATE', `${Model.modelName} updated: ${labelOf(updated)}`, {}, actorExtra(req, MODULE_BY_MODEL[Model.modelName] || Model.modelName, Model.modelName.toLowerCase(), updated._id));
                res.json(updated);
            } catch (error) { sendError(res, error, { status: 400, noun: 'record' }); }
        },
        remove: async (req, res) => {
            try {
                if (!soft) {
                    const deleted = await Model.findByIdAndDelete(req.params.id);
                    if (!deleted) return res.status(404).json({ message: 'Not found' });
                    await logActivity('DELETE', `${Model.modelName} deleted: ${labelOf(deleted)}`, {}, actorExtra(req, MODULE_BY_MODEL[Model.modelName] || Model.modelName, Model.modelName.toLowerCase(), deleted._id));
                    return res.json({ message: 'Deleted successfully' });
                }
                const doc = await findLiveById(req.params.id);
                if (!doc) return res.status(404).json({ message: 'Not found' });
                const impactModule = DELETE_IMPACT_MODULES[Model.modelName];
                if (impactModule) {
                    const snapshot = await detachForDelete(impactModule, doc);
                    if (snapshot) doc.set('deletedLinks', snapshot);
                }
                applySoftDelete(Model, doc, req.user?._id);
                await doc.save();
                await logActivity('DELETE', `${Model.modelName} deleted: ${labelOf(doc)}`, {}, actorExtra(req, MODULE_BY_MODEL[Model.modelName] || Model.modelName, Model.modelName.toLowerCase(), doc._id));
                res.json({ message: 'Deleted successfully' });
            } catch (error) { sendError(res, error, 500); }
        }
    };
};

module.exports = genericController;
