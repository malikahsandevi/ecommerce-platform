// Small in-memory response cache for the public storefront reads
// (config, categories, catalog lists). Catalog pages are read far
// more than they change; a 10-second TTL per warm server instance
// takes most of that load off MongoDB. ANY write through the API
// clears the whole cache, so the panel's changes show immediately —
// staleness is bounded by writes, not just by the clock.
const TTL_MS = 10 * 1000;
const MAX_ENTRIES = 200;
const store = new Map();

const cacheGet = (key) => {
    const entry = store.get(key);
    if (!entry) return null;
    if (Date.now() - entry.at > TTL_MS) {
        store.delete(key);
        return null;
    }
    return entry.body;
};

const cacheSet = (key, body) => {
    if (store.size >= MAX_ENTRIES) store.clear();
    store.set(key, { at: Date.now(), body });
};

const cacheClear = () => store.clear();

// Express middleware: cache successful JSON GETs for the listed
// public paths; clear everything on any mutating request.
const CACHEABLE = [
    /^\/api\/storefront\/config$/,
    /^\/api\/storefront\/categories$/,
    /^\/api\/storefront\/products(\?.*)?$/,
    /^\/api\/storefront\/offers$/,
];

const publicCache = (req, res, next) => {
    if (req.method !== 'GET') {
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
            // Reservations and error reports are not catalog writes.
            // Clear AFTER the write finishes (not before): a read
            // racing the write can no longer re-cache pre-write
            // data. Cross-instance staleness is bounded by the TTL.
            if (!/\/(reservations|errors\/report)$/.test(req.path)) {
                res.on('finish', () => {
                    if (res.statusCode < 400) cacheClear();
                });
            }
        }
        return next();
    }
    if (!CACHEABLE.some((pattern) => pattern.test(req.originalUrl))) {
        return next();
    }
    const key = req.originalUrl;
    const hit = cacheGet(key);
    if (hit) {
        res.setHeader('X-Cache', 'HIT');
        return res.json(hit);
    }
    const originalJson = res.json.bind(res);
    res.json = (body) => {
        if (res.statusCode === 200) cacheSet(key, body);
        res.setHeader('X-Cache', 'MISS');
        return originalJson(body);
    };
    return next();
};

module.exports = { publicCache, cacheClear, cacheGet, cacheSet };
