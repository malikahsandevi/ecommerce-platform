const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/auth');
const { requireStaff } = require('../middleware/admin');
const { requirePermission } = require('../middleware/permissions');
const { customersAnalytics } = require('../controllers/analyticsController');
router.use(protect, requireStaff);
router.get('/analytics', requirePermission('Customers', 'view'), customersAnalytics);
module.exports = router;
