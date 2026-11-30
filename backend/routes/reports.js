const express = require('express');
const router = express.Router();
const { getReports, exportReport } = require('../controllers/reportsController');
const { protect } = require('../middleware/auth');
const { requireStaff } = require('../middleware/admin');
const { requirePermission } = require('../middleware/permissions');
const { EXPORT_ROLES, roleHasPermission } = require('../utils/permissions');
const { sendError } = require('../utils/apiError');

// DEFAULT-DENY, like every other router: staff authentication is the
// group default, and the Reports view permission is the second layer.
router.use(protect, requireStaff);

// Report exports follow the SAME gate as the module Data Export
// (routes/export.js): only Super Admin and Admin may export at all,
// and only while their role's matrix ticks Export — here, for the
// Reports module.
const requireReportExport = async (req, res, next) => {
    if (!EXPORT_ROLES.includes(req.user.role)) {
        return res.status(403).json({
            message: 'Only Super Admin and Admin can export data.',
        });
    }
    try {
        const allowed = await roleHasPermission(req.user.role, 'Reports', 'export');
        if (!allowed) {
            return res.status(403).json({
                message: "You don't have permission to export Reports data.",
            });
        }
        return next();
    } catch (error) {
        return sendError(res, error, 500);
    }
};

router.get('/export', requireReportExport, exportReport);
router.get('/', requirePermission('Reports', 'view'), getReports);

module.exports = router;
