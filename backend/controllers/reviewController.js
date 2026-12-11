const Review = require('../models/Review');
const Product = require('../models/Product');
const User = require('../models/User');
const { logActivity, actorExtra } = require('../utils/activity');
const { NOT_DELETED } = require('../utils/softDelete');
const { sendError } = require('../utils/apiError');
const { wantsPagination, sendPaginatedList } = require('../utils/listQuery');
const { withTransaction } = require('../utils/transactions');
const { runExclusive } = require('../utils/keyedMutex');

// Keeps Product.averageRating / reviewCount honest. Until now nothing ever
// maintained those fields, so every product showed 0 stars / 0 reviews in
// the panel forever, no matter how many reviews existed. Only APPROVED
// reviews count — pending/rejected ones are not public ratings.
const recomputeProductRating = async (productId, session) => {
    const aggregate = Review.aggregate([
        { $match: { product: productId, status: 'approved', ...NOT_DELETED } },
        { $group: { _id: null, avg: { $avg: '$rating' }, count: { $sum: 1 } } },
    ]);
    if (session) aggregate.session(session);
    const [row] = await aggregate;
    await Product.findByIdAndUpdate(
        productId,
        {
            averageRating: row ? Math.round(row.avg * 10) / 10 : 0,
            reviewCount: row ? row.count : 0,
        },
        session ? { session } : undefined,
    );
};

/**
 * Recomputes a product's rating aggregates from its approved
 * reviews. Race discipline: the aggregate-then-write pair must
 * never interleave with another sync for the same product, or a
 * stale aggregate can overwrite a fresher one (approve + delete
 * racing). Callers that mutate a review pass their transaction
 * session — mutation and recompute then commit or abort together,
 * and a concurrent transaction touching the same product retries
 * against fresh data. Session-less callers serialize per product
 * in-process, so the last sync to run always aggregates the final
 * review state.
 */
const syncProductRating = async (productId, session) => {
    if (!productId) return;
    if (session) return recomputeProductRating(productId, session);
    return runExclusive(`rating:${String(productId)}`, () =>
        recomputeProductRating(productId, null));
};

// The soft-delete stamps are server-owned (see genericController):
// a create/update body must never carry them — a review born trashed
// would vanish from every list while still blocking nothing and
// counting nowhere, and an update carrying them could trash or
// un-trash a review while skipping the rating sync entirely.
const stripServerOwnedFields = (body) => {
    const clean = { ...(body || {}) };
    delete clean.deletedAt;
    delete clean.deletedBy;
    delete clean.deletedUniques;
    delete clean.deletedLinks;
    return clean;
};

const populateReview = (query) => query
    // The product's image rides along: the Reviews list's Product cell
    // renders the product's photo, and a name-only populate left every
    // row on the initial-letter tile (the avatar-round bug class).
    .populate('product', 'name image images')
    .populate('user', 'firstName lastName username email avatar')
    .populate('reply.repliedBy', 'firstName lastName username');

// @desc    List reviews (with product + author populated for the panel)
// @route   GET /api/reviews
// @access  Admin (staff + Reviews permission — closed in the Claude 8.3 round)
const getReviews = async (req, res) => {
    try {
        const reviews = await populateReview(Review.find({ ...NOT_DELETED }));
        await Review.withCodes(reviews);
        // Server-side pagination (Phase 15): only when the caller
        // asks for a page — see utils/listQuery.js.
        if (wantsPagination(req)) {
            return await sendPaginatedList(req, res, {
                moduleKey: 'reviews',
                segment: 'reviews',
                rows: reviews,
            });
        }
        res.json(reviews);
    } catch (error) {
        sendError(res, error, 500);
    }
};

// @desc    Get one review
// @route   GET /api/reviews/:id
// @access  Admin (staff + Reviews permission — closed in the Claude 8.3 round)
const getReviewById = async (req, res) => {
    try {
        const review = await populateReview(Review.findOne({ _id: req.params.id, ...NOT_DELETED }));
        if (!review) return res.status(404).json({ message: 'Review not found' });
        await Review.withCodes(review);
        res.json(review);
    } catch (error) {
        sendError(res, error, 500);
    }
};

// @desc    Create a review
// @route   POST /api/reviews
// @access  Admin
const createReview = async (req, res) => {
    try {
        const [product, user] = await Promise.all([
            req.body.product ? Product.findOne({ _id: req.body.product, ...NOT_DELETED }).select('name') : null,
            req.body.user ? User.findOne({ _id: req.body.user, ...NOT_DELETED }).select('firstName lastName') : null,
        ]);
        if (!product) return res.status(400).json({ message: 'The selected product no longer exists.' });
        if (!user) return res.status(400).json({ message: 'The selected reviewer no longer exists.' });

        const saved = await withTransaction(async (session) => {
            const doc = new Review(stripServerOwnedFields(req.body));
            await doc.save(session ? { session } : undefined);
            await syncProductRating(doc.product, session);
            return doc;
        });
        await logActivity(
            'REVIEW',
            `New ${saved.rating}-star review on ${product.name}`,
            { productId: saved.product, customerId: saved.user }
        );

        res.status(201).json(await populateReview(Review.findById(saved._id)));
    } catch (error) {
        if (error.code === 11000) {
            return res.status(400).json({
                message: 'This customer has already reviewed this product — edit the existing review instead.',
            });
        }
        sendError(res, error, 400);
    }
};

// @desc    Update a review (rating / status / content / reply)
// @route   PUT /api/reviews/:id
// @access  Admin
const updateReview = async (req, res) => {
    try {
        const existing = await Review.findOne({ _id: req.params.id, ...NOT_DELETED });
        if (!existing) return res.status(404).json({ message: 'Review not found' });

        const previousProductId = existing.product;
        // Product and author are read-only on edit (the panel renders
        // them read-only; the API now holds the same line): a body
        // carrying them must not move a review to another product or
        // re-attribute it to another customer — that would corrupt
        // both products' ratings. They are stripped, never applied.
        const updateBody = stripServerOwnedFields(req.body);
        delete updateBody.product;
        delete updateBody.user;
        delete updateBody.customer;
        const updated = await withTransaction(async (session) => {
            const doc = await Review.findOneAndUpdate(
                { _id: req.params.id, ...NOT_DELETED },
                updateBody,
                { new: true, runValidators: true, ...(session ? { session } : {}) },
            );
            if (!doc) return null;
            await syncProductRating(doc.product, session);
            if (String(previousProductId) !== String(doc.product)) {
                await syncProductRating(previousProductId, session);
            }
            return doc;
        });
        if (!updated) return res.status(404).json({ message: 'Review not found' });

        res.json(await populateReview(Review.findById(updated._id)));
    } catch (error) {
        if (error.code === 11000) {
            return res.status(400).json({
                message: 'This customer has already reviewed this product — edit the existing review instead.',
            });
        }
        sendError(res, error, 400);
    }
};

// @desc    Delete a review (soft — Settings → Deleted Items)
// @route   DELETE /api/reviews/:id
// @access  Admin
const deleteReview = async (req, res) => {
    try {
        const review = await Review.findOne({ _id: req.params.id, ...NOT_DELETED });
        if (!review) return res.status(404).json({ message: 'Review not found' });

        const deleted = await withTransaction(async (session) => {
            const claimed = await Review.findOneAndUpdate(
                { _id: req.params.id, ...NOT_DELETED },
                { $set: { deletedAt: new Date(), deletedBy: req.user?._id || null } },
                { new: true, ...(session ? { session } : {}) },
            );
            if (!claimed) return null;
            await syncProductRating(claimed.product, session);
            return claimed;
        });
        if (!deleted) return res.status(404).json({ message: 'Review not found' });

        res.json({ message: 'Deleted successfully' });
    } catch (error) {
        sendError(res, error, 500);
    }
};

// ── Store reply (Phase 8) ─────────────────────────────────────────
// One reply per review. PUT creates it or replaces its text (an edit
// keeps the original repliedAt and moves reply.updatedAt); DELETE
// clears it. Replying is allowed whatever the review's moderation
// status — the storefront only ever serves APPROVED reviews, so a
// reply on a pending review stays invisible until the review itself
// is approved, then appears with it. Permission: Reviews edit,
// enforced on the route.

const REPLY_MAX_LENGTH = 1000;

// @desc    Create or edit the store reply on a review
// @route   PUT /api/reviews/:id/reply
// @access  Admin (Reviews edit)
const upsertReviewReply = async (req, res) => {
    try {
        const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
        if (!text) {
            return res.status(400).json({ message: 'Please write a reply before saving.' });
        }
        if (text.length > REPLY_MAX_LENGTH) {
            return res.status(400).json({ message: `Please keep the reply under ${REPLY_MAX_LENGTH} characters.` });
        }

        const review = await Review.findOne({ _id: req.params.id, ...NOT_DELETED });
        if (!review) return res.status(404).json({ message: 'Review not found' });

        const isEdit = Boolean(review.reply?.text || review.reply?.content);
        const now = new Date();
        const authorName = [req.user?.firstName, req.user?.lastName].filter(Boolean).join(' ').trim()
            || req.user?.username || '';

        review.reply = {
            text,
            repliedBy: req.user?._id,
            repliedByName: authorName,
            repliedAt: isEdit && review.reply?.repliedAt ? review.reply.repliedAt : now,
            updatedAt: now,
        };
        // A legacy pre-Phase-8 `content` value must not linger beside
        // the new text (the serializers prefer `text`, but the stored
        // record should carry exactly one reply body).
        if (review.reply && 'content' in review.reply) review.reply.content = undefined;
        await review.save();

        await logActivity(
            isEdit ? 'UPDATE' : 'CREATE',
            isEdit ? 'Store reply edited on a review' : 'Store reply added to a review',
            { productId: review.product, customerId: review.user },
            actorExtra(req, 'Reviews', 'review', review._id),
        );

        res.json(await populateReview(Review.findById(review._id)));
    } catch (error) {
        sendError(res, error, 400);
    }
};

// @desc    Delete the store reply on a review
// @route   DELETE /api/reviews/:id/reply
// @access  Admin (Reviews edit)
const deleteReviewReply = async (req, res) => {
    try {
        const review = await Review.findOne({ _id: req.params.id, ...NOT_DELETED });
        if (!review) return res.status(404).json({ message: 'Review not found' });

        review.reply = undefined;
        await review.save();

        await logActivity(
            'DELETE',
            'Store reply removed from a review',
            { productId: review.product, customerId: review.user },
            actorExtra(req, 'Reviews', 'review', review._id),
        );

        res.json(await populateReview(Review.findById(review._id)));
    } catch (error) {
        sendError(res, error, 500);
    }
};

module.exports = {
    getReviews,
    getReviewById,
    createReview,
    updateReview,
    deleteReview,
    upsertReviewReply,
    deleteReviewReply,
    syncProductRating,
};
