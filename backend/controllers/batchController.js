// controllers/batchController.js
//
// Bulk (selection) actions for the admin list pages — Ahsan's select
// feature (2026-11-30). One POST /api/<resource>/batch endpoint per
// resource: { action, ids, ... } → { succeeded: [id], failed: [{id,
// reason}] }, so a partial failure reports HONESTLY instead of
// pretending the whole batch worked.
//
// Every per-item operation REUSES the existing single-item logic —
// the real Express handlers are invoked against a mock response for
// products/orders/users (so stock, coupon, shipping and guard side
// effects hold exactly), and the soft-delete core mirrors
// genericController.remove step for step for the generic resources.
// Nothing here invents a second write path.
//
// Permissions: the route middleware (batchPermission below) maps the
// requested action to the SAME module permission as its single-row
// equivalent (delete → 'delete', status/approve/activate → 'edit')
// and enforces it server-side; the panel additionally shows actions
// locked when the role lacks them (show-don't-remove).

const mongoose = require('mongoose');
const { translateErrorMessage } = require('../utils/apiError');
const { roleHasPermission } = require('../utils/permissions');
const { logActivity, actorExtra } = require('../utils/activity');
const { NOT_DELETED, applySoftDelete } = require('../utils/softDelete');
const { detachForDelete } = require('../utils/deleteImpact');

const Category = require('../models/Category');
const Brand = require('../models/Brand');
const Coupon = require('../models/Coupon');
const Media = require('../models/Media');
const Review = require('../models/Review');

const { deleteProduct, updateProduct } = require('./productController');
const { updateOrder } = require('./orderController');
const { deleteUser } = require('./userController');
const { syncProductRating } = require('./reviewController');
const { withTransaction } = require('../utils/transactions');

const MAX_BATCH = 200;

// Run an existing Express handler for ONE id and capture its outcome
// as { status, body } instead of writing to a real response.
const invokeHandler = (handler, req, id, body) =>
    new Promise((resolve) => {
        let settled = false;
        const done = (status, payload) => {
            if (!settled) {
                settled = true;
                resolve({ status, body: payload });
            }
        };
        const res = {
            statusCode: 200,
            status(code) {
                this.statusCode = code;
                return this;
            },
            json(payload) {
                done(this.statusCode, payload);
                return this;
            },
        };
        const itemReq = {
            params: { id },
            body: body || {},
            user: req.user,
            headers: req.headers || {},
            query: {},
        };
        Promise.resolve()
            .then(() => handler(itemReq, res))
            .then(() => done(res.statusCode, null))
            .catch((error) => done(500, { message: translateErrorMessage(error) }));
    });

// The generic soft-delete core — the same steps genericController
// .remove performs for one record (delete-impact snapshot first for
// the modules that carry one, then the tombstone swap, then save).
const softDeleteOne = (Model, impactModule) => async (id, req) => {
    const doc = await Model.findOne({ _id: id, ...NOT_DELETED });
    if (!doc) throw new Error('Record not found.');
    if (impactModule) {
        const snapshot = await detachForDelete(impactModule, doc);
        if (snapshot) doc.set('deletedLinks', snapshot);
    }
    applySoftDelete(Model, doc, req.user?._id);
    await doc.save();
    return { status: 200 };
};

// Reviews: status changes and deletes mirror reviewController —
// the product rating is re-synced after every change.
const setReviewStatus = (status) => async (id) => {
    // Status flip + rating recompute commit together; the flip is
    // claimed from the live state so a racing delete cannot be
    // overwritten back into the rating.
    const outcome = await withTransaction(async (session) => {
        const review = await Review.findOneAndUpdate(
            { _id: id, ...NOT_DELETED },
            { $set: { status } },
            { new: true, ...(session ? { session } : {}) },
        );
        if (!review) return null;
        await syncProductRating(review.product, session);
        return review;
    });
    if (!outcome) throw new Error('Record not found.');
    return { status: 200 };
};

const deleteReviewOne = async (id, req) => {
    const review = await Review.findOne({ _id: id, ...NOT_DELETED });
    if (!review) throw new Error('Record not found.');
    // Tombstone values are computed on the document (applySoftDelete
    // swaps unique fields), then claimed atomically while still live.
    applySoftDelete(Review, review, req.user?._id);
    const tombstone = review.toObject();
    const outcome = await withTransaction(async (session) => {
        const claimed = await Review.findOneAndUpdate(
            { _id: id, ...NOT_DELETED },
            {
                $set: {
                    deletedAt: tombstone.deletedAt,
                    deletedBy: tombstone.deletedBy || null,
                    ...(tombstone.deletedUniques ? { deletedUniques: tombstone.deletedUniques } : {}),
                    ...(tombstone.deletedLinks ? { deletedLinks: tombstone.deletedLinks } : {}),
                },
            },
            { new: true, ...(session ? { session } : {}) },
        );
        if (!claimed) return null;
        await syncProductRating(claimed.product, session);
        return claimed;
    });
    if (!outcome) throw new Error('Record not found.');
    return { status: 200 };
};

// Coupons: Activate/Deactivate flips the real isActive field (the
// same field the single edit form writes).
const setCouponActive = (isActive) => async (id) => {
    const coupon = await Coupon.findOneAndUpdate(
        { _id: id, ...NOT_DELETED },
        { isActive },
        { new: true },
    );
    if (!coupon) throw new Error('Record not found.');
    return { status: 200 };
};

const PRODUCT_BULK_STATUSES = ['published', 'draft'];

const RESOURCES = {
    products: {
        module: 'Products',
        actions: {
            delete: { run: (id, req) => invokeHandler(deleteProduct, req, id) },
            status: {
                run: (id, req) => {
                    const status = String(req.body?.status || '');
                    if (!PRODUCT_BULK_STATUSES.includes(status)) {
                        throw new Error('Unsupported product status.');
                    }
                    return invokeHandler(updateProduct, req, id, { status });
                },
            },
        },
    },
    orders: {
        module: 'Orders',
        actions: {
            // Status moves go through the real updateOrder so stock,
            // coupon, shipping and timestamp side effects hold per
            // order; an invalid transition fails that one item only.
            status: {
                run: (id, req) => invokeHandler(updateOrder, req, id, { status: String(req.body?.status || '') }),
            },
        },
    },
    reviews: {
        module: 'Reviews',
        actions: {
            approve: { run: setReviewStatus('approved') },
            reject: { run: setReviewStatus('rejected') },
            delete: { run: deleteReviewOne },
        },
    },
    coupons: {
        module: 'Coupons',
        actions: {
            delete: { run: softDeleteOne(Coupon, null) },
            activate: { run: setCouponActive(true) },
            deactivate: { run: setCouponActive(false) },
        },
    },
    categories: {
        module: 'Categories',
        actions: {
            delete: { run: softDeleteOne(Category, 'categories') },
        },
    },
    brands: {
        module: 'Brands',
        actions: {
            delete: { run: softDeleteOne(Brand, 'brands') },
        },
    },
    media: {
        module: 'Media',
        actions: {
            delete: { run: softDeleteOne(Media, 'media') },
        },
    },
    users: {
        // The deleteUser handler itself enforces the ownership and
        // last-Super-Admin guards per item; failures come back as
        // per-item reasons, never a silent skip. Staff targets are
        // refused here outright: staff accounts are deleted from
        // Settings, behind the Settings Lock password check — this
        // endpoint serves the Customers page and must never become a
        // way around that gate.
        module: 'Users',
        permissionPairs: [['Users'], ['Customers']],
        actions: {
            delete: {
                run: async (id, req) => {
                    const User = require('../models/User');
                    const target = await User.findOne({ _id: id, ...NOT_DELETED })
                        .select('role')
                        .lean();
                    if (!target) throw new Error('Record not found.');
                    if (target.role !== 'Customer') {
                        throw new Error('Staff accounts are deleted from Settings.');
                    }
                    return invokeHandler(deleteUser, req, id);
                },
            },
        },
    },
};

// action → the module permission of its single-row equivalent.
const ACTION_PERMISSIONS = {
    delete: 'delete',
    status: 'edit',
    approve: 'edit',
    reject: 'edit',
    activate: 'edit',
    deactivate: 'edit',
};

// Route middleware: resolves the batch action to its permission and
// enforces it for the caller's role before any item is touched.
const batchPermission = (resourceKey) => async (req, res, next) => {
    const spec = RESOURCES[resourceKey];
    const action = String(req.body?.action || '');
    const permission = ACTION_PERMISSIONS[action];
    if (!spec || !spec.actions[action] || !permission) {
        return res.status(400).json({ message: 'Unsupported bulk action.' });
    }
    const modules = spec.permissionPairs
        ? spec.permissionPairs.map(([module]) => module)
        : [spec.module];
    for (const module of modules) {
        // eslint-disable-next-line no-await-in-loop
        if (await roleHasPermission(req.user.role, module, permission)) return next();
    }
    return res.status(403).json({
        message: `You don't have permission to ${permission} ${spec.module}.`,
    });
};

const makeBatchHandler = (resourceKey) => async (req, res) => {
    const spec = RESOURCES[resourceKey];
    const action = String(req.body?.action || '');
    const actionSpec = spec.actions[action];
    if (!actionSpec) {
        return res.status(400).json({ message: 'Unsupported bulk action.' });
    }
    const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const ids = [...new Set(rawIds.map((id) => String(id)))].filter((id) =>
        mongoose.isValidObjectId(id),
    );
    if (!ids.length) {
        return res.status(400).json({ message: 'Select at least one record.' });
    }
    if (ids.length > MAX_BATCH) {
        return res.status(400).json({ message: `Select at most ${MAX_BATCH} records at a time.` });
    }

    const succeeded = [];
    const failed = [];
    for (const id of ids) {
        try {
            // eslint-disable-next-line no-await-in-loop
            const result = await actionSpec.run(id, req);
            if (result && result.status >= 400) {
                failed.push({ id, reason: result.body?.message || 'Action failed.' });
            } else {
                succeeded.push(id);
            }
        } catch (error) {
            failed.push({ id, reason: translateErrorMessage(error) });
        }
    }

    if (succeeded.length) {
        await logActivity(
            'BULK_ACTION',
            `Bulk ${action} on ${spec.module}: ${succeeded.length} of ${ids.length} succeeded`,
            {},
            actorExtra(req, spec.module ? spec.module.charAt(0).toUpperCase() + spec.module.slice(1) : undefined, spec.module, ids[0]),
        );
    }
    return res.json({ succeeded, failed });
};

module.exports = { batchPermission, makeBatchHandler };
