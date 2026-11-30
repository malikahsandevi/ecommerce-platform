const express = require('express');
const router = express.Router();
const { cronBackup } = require('../controllers/autoBackupController');

// ── Scheduled automatic backup (Vercel Cron) ────────────────────────
// Deliberately OUTSIDE the staff-authenticated settings router: the
// caller is the scheduler, not a signed-in admin. Authentication is
// the cron secret bearer header alone (see autoBackupController) and
// the endpoint fails closed without it. Vercel Cron issues GET;
// POST is accepted for manual scheduler tests with the same secret.
router.get('/cron', cronBackup);
router.post('/cron', cronBackup);

module.exports = router;
