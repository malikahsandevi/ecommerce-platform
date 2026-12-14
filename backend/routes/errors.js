const express = require('express');
const { ErrorLog } = require('../models');
const { protect } = require('../middleware/auth');
const { requireSuperAdmin } = require('../middleware/admin');
const { captureError } = require('../utils/errorCapture');
const { sendError } = require('../utils/apiError');
const { wantsPagination, parsePageParams, pageMeta } = require('../utils/listQuery');

const router = express.Router();

// Browser error reports (admin + storefront window.onerror). No auth
// — a crashing page may not have a session — so the intake is strict:
// tiny payloads, known sources only, per-IP rate cap, and only the
// message/stack/route are stored (never bodies or headers).
const reportHits = new Map();
const REPORT_LIMIT = 30; // per IP per minute
const reportRateLimited = (ip) => {
    const now = Date.now();
    const hits = (reportHits.get(ip) || []).filter((at) => now - at < 60000);
    hits.push(now);
    reportHits.set(ip, hits);
    if (reportHits.size > 1000) reportHits.clear();
    return hits.length > REPORT_LIMIT;
};

router.post('/report', async (req, res) => {
    try {
        if (reportRateLimited(req.ip || 'unknown')) {
            return res.status(429).json({ message: 'Too many reports.' });
        }
        const { source, message, stack, route } = req.body || {};
        if (!['admin', 'storefront'].includes(source) || !message) {
            return res.status(400).json({ message: 'Invalid error report.' });
        }
        const error = new Error(String(message).slice(0, 1000));
        error.stack = String(stack || '').slice(0, 8000);
        captureError(error, {
            source,
            route: route ? String(route).slice(0, 500) : undefined,
        });
        return res.status(202).json({ ok: true });
    } catch (error) {
        return sendError(res, error, 500);
    }
});

// Everything below is Super Admin only — stacks are internal detail.
router.use(protect, requireSuperAdmin);

router.get('/', async (req, res) => {
    try {
        const filter = {};
        if (req.query.resolved === 'true') filter.resolved = true;
        if (req.query.resolved === 'false') filter.resolved = false;
        if (['backend', 'admin', 'storefront'].includes(req.query.source)) {
            filter.source = req.query.source;
        }
        if (wantsPagination(req)) {
            const { page, pageSize } = parsePageParams(req);
            const [errors, total, unresolved] = await Promise.all([
                ErrorLog.find(filter).sort({ lastSeen: -1 }).skip((page - 1) * pageSize).limit(pageSize).lean(),
                ErrorLog.countDocuments(filter),
                ErrorLog.countDocuments({ resolved: false }),
            ]);
            return res.json({ errors, unresolved, ...pageMeta(total, page, pageSize) });
        }
        const [errors, unresolved] = await Promise.all([
            ErrorLog.find(filter).sort({ lastSeen: -1 }).limit(200).lean(),
            ErrorLog.countDocuments({ resolved: false }),
        ]);
        res.json({ errors, unresolved });
    } catch (error) {
        sendError(res, error, 500);
    }
});

router.put('/:id/resolve', async (req, res) => {
    try {
        const updated = await ErrorLog.findByIdAndUpdate(
            req.params.id,
            { resolved: req.body?.resolved !== false },
            { new: true },
        );
        if (!updated) return res.status(404).json({ message: 'Not found' });
        return res.json(updated);
    } catch (error) {
        return sendError(res, error, 500);
    }
});

router.delete('/resolved', async (req, res) => {
    try {
        const result = await ErrorLog.deleteMany({ resolved: true });
        res.json({ deleted: result.deletedCount || 0 });
    } catch (error) {
        sendError(res, error, 500);
    }
});

module.exports = router;
