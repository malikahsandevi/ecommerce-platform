const express = require('express');
const router = express.Router();
const { listActivity } = require('../controllers/activityController');
const { protect } = require('../middleware/auth');
const { requireStaff } = require('../middleware/admin');
const { requirePermission } = require('../middleware/permissions');

// DEFAULT-DENY, like every other router: staff authentication is the
// group default, and the Activity view permission is the second layer.
router.use(protect, requireStaff);

router.get('/', protect, requireStaff, requirePermission('Activity', 'view'), listActivity);

module.exports = router;
