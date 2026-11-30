const express = require('express');
const router = express.Router();
const { cronOrderExpiry } = require('../controllers/orderExpiryController');

// ── Scheduled unpaid-order auto-expiry (Vercel Cron, Phase 13) ─────
// Deliberately OUTSIDE the staff-authenticated routers, exactly like
// the backup cron: the caller is the scheduler, authentication is
// the shared cron secret bearer header alone, and the endpoint fails
// closed without it. Vercel Cron issues GET; POST is accepted for
// manual scheduler tests with the same secret.
router.get('/order-expiry', cronOrderExpiry);
router.post('/order-expiry', cronOrderExpiry);

module.exports = router;
