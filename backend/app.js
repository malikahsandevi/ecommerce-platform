require('dotenv').config();
const express = require('express');
const cors = require('cors');
const connectDB = require('./config/db');

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

// Last-resort capture: an unhandled rejection/exception is recorded
// for the System Errors page instead of vanishing into a log nobody
// reads. Registered once per process.
if (!global.__errorCaptureHooked) {
    global.__errorCaptureHooked = true;
    const { captureError } = require('./utils/errorCapture');
    process.on('unhandledRejection', (reason) => {
        console.error(reason);
        captureError(reason instanceof Error ? reason : new Error(String(reason)), {
            source: 'backend',
            route: 'unhandledRejection',
        });
    });
    process.on('uncaughtException', (error) => {
        console.error(error);
        captureError(error, { source: 'backend', route: 'uncaughtException' });
    });
}

// Middleware
// Content-Disposition is exposed so the admin panel can read the
// export filename the server sets on .xlsx downloads.
const ALLOWED_ORIGINS = ['https://ecommerce-admin-teal.vercel.app', 'https://storefront-gilt-xi.vercel.app'];
const isAllowedOrigin = (origin) => !origin || ALLOWED_ORIGINS.includes(origin) || /^https?:\/\/localhost(:\d+)?$/.test(origin) || /^https?:\/\/127\.0\.0\.1(:\d+)?$/.test(origin);
app.use(cors({ exposedHeaders: ['Content-Disposition'], credentials: true, origin: (origin, cb) => cb(null, isAllowedOrigin(origin)) }));
app.use((req, res, next) => {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    next();
});
// Stripe webhook: signature verification runs over the RAW request
// body (any JSON round-trip would change the bytes and break it), so
// this one path is parsed raw BEFORE the JSON parser below and the
// payments route receives a Buffer.
app.use('/api/payments/webhook', express.raw({ type: '*/*', limit: '5mb' }));
// 15mb: media uploads travel as base64 data URLs in JSON bodies. The
// default 100kb limit silently rejected any real photo before the media
// route's own parser ever saw the request.
app.use(express.json({ limit: '15mb' }));

// logger
app.use((req, res, next) => {
    console.log(`[${new Date().toISOString()}] --- ${req.method} --- ${req.originalUrl}`);
    next();
});

// Media asset protection (see utils/cloudinaryUrl.js): stored Cloudinary
// URLs are UNSIGNED authenticated-type URLs that answer 401 anywhere
// outside this API. Responses get freshly signed delivery URLs; request
// bodies are canonicalised back to the stored form so a signed URL the
// client echoes back is never persisted.
const { responseSigner, requestCanonicaliser } = require('./utils/cloudinaryUrl');
const { refreshCredentials } = require('./utils/credentials');
const { ensureReviewIndex } = require('./utils/reviewIndex');
const { backfillOrderCurrency } = require('./utils/orderCurrencyBackfill');
app.use('/api', requestCanonicaliser);
app.use('/api', responseSigner);
// Public catalog cache (30s, cleared by any write). Mounted after
// the response signer so cached bodies still get signed URLs.
app.use(require('./utils/publicCache').publicCache);

// Health route — database ke baghair bhi jawab deta hai.
app.get('/', (req, res) => {
    res.send('Server live hai!');
});

// Uptime/health probe (Phase C, PC5-01): answers even when the
// database is down (it reports the connection state instead of
// failing), and is mounted BEFORE the /api database-wait middleware
// below so a dead database can never turn the probe itself into a
// 500. 200 while the API process is up and MongoDB is connected,
// 503 when the process is up but the database is not.
app.get('/api/health', async (req, res) => {
    // The connection is lazy (first /api request opens it), so the
    // probe opens it itself — otherwise a healthy deployment whose
    // first-ever request is the probe would report "disconnected".
    try {
        await connectDB();
    } catch { /* reported as degraded below */ }
    const readyState = require('mongoose').connection.readyState;
    const dbUp = readyState === 1;
    res.status(dbUp ? 200 : 503).json({
        status: dbUp ? 'ok' : 'degraded',
        db: dbUp ? 'connected' : 'disconnected',
        timestamp: new Date().toISOString(),
    });
});

// API documentation (Phase D): OpenAPI spec + Swagger UI. Mounted
// before the database gate below, like /api/health, so the docs stay
// reachable even when the database is down.
app.use('/api/docs', require('./routes/docs'));

// Har /api request se pehle database connection ready honay ka wait —
// serverless (Vercel) cold start par pehli request connect karti hai,
// baqi cached connection use karti hain. Local par bhi yehi chalta hai.
app.use('/api', async (req, res, next) => {
    try {
        await connectDB();
        // Service credentials live in the database as normal service
        // entries (Settings → API / Integrations); the first refresh
        // also runs the one-time migration that moves the legacy
        // Credential store's values into those entries. Refreshing
        // here keeps every downstream reader — JWT verify, Cloudinary
        // signing, URL signing — on the stored values; the refresh is
        // TTL-cached and failure-proof (env fallback), so it never
        // blocks a request.
        await refreshCredentials();
        // One-time review index migration (legacy full unique
        // (user, product) → partial unique over live reviews) — the
        // same once-per-process, failure-proof treatment as the
        // credentials refresh above.
        await ensureReviewIndex();
        // Stamp pre-snapshot orders with the current store currency
        // (only where missing; idempotent, once per process).
        await backfillOrderCurrency();
        next();
    } catch (error) {
        res.status(500).json({ message: 'Database connection failed' });
    }
});

// Routes
app.use('/api/auth', require('./routes/auth'));
app.use('/api/permissions', require('./routes/permissions'));
app.use('/api/search', require('./routes/search'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/dashboard', require('./routes/dashboard'));
app.use('/api/activity', require('./routes/activity'));
app.use('/api/reports', require('./routes/reports'));
app.use('/api/products', require('./routes/products'));
app.use('/api/orders', require('./routes/orders'));
app.use('/api/payments', require('./routes/payments'));
app.use('/api/users', require('./routes/users'));
app.use('/api/customers', require('./routes/customers'));
app.use('/api/categories', require('./routes/categories'));
app.use('/api/brands', require('./routes/brands'));
app.use('/api/coupons', require('./routes/coupons'));
app.use('/api/reviews', require('./routes/reviews'));
app.use('/api/returns', require('./routes/returns'));
app.use('/api/settings', require('./routes/settings'));
app.use('/api/backup', require('./routes/backupCron'));
app.use('/api/cron', require('./routes/orderExpiryCron'));
app.use('/api/trash', require('./routes/trash'));
app.use('/api/storefront', require('./routes/storefront'));
app.use('/api/media', require('./routes/media'));
app.use('/api/export', require('./routes/export'));
app.use('/api/errors', require('./routes/errors'));

// Anything under /api that matched no route is a JSON 404, not HTML.
app.use('/api', (req, res) => {
    res.status(404).json({ message: `Route not found: ${req.method} ${req.originalUrl}` });
});

// Any other unmatched route (outside /api) answers in the same JSON
// shape — this server speaks JSON only; Express's default HTML error
// page must never leak out (Phase C, PC3-04).
app.use((req, res) => {
    res.status(404).json({ message: `Route not found: ${req.method} ${req.originalUrl}` });
});

// Unexpected errors still answer in the API's { message } shape.
app.use(require('./middleware/errorHandler').errorHandler);

module.exports = app;
