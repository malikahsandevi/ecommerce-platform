const express = require('express');
const router = express.Router();
const { batchPermission, makeBatchHandler } = require('../controllers/batchController');
const {
    getReviews,
    getReviewById,
    createReview,
    updateReview,
    deleteReview,
    upsertReviewReply,
    deleteReviewReply,
} = require('../controllers/reviewController');
const { protect } = require('../middleware/auth');
const { reviewsAnalytics } = require('../controllers/analyticsController');
const { requireStaff } = require('../middleware/admin');
const { requirePermission } = require('../middleware/permissions');

// DEFAULT-DENY (Claude Section 9 follow-up): the group guard makes
// authentication this router's default — a route added here tomorrow
// is born signed-in-staff-only; per-route checks stay as layer two.
router.use(protect, requireStaff);

// Bulk (selection) actions — see controllers/batchController.js.
router.get('/analytics', requirePermission('Reviews', 'view'), reviewsAnalytics);
router.post('/batch', protect, batchPermission('reviews'), makeBatchHandler('reviews'));


// Reviews use a dedicated controller (not the generic one) because writes
// must keep the product's averageRating / reviewCount in sync and record
// dashboard activity.
router.route('/')
    .get(protect, requirePermission('Reviews', 'view'), getReviews)
    .post(protect, requirePermission('Reviews', 'create'), createReview);

router.route('/:id')
    .get(protect, requirePermission('Reviews', 'view'), getReviewById)
    .put(protect, requirePermission('Reviews', 'edit'), updateReview)
    .delete(protect, requirePermission('Reviews', 'delete'), deleteReview);

// Store reply (Phase 8): replying is review editing, so both verbs
// sit behind the Reviews EDIT permission — same as PUT /:id above.
router.route('/:id/reply')
    .put(protect, requirePermission('Reviews', 'edit'), upsertReviewReply)
    .delete(protect, requirePermission('Reviews', 'edit'), deleteReviewReply);

module.exports = router;
