// In-house per-IP rate limiter for public commerce/payment endpoints.
// Counting pattern mirrors utils/authThrottle (window + count per key),
// in-memory so no DB write per request. Caps: orders 30/IP/hour,
// payments 60/IP/hour (chosen: generous for real shoppers incl. NAT,
// hard wall for scripted abuse).
const WINDOW_MS = 60 * 60 * 1000;
const buckets = new Map();
const makeLimiter = (name, max, windowMs = WINDOW_MS) => (req, res, next) => {
    const ip = req.ip || req.connection?.remoteAddress || 'unknown';
    const key = `${name}:${ip}`;
    const now = Date.now();
    let b = buckets.get(key);
    if (!b || now - b.start > windowMs) { b = { start: now, count: 0 }; buckets.set(key, b); }
    b.count += 1;
    if (b.count > max) return res.status(429).json({ message: 'Too many requests. Please try again later.' });
    return next();
};
// Guest order tracking (POST /api/storefront/track-guest): 10 requests
// per minute per IP — the lookup answers with order existence + status,
// so it gets the tightest cap on the public surface.
const guestTrackLimiter = makeLimiter('guest-track', 10, 60 * 1000);
module.exports = { orderLimiter: makeLimiter('orders', 30), paymentLimiter: makeLimiter('payments', 60), guestTrackLimiter, makeLimiter };
