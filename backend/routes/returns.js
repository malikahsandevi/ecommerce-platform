const express = require('express');
const router = express.Router();
const { getReturns, getReturnById, transitionReturn } = require('../controllers/returnController');
const { protect } = require('../middleware/auth');
const { returnsAnalytics } = require('../controllers/analyticsController');
const { requireStaff } = require('../middleware/admin');
const { requirePermission } = require('../middleware/permissions');

// Returns / RMA (Phase 11) — staff-only, Returns module matrix:
// view reads, edit runs every lifecycle transition.
router.use(protect, requireStaff);

router.get('/analytics', requirePermission('Returns', 'view'), returnsAnalytics);
router.get('/', requirePermission('Returns', 'view'), getReturns);
router.get('/:id', requirePermission('Returns', 'view'), getReturnById);
router.put('/:id/transition', requirePermission('Returns', 'edit'), transitionReturn);

module.exports = router;
