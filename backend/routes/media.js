const express = require('express');
const crypto = require('crypto');
const MediaUploadClaim = require('../models/MediaUploadClaim');
const router = express.Router();
const { batchPermission, makeBatchHandler } = require('../controllers/batchController');
const { Media, User, Product, Brand, Category, Setting, Order } = require('../models');
const genericController = require('../controllers/genericController')(Media);
const cloudinary = require('../config/cloudinary');
const { protect } = require('../middleware/auth');
const { mediaAnalytics } = require('../controllers/analyticsController');
const { requireStaff } = require('../middleware/admin');
const {
    getCloudinaryCredentials,
    isCloudinaryActive,
    currentCredentials,
    getStorageEntries,
    getDefaultStorageEntry,
    getStorageEntryBySlug,
    getStorageEntryByCloudName,
    resolveUploadTarget,
    resolveUploadTargetDetailed,
    setUploadTarget,
} = require('../utils/credentials');
const cloudinaryClient = require('../utils/cloudinaryClient');
const { requirePermission } = require('../middleware/permissions');
const { makeDeleteImpactHandler } = require('../controllers/deleteImpactController');
const { detachForDelete } = require('../utils/deleteImpact');
const {
    parseCloudinaryUrl,
    canonicalUrl,
    signedUrl,
    ensureAuthenticatedAsset,
    ensurePublicAsset,
    destroyAsset,
} = require('../utils/cloudinaryUrl');
const {
    deriveVisibility,
    entityTypeForPurpose,
    deliveryTypeForVisibility,
} = require('../utils/mediaVisibility');
const { NOT_DELETED, applySoftDelete } = require('../utils/softDelete');
const { wantsPagination, sendPaginatedList } = require('../utils/listQuery');
const { sendError, translateErrorMessage } = require('../utils/apiError');

// DEFAULT-DENY (Claude Section 9 follow-up): the group guard makes
// authentication this router's default — a route added here tomorrow
// is born signed-in-staff-only; per-route checks stay as layer two.
router.use(protect, requireStaff);

// Bulk (selection) actions — see controllers/batchController.js.
router.get('/analytics', requirePermission('Media', 'view'), mediaAnalytics);
router.post('/batch', protect, batchPermission('media'), makeBatchHandler('media'));


const UPLOAD_FOLDER = 'ecommerce-media';

// Storage organization: uploads are saved into a per-purpose folder
// under the one root, so the Cloudinary library stays sorted by what
// an image is FOR. Callers pass a purpose KEY (never a raw folder
// string); unknown or missing purposes land in the general library.
const PURPOSE_FOLDERS = {
    products: `${UPLOAD_FOLDER}/products`,
    categories: `${UPLOAD_FOLDER}/categories`,
    brands: `${UPLOAD_FOLDER}/brands`,
    profiles: `${UPLOAD_FOLDER}/profiles`,
    settings: `${UPLOAD_FOLDER}/settings`,
    library: `${UPLOAD_FOLDER}/library`,
};
const folderForPurpose = (purpose) =>
    PURPOSE_FOLDERS[purpose] || PURPOSE_FOLDERS.library;

// Activation gate for the built-in Cloudinary service (Settings →
// API / Integrations): when the admin has toggled Cloudinary OFF, the
// media path refuses every operation that would call Cloudinary —
// uploads, upload signatures, registrations and asset mutations. The
// stored library records themselves are untouched and come back the
// moment the service is switched on again.
const CLOUDINARY_OFF_MESSAGE = 'Cloudinary is switched off.';
const refuseIfCloudinaryOff = async (res) => {
    if (await isCloudinaryActive()) return false;
    res.status(403).json({ message: CLOUDINARY_OFF_MESSAGE });
    return true;
};

// --- Per-entry storage -----------------------------------------------------
// Media no longer assumes ONE Cloudinary account: every record is
// stamped with the storage ENTRY (Settings integrations serviceSlug)
// it lives on, uploads go to the admin-chosen target entry, and asset
// operations run against the entry that owns the asset. The original
// (first) Cloudinary entry keeps the SDK-singleton code paths; other
// entries go through the per-entry REST client (utils/cloudinaryClient).

const credsOf = (entry) =>
    entry
        ? { cloudName: entry.cloudName, apiKey: entry.apiKey, apiSecret: entry.apiSecret }
        : null;

const isDefaultEntry = async (entry) => {
    if (!entry) return false;
    const fallback = await getDefaultStorageEntry();
    return Boolean(fallback) && entry.slug === fallback.slug;
};

/** The entry a media record lives on (its stamp, else its URL's cloud,
 *  else the original entry — pre-stamp records belong to the original). */
const entryForMedia = async (media) => {
    const bySlug = await getStorageEntryBySlug(media?.storageEntry);
    if (bySlug) return bySlug;
    const parts = parseCloudinaryUrl(media?.url || '');
    const byCloud = parts ? await getStorageEntryByCloudName(parts.cloudName) : null;
    if (byCloud) return byCloud;
    return getDefaultStorageEntry();
};

/** Read one asset's facts from the account of the given entry. */
const fetchResource = async (entry, publicId, resourceType, type) => {
    if (await isDefaultEntry(entry)) {
        return cloudinary.api.resource(publicId, { resource_type: resourceType, type });
    }
    return cloudinaryClient.resource(credsOf(entry), publicId, { resourceType, type });
};

// ── Upload ownership claims ─────────────────────────────────────
// The signature endpoint mints the public_id and records who it was
// minted for (models/MediaUploadClaim). Registering or replacing
// with an asset requires a live, unclaimed claim owned by the
// caller — claimed atomically here, single-use. An asset someone
// else uploaded (or one predating the library) has no claim for the
// caller and is refused BEFORE anything reads, converts or destroys
// it on Cloudinary.
const CLAIM_TTL_MS = 4 * 60 * 60 * 1000;
const claimUploadOwnership = async ({ publicId, storageEntry, userId }) => {
    if (!publicId || !userId) return false;
    const claimed = await MediaUploadClaim.findOneAndUpdate(
        {
            publicId,
            storageEntry: storageEntry || '',
            uploadedBy: userId,
            claimedAt: null,
            expiresAt: { $gt: new Date() },
        },
        { $set: { claimedAt: new Date() } },
        { new: true },
    );
    return Boolean(claimed);
};
const CLAIM_REFUSAL = {
    message: 'This file was not uploaded by you in this session, so it cannot be registered. Upload the file again.',
};

/**
 * Gate for upload flows: resolves the upload destination through the
 * Auto rotation / pin policy (utils/credentials) and refuses when the
 * policy stops the upload (destination at the 98% stop line, or the
 * file fits nowhere), when there is nothing configured to receive
 * uploads, or when the resolved entry is switched off. `fileSize`
 * (bytes, when the caller knows it) feeds the policy's fit check.
 * Returns { entry, warning } — warning is the ≥90% notice the client
 * shows at upload time — or null after responding.
 */
const requireUploadTarget = async (res, fileSize = null) => {
    const detail = await resolveUploadTargetDetailed({ fileSize });
    if (detail.blocked) {
        res.status(400).json({ message: detail.blockMessage });
        return null;
    }
    const target = detail.entry;
    if (!target || !target.configured) {
        res.status(400).json({
            message: 'No storage is configured for uploads.',
        });
        return null;
    }
    if (!target.isConnected) {
        res.status(403).json({
            message: `${target.title} is switched off.`,
        });
        return null;
    }
    return { entry: target, warning: detail.warning };
};

// SVG is XML: it can carry <script> elements, on* event handlers and
// javascript: URLs, and an SVG served as a document executes them
// (Phase C, PC3-02). Legitimate catalogue/logo SVGs never contain
// any of those, so an upload that does is rejected outright instead
// of being stored and delivered.
const svgCarriesScript = (text) =>
    /<script[\s>]/i.test(text) ||
    /\son\w+\s*=/i.test(text) ||
    /javascript\s*:/i.test(text) ||
    /<foreignObject[\s>]/i.test(text);

// Mime types the Media schema accepts.
const ALLOWED_MIME_TYPES = [
    'image/jpeg',
    'image/png',
    'image/gif',
    'image/webp',
    'image/avif',
    'image/svg+xml',
    'video/mp4',
    'video/mov',
    'video/quicktime',
    'application/pdf',
    'application/msword',
];

// GET /api/media/storage — real storage picture for the Media page cards,
// measured PER STORAGE ENTRY: for every configured entry, this library's
// bytes + file count on it (database truth — the per-entry figures sum
// exactly to the library total) and, for Cloudinary entries, the
// ACCOUNT's own usage/quota from that account's Admin API (an account
// can hold assets beyond this library, so account usage is reported
// distinctly from library usage — never blended into one number).
router.get('/storage', protect, requirePermission('Media', 'view'), async (req, res) => {
    try {
        const entries = await getStorageEntries();
        const defaultEntry = entries.find((entry) => entry.subService === 'cloudinary') || null;
        const defaultSlug = defaultEntry?.slug || 'cloudinary';

        // One-time, idempotent backfill: records created before
        // per-entry storage carry no stamp — they all live on the
        // original entry, so stamp them with its slug.
        await Media.updateMany(
            {
                ...NOT_DELETED,
                storageType: 'cloud',
                $or: [
                    { storageEntry: { $exists: false } },
                    { storageEntry: '' },
                    { storageEntry: null },
                ],
            },
            { $set: { storageEntry: defaultSlug } },
        );

        const records = await Media.find({ ...NOT_DELETED }).select('size url storageType storageEntry').lean();

        // Non-cloud records (legacy local files) keep the old URL-based
        // buckets; cloud records group by their entry stamp.
        const legacyProviderOf = (record) => {
            const url = record.url || '';
            if (url.includes('amazonaws.com')) return 'aws';
            if (url.includes('firebasestorage') || url.includes('storage.googleapis.com')) return 'firebase';
            return 'local';
        };

        const providers = {};
        let libraryBytes = 0;
        for (const record of records) {
            const name =
                record.storageType === 'cloud'
                    ? record.storageEntry || defaultSlug
                    : legacyProviderOf(record);
            if (!providers[name]) providers[name] = { usedBytes: 0, files: 0 };
            providers[name].usedBytes += record.size || 0;
            providers[name].files += 1;
            libraryBytes += record.size || 0;
        }

        // Account usage per Cloudinary entry — fetched in parallel,
        // each with its own credentials and a short timeout; a failed
        // or slow call leaves that entry's usage null and the panel
        // falls back to the library-measured bytes for it.
        const entryViews = await Promise.all(
            entries.map(async (entry) => {
                const bucket = providers[entry.slug] || { usedBytes: 0, files: 0 };
                let usage = null;
                if (entry.subService === 'cloudinary' && entry.configured && entry.isConnected) {
                    try {
                        usage = await cloudinaryClient.usage(credsOf(entry));
                    } catch {
                        usage = null;
                    }
                }
                return {
                    slug: entry.slug,
                    title: entry.title,
                    subService: entry.subService,
                    isConnected: entry.isConnected,
                    configured: entry.configured,
                    ...(entry.subService === 'cloudinary' ? { cloudName: entry.cloudName } : {}),
                    // The space the admin wrote in this entry's
                    // Settings plan field ("" when not filled) — the
                    // Space by Provider card shows it as the total in
                    // preference to the provider-reported quota.
                    planStorageLimit: entry.planStorageLimit || '',
                    usedBytes: bucket.usedBytes,
                    files: bucket.files,
                    usage,
                };
            }),
        );

        const targetDetail = await resolveUploadTargetDetailed();

        res.json({
            library: { files: records.length, usedBytes: libraryBytes },
            providers,
            entries: entryViews,
            // The entry new uploads will actually land on (pin or Auto
            // resolution), the admin's stored choice ("auto" or an
            // entry slug), and whether a stored pin is currently being
            // overridden by Auto (its entry is off/unconfigured, or
            // the pin was removed) — the Media page card renders the
            // destination control from these three.
            uploadTarget: targetDetail.entry?.slug || defaultSlug,
            uploadTargetChoice: targetDetail.choice,
            uploadTargetFallback:
                targetDetail.choice !== 'auto' && targetDetail.mode === 'auto',
            // Back-compat: the original entry's account usage, as before.
            cloudinary: entryViews.find((view) => view.slug === defaultSlug)?.usage ?? null,
        });
    } catch (error) {
        sendError(res, error, 500);
    }
});

// PUT /api/media/storage/target — choose where NEW uploads go: "auto"
// (the rotation policy decides) or the slug of one configured storage
// entry (a pin that overrides Auto). Persisted in the Setting
// document; existing media stay on the entry they already live on.
router.put('/storage/target', protect, requirePermission('Media', 'edit'), async (req, res) => {
    try {
        const slug = String(req.body?.slug || '');
        if (slug === 'auto') {
            await setUploadTarget('auto');
            return res.json({ uploadTarget: 'auto' });
        }
        const entry = (await getStorageEntries()).find((item) => item.slug === slug);
        if (!entry || entry.subService !== 'cloudinary' || !entry.configured) {
            return res.status(400).json({
                message: 'That storage entry cannot receive uploads — it must be a fully configured Cloudinary entry.',
            });
        }
        if (!entry.isConnected) {
            return res.status(400).json({
                message: `${entry.title} is switched off.`,
            });
        }
        await setUploadTarget(slug);
        res.json({ uploadTarget: slug });
    } catch (error) {
        sendError(res, error, 500);
    }
});

// POST /api/media/upload — accepts a base64 data URL, stores the file on
// Cloudinary and registers a Media record. Mounted before /:id so "upload"
// is never treated as a document id.
router.post('/upload', protect, requirePermission('Media', 'create'), express.json({ limit: '15mb' }), async (req, res) => {
    try {
        const { dataUrl, filename, altText, title, caption, description, status } = req.body || {};
        // The rotation policy's fit check needs the file's size before
        // anything is written — a base64 payload's byte size is 3/4 of
        // its character length.
        let fileSize = null;
        if (dataUrl && typeof dataUrl === 'string' && dataUrl.startsWith('data:')) {
            const comma = dataUrl.indexOf(',');
            if (comma > 0) fileSize = Math.floor(((dataUrl.length - comma - 1) * 3) / 4);
        }
        const resolved = await requireUploadTarget(res, fileSize);
        if (!resolved) return;
        const target = resolved.entry;

        if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) {
            return res.status(400).json({ message: 'A file (base64 data URL) is required.' });
        }

        const mimeType = dataUrl.slice(5, dataUrl.indexOf(';'));
        if (!ALLOWED_MIME_TYPES.includes(mimeType)) {
            return res.status(400).json({ message: `Unsupported file type: ${mimeType || 'unknown'}` });
        }

        // Content sniffing: image bytes must really be the claimed
        // format — a disguised executable/script is refused before
        // it reaches storage. (SVG is text; it has its own check.)
        if (mimeType.startsWith('image/') && mimeType !== 'image/svg+xml') {
            const { dataUrlMatchesClaim } = require('../utils/fileSniff');
            if (!dataUrlMatchesClaim(dataUrl)) {
                return res.status(400).json({
                    message: 'This file is not really the image type it claims to be.',
                });
            }
        }

        if (mimeType === 'image/svg+xml') {
            const comma = dataUrl.indexOf(',');
            const svgText = comma > 0
                ? Buffer.from(dataUrl.slice(comma + 1), 'base64').toString('utf8')
                : '';
            if (svgCarriesScript(svgText)) {
                return res.status(400).json({ message: 'SVG files with scripts or event handlers are not accepted.' });
            }
        }

        // Media.uploadedBy is required — the uploader is the signed-in
        // user from the token (protect already ran). The client-sent id
        // is only a fallback for legacy callers, then the first admin.
        let uploadedBy = req.user?._id || req.body.uploadedBy;
        if (!uploadedBy) {
            const admin = await User.findOne({ role: { $in: ['Super Admin', 'Admin'] } }).select('_id');
            if (!admin) return res.status(400).json({ message: 'No admin user found to own the upload.' });
            uploadedBy = admin._id;
        }

        // Phase A split: visibility derives from the upload context
        // (purpose / entityType / explicit override) — see
        // utils/mediaVisibility.js for the derivation table.
        const visibility = deriveVisibility({
            purpose: req.body?.purpose,
            entityType: req.body?.entityType,
            usage: req.body?.usage || req.body?.field,
            override: req.body?.visibility,
        });

        const uploadParams = {
            folder: folderForPurpose(req.body?.purpose),
            resource_type: 'auto',
            // Phase A split: the delivery type follows the asset's
            // visibility (utils/mediaVisibility.js) — catalog imagery
            // uploads PUBLIC (upload-type, served unsigned), everything
            // else stays authenticated (signed URLs only).
            type: deliveryTypeForVisibility(visibility),
        };
        const result = (await isDefaultEntry(target))
            ? await cloudinary.uploader.upload(dataUrl, uploadParams)
            : await cloudinaryClient.upload(credsOf(target), dataUrl, uploadParams);

        const originalName = filename || result.original_filename || 'file';
        const extension = (result.format || originalName.split('.').pop() || '').toLowerCase();

        const media = await Media.create({
            filename: result.public_id.split('/').pop(),
            originalName,
            url: canonicalUrl({
                resourceType: result.resource_type,
                publicId: result.public_id,
                format: result.format || extension,
                cloudName: target.cloudName,
                deliveryType: result.type || uploadParams.type,
            }),
            path: result.public_id,
            mimeType,
            size: result.bytes || 0,
            extension,
            dimensions: result.width && result.height
                ? { width: result.width, height: result.height }
                : undefined,
            storageType: 'cloud',
            storageEntry: target.slug,
            uploadedBy,
            entityType: ['product', 'category', 'brand', 'user', 'review', 'setting', 'other'].includes(req.body?.entityType)
                ? req.body.entityType
                : entityTypeForPurpose(req.body?.purpose) || 'other',
            visibility,
            title: stripNameExtension(title || originalName),
            // No alt written → the file's name becomes the alt text.
            altText: stripNameExtension((altText && String(altText).trim()) || originalName),
            caption: caption ? String(caption) : '',
            description: description || '',
            status: ['published', 'draft', 'archived'].includes(status) ? status : 'published',
        });

        const payload = media.toJSON();
        if (resolved.warning) payload.storageWarning = resolved.warning;
        res.status(201).json(payload);
    } catch (error) {
        sendError(res, error, 400);
    }
});

// GET /api/media/upload-signature — direct-to-Cloudinary uploads.
// The backend used to receive every photo as base64 JSON, but on Vercel
// the platform rejects request bodies over ~4.5MB before Express runs,
// so any real photo died with a 413. Now the browser uploads the file
// straight to Cloudinary with this one-time signature and only the small
// registration JSON (below) ever touches the serverless function.
router.get('/upload-signature', protect, requireStaff, requirePermission('Media', 'create'), async (req, res) => {
    // The client reports the file's size so the rotation policy can
    // run its fit check (and its 98% stop) before a signature is
    // issued — a refused upload never leaves an orphan on Cloudinary.
    const parsedSize = Number(req.query.size);
    const resolved = await requireUploadTarget(
        res,
        Number.isFinite(parsedSize) && parsedSize > 0 ? parsedSize : null,
    );
    if (!resolved) return;
    const target = resolved.entry;
    const timestamp = Math.round(Date.now() / 1000);
    // The caller's purpose picks the destination folder (storage
    // organization); only the fixed purpose keys are honoured.
    const folder = folderForPurpose(req.query.purpose);
    // Credentials come from the UPLOAD TARGET entry in the DB store
    // (Settings → API / Integrations; environment is only the
    // seed/fallback for the original entry) — the signature is issued
    // for the account that will actually receive the file, and a key
    // rotated in the panel signs the very next upload, no redeploy.
    const { cloudName, apiKey, apiSecret } = credsOf(target);
    // The delivery type is part of the signed parameters: the browser's
    // direct upload lands with the type the asset's visibility calls
    // for (Phase A split — catalog purposes public/upload-type,
    // everything else authenticated; utils/mediaVisibility.js).
    const deliveryType = deliveryTypeForVisibility(deriveVisibility({
        purpose: req.query.purpose,
        entityType: req.query.entityType,
        usage: req.query.usage || req.query.field,
        override: req.query.visibility,
    }));
    // The server mints the public_id and binds it to this caller
    // with an ownership claim — registration later proves the asset
    // is the one THIS user was authorized to upload.
    const uploadPublicId = `up-${crypto.randomBytes(12).toString('hex')}`;
    const publicId = `${folder}/${uploadPublicId}`;
    await MediaUploadClaim.create({
        publicId,
        storageEntry: target.slug,
        uploadedBy: req.user._id,
        expiresAt: new Date(Date.now() + CLAIM_TTL_MS),
    });
    const signature = cloudinary.utils.api_sign_request(
        { folder, timestamp, type: deliveryType, public_id: uploadPublicId },
        apiSecret
    );
    res.json({
        signature,
        timestamp,
        apiKey,
        cloudName,
        folder,
        type: deliveryType,
        publicId,
        uploadPublicId,
        entry: target.slug,
        // The ≥90% destination warning, when the policy produced one —
        // the client shows it at upload time.
        storageWarning: resolved.warning || null,
    });
});

// The register body's optimization claim, made honest against
// Cloudinary's VERIFIED byte size before it is stored. 'optimized'
// is only honoured when the claimed original is genuinely larger
// than the stored file — the saved % is then computed here, from
// the verified size, never taken from the client. The conversion
// story is stored whole: the original's format/dimensions come from
// the claim (display metadata about a file only the browser ever
// saw — sanitized to a short format word and positive integers),
// while the converted side is read from Cloudinary's own verified
// resource facts. 'optimal' records that the optimizer ran and kept
// the original — the checked file IS the stored file, so its facts
// are the verified ones. Anything else (no claim, a claim that
// contradicts the verified size) stores nothing: an unmarked record.
const cleanFormat = (value) => {
    const format = String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 10);
    return format || undefined;
};
const cleanDimension = (value) => {
    const n = Math.round(Number(value));
    return Number.isFinite(n) && n > 0 && n <= 100000 ? n : undefined;
};
const cleanQuality = (value) => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 && n <= 1 ? Math.round(n * 100) / 100 : undefined;
};
// Data consistency: when optimization changes the stored format, every
// name that still carries the OLD extension (originalName, filename,
// title, altText) is updated to the new one — a WebP file must never
// be labelled ".jpg" anywhere. Only a trailing known image extension
// is swapped; real titles without an extension are untouched.
const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif', 'svg'];
// Media name + alt text NEVER carry an extension (Ahsan
// 2026-12-12): "cat-snacks-beverages", not "...jpg" / "...webp".
// Only the real file name keeps its (synced) extension.
const stripNameExtension = (name) => {
    if (!name) return name;
    const match = String(name).match(/^(.*)\.([a-z0-9]+)$/i);
    if (!match || !IMAGE_EXTENSIONS.includes(match[2].toLowerCase())) return name;
    return match[1];
};

const syncNameExtension = (name, newExtension) => {
    if (!name || !newExtension) return name;
    const match = String(name).match(/^(.*)\.([a-z0-9]+)$/i);
    if (!match || !IMAGE_EXTENSIONS.includes(match[2].toLowerCase())) return name;
    if (match[2].toLowerCase() === newExtension.toLowerCase()) return name;
    return `${match[1]}.${newExtension.toLowerCase()}`;
};
const syncMediaNameExtensions = (media, newExtension) => {
    media.originalName = syncNameExtension(media.originalName, newExtension);
    media.filename = syncNameExtension(media.filename, newExtension);
    media.title = stripNameExtension(media.title);
    media.altText = stripNameExtension(media.altText);
};
// Appends one verified optimizer run to the record's history
// (newest last, capped — the detail view shows recent runs, the
// full audit trail is not a storage product).
const HISTORY_CAP = 20;
const appendOptimizationHistory = (media, entry) => {
    if (!entry) return;
    const history = Array.isArray(media.optimizationHistory)
        ? media.optimizationHistory
        : [];
    history.push(entry);
    media.optimizationHistory = history.slice(-HISTORY_CAP);
};
const optimizationForRegister = (claim, resource) => {
    if (!claim || typeof claim !== 'object') return undefined;
    const storedBytes = resource?.bytes || 0;
    if (claim.outcome === 'optimized') {
        const originalSize = Number(claim.originalSize);
        if (Number.isFinite(originalSize) && storedBytes > 0 && originalSize > storedBytes) {
            return {
                status: 'optimized',
                originalSize,
                originalFormat: cleanFormat(claim.originalFormat),
                originalWidth: cleanDimension(claim.originalWidth),
                originalHeight: cleanDimension(claim.originalHeight),
                convertedSize: storedBytes,
                convertedFormat: cleanFormat(resource.format),
                convertedWidth: cleanDimension(resource.width),
                convertedHeight: cleanDimension(resource.height),
                savedPercent: Math.round((1 - storedBytes / originalSize) * 100),
                quality: cleanQuality(claim.quality),
                method: 'browser',
                at: new Date(),
            };
        }
        return undefined;
    }
    if (claim.outcome === 'optimal') {
        // The attempted conversion (what the optimizer produced and
        // rejected for not being smaller) is stored on the converted*
        // side so the detail can show it — "JPG 380 KB → WebP 395 KB,
        // original kept" — instead of leaving the user wondering why
        // the format did not change.
        return {
            status: 'optimal',
            originalSize: storedBytes,
            originalFormat: cleanFormat(resource.format),
            originalWidth: cleanDimension(resource.width),
            originalHeight: cleanDimension(resource.height),
            convertedSize: Number(claim.attemptedSize) > 0 ? Number(claim.attemptedSize) : undefined,
            convertedFormat: cleanFormat(claim.attemptedFormat),
            convertedWidth: cleanDimension(claim.attemptedWidth),
            convertedHeight: cleanDimension(claim.attemptedHeight),
            savedPercent: 0,
            quality: cleanQuality(claim.quality),
            method: 'browser',
            at: new Date(),
        };
    }
    return undefined;
};

// POST /api/media/register — creates the Media record for a file the
// browser already uploaded directly to Cloudinary. The client only says
// WHERE the file went (publicId); every fact stored (URL, size, format,
// dimensions) is read back from Cloudinary's own API, so a client cannot
// register a record that lies about the file.
router.post('/register', protect, requireStaff, requirePermission('Media', 'create'), async (req, res) => {
    try {
        const { publicId, resourceType, originalName, mimeType, title, altText, caption, description, status, cloudName, entry: entrySlug, purpose, entityType, visibility: visibilityOverride, usage, optimization: optimizationClaim } = req.body || {};

        if (!publicId || typeof publicId !== 'string') {
            return res.status(400).json({ message: 'publicId is required.' });
        }

        // The file was uploaded with a signature issued for one entry —
        // the browser reports that entry's slug (and its cloud name),
        // and verification runs against THAT entry. Fallback: the
        // current upload target.
        const entry =
            (await getStorageEntryBySlug(entrySlug)) ||
            (await getStorageEntryByCloudName(cloudName)) ||
            (await resolveUploadTarget());
        if (!entry || !entry.configured) {
            return res.status(400).json({ message: 'The uploaded file could not be verified on Cloudinary.' });
        }
        if (!entry.isConnected) {
            return res.status(403).json({
                message: `${entry.title} is switched off.`,
            });
        }
        const entryCreds = credsOf(entry);

        // Ownership: an asset already registered (to anyone) cannot
        // be registered again, and an asset with no live upload claim
        // for THIS caller is not theirs to claim. Both refusals run
        // before any Cloudinary read/convert/destroy touches it.
        const alreadyRegistered = await Media.exists({
            path: publicId,
            storageEntry: entry.slug,
        });
        if (alreadyRegistered) {
            return res.status(409).json({ message: 'This file is already in the media library.' });
        }
        const ownsUpload = await claimUploadOwnership({
            publicId,
            storageEntry: entry.slug,
            userId: req.user._id,
        });
        if (!ownsUpload) return res.status(403).json(CLAIM_REFUSAL);

        const lookupType = ['image', 'video', 'raw'].includes(resourceType) ? resourceType : 'image';
        // Phase A split: the asset's visibility derives from the
        // registration context (purpose / entityType / the folder the
        // public_id lives in), and the asset must END UP with the
        // matching delivery type. Verify against the expected type
        // first; an asset that arrived with the other type is
        // converted in place on the spot (rename/to_type for
        // public-bound, re-delivery for private-bound) so the library
        // never holds a file whose reachability contradicts its record.
        const visibility = deriveVisibility({
            purpose,
            entityType,
            usage,
            publicId,
            override: visibilityOverride,
        });
        const expectedType = deliveryTypeForVisibility(visibility);
        const otherType = expectedType === 'upload' ? 'authenticated' : 'upload';
        let resource;
        try {
            resource = await fetchResource(entry, publicId, lookupType, expectedType);
        } catch {
            try {
                const found = await fetchResource(entry, publicId, lookupType, otherType);
                resource = expectedType === 'upload'
                    ? await ensurePublicAsset({
                          publicId,
                          resourceType: lookupType,
                          sourceUrl: signedUrl(found.secure_url) || found.secure_url,
                          creds: entryCreds,
                      })
                    : await ensureAuthenticatedAsset({
                          publicId,
                          resourceType: lookupType,
                          sourceUrl: found.secure_url,
                          creds: entryCreds,
                      });
            } catch {
                return res.status(400).json({ message: 'The uploaded file could not be verified on Cloudinary.' });
            }
        }

        const format = String(resource.format || '').toLowerCase();
        const derivedMime =
            resource.resource_type === 'video'
                ? format === 'mov'
                    ? 'video/quicktime'
                    : `video/${format}`
                : resource.resource_type === 'raw'
                  ? format === 'pdf'
                      ? 'application/pdf'
                      : 'application/msword'
                  : format === 'jpg'
                    ? 'image/jpeg'
                    : format === 'svg'
                      ? 'image/svg+xml'
                      : `image/${format}`;

        // The browser-reported type wins when the schema accepts it (it is
        // the accurate one for e.g. .mov files); otherwise use the type
        // derived from Cloudinary's format.
        const finalMime = ALLOWED_MIME_TYPES.includes(mimeType) ? mimeType : derivedMime;
        if (!ALLOWED_MIME_TYPES.includes(finalMime)) {
            // A type the library does not accept — remove the orphaned
            // asset instead of leaving it on Cloudinary forever.
            try {
                await destroyAsset(publicId, resource.resource_type, entryCreds);
            } catch { /* best effort */ }
            return res.status(400).json({ message: `Unsupported file type: ${finalMime || 'unknown'}` });
        }

        // F9: enforce the media cap against Cloudinary's REAL byte size.
        const gate = await requireUploadTarget(res, Number(resource.bytes) || 0);
        if (!gate) { try { await destroyAsset(publicId, resource.resource_type, entryCreds); } catch { /* best effort */ } return; }
        const fallbackName = publicId.split('/').pop() || 'file';
        const storedOriginalName = originalName || fallbackName;
        // The record's entityType: explicit value wins, then the
        // purpose, then the purpose folder inside the public_id (the
        // direct-upload registration does not always repeat the
        // purpose, but the asset's folder always carries it).
        const folderPurpose = (publicId.match(/ecommerce-media\/([a-z]+)\//) || [])[1];
        const recordEntityType = ['product', 'category', 'brand', 'user', 'review', 'setting', 'other'].includes(entityType)
            ? entityType
            : entityTypeForPurpose(purpose) || entityTypeForPurpose(folderPurpose) || 'other';
        const media = await Media.create({
            filename: fallbackName,
            originalName: storedOriginalName,
            url: canonicalUrl({
                resourceType: resource.resource_type || lookupType,
                publicId,
                format,
                cloudName: entry.cloudName,
                deliveryType: resource.type || expectedType,
            }),
            path: publicId,
            mimeType: finalMime,
            size: resource.bytes || 0,
            extension: format,
            dimensions: resource.width && resource.height
                ? { width: resource.width, height: resource.height }
                : undefined,
            storageType: 'cloud',
            storageEntry: entry.slug,
            uploadedBy: req.user._id,
            entityType: recordEntityType,
            visibility,
            title: stripNameExtension(title || originalName || fallbackName),
            // No alt written → the file's name becomes the alt text.
            altText: stripNameExtension((altText && String(altText).trim()) || storedOriginalName),
            caption: caption ? String(caption) : '',
            description: description || '',
            status: ['published', 'draft', 'archived'].includes(status) ? status : 'published',
            // Set only when the upload carried an optimizer outcome
            // that the verified size backs up (see the helper above).
            optimization: optimizationForRegister(optimizationClaim, resource),
        });
        if (media.optimization) {
            appendOptimizationHistory(media, media.optimization.toObject());
        }
        // The stored file's format is the truth — names follow it.
        syncMediaNameExtensions(media, media.extension);
        await media.save();

        res.status(201).json(media);
    } catch (error) {
        sendError(res, error, 400);
    }
});

// GET /api/media — three modes:
//  • `page` param present: the Media page's server-paginated list
//    (Phase 15) — the panel's search/filter/sort semantics applied
//    server-side, answering the { items, total, page, pageSize,
//    summary } envelope (see utils/listQuery.js). Checked FIRST: the
//    panel sends `search` too, and it must not fall into picker mode.
//  • No `search` param: the legacy list (every record, natural order) the
//    Media page has always consumed.
//  • `search` param present (even empty): the library-picker mode —
//    case-insensitive partial match on the file NAME and ALT TEXT, plus an
//    _id match when the query is the start of an ObjectId hex string.
//    Newest first, capped by `limit` (default 60). `kind=image` narrows to
//    images and `status` to one lifecycle state.
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const listMedia = async (req, res) => {
    try {
        if (wantsPagination(req)) {
            const items = await Media.find({ ...NOT_DELETED });
            await Media.withCodes(items);
            return await sendPaginatedList(req, res, {
                moduleKey: 'media',
                segment: 'media',
                rows: items,
            });
        }

        if (req.query.search === undefined) {
            const items = await Media.find({ ...NOT_DELETED });
            await Media.withCodes(items);
            return res.json(items);
        }

        const query = String(req.query.search || '').trim();
        const and = [{ ...NOT_DELETED }];

        // A query that could be a (partial) public code: make sure legacy
        // records that never got a code have one before matching, or a
        // code search could never find them.
        if (/^[A-Za-z0-9]{1,6}$/.test(query)) {
            const missing = await Media.find({
                $or: [{ code: { $exists: false } }, { code: null }, { code: '' }],
                ...NOT_DELETED,
            }).select('_id code');
            if (missing.length) await Media.withCodes(missing);
        }

        if (req.query.kind === 'image') {
            and.push({ mimeType: { $regex: '^image/', $options: 'i' } });
        }
        if (['published', 'draft', 'archived'].includes(req.query.status)) {
            and.push({ status: req.query.status });
        }

        if (query) {
            const rx = { $regex: escapeRegex(query), $options: 'i' };
            const or = [
                { originalName: rx },
                { filename: rx },
                { altText: rx },
                // Public code match: codes are stored UPPERCASE, so the
                // query is normalised to uppercase first — typing the code
                // in lowercase still finds the file. Prefix match, so a
                // partial code narrows the list as you type.
                { code: { $regex: `^${escapeRegex(query.toUpperCase())}` } },
            ];
            // An ObjectId typed (or pasted) into the search box: match any
            // id that STARTS with the query's hex characters.
            if (/^[0-9a-fA-F]{1,24}$/.test(query)) {
                or.push({
                    $expr: {
                        $regexMatch: {
                            input: { $toString: '$_id' },
                            regex: `^${query}`,
                            options: 'i',
                        },
                    },
                });
            }
            and.push({ $or: or });
        }

        const parsedLimit = Number.parseInt(req.query.limit, 10);
        const limit = Number.isFinite(parsedLimit)
            ? Math.min(Math.max(parsedLimit, 1), 200)
            : 60;

        const items = await Media.find(and.length ? { $and: and } : {})
            .sort({ createdAt: -1 })
            .limit(limit);
        await Media.withCodes(items);
        res.json(items);
    } catch (error) {
        sendError(res, error, 500);
    }
};

// GET /api/media/:id/delete-impact — the links the delete
// confirmation warns about (products/categories/brands using it).
router.get('/:id/delete-impact', protect, requirePermission('Media', 'delete'), makeDeleteImpactHandler(Media, 'media'));

// GET /api/media/:id/usage — everything using this media item, for the
// Edit Media panel's "Used In" list. A product uses the media when a
// gallery entry points at it by mediaId (the current contract) OR when a
// URL matches — the legacy single-image field and gallery entries saved
// before mediaId existed only have the URL to go on. Brands and
// categories keep a single image URL (Brand.logo, Category.image —
// neither stores a mediaId), so for them the URL match is the only link.
router.get('/:id/usage', protect, requirePermission('Media', 'view'), async (req, res) => {
    try {
        const media = await Media.findOne({ _id: req.params.id, ...NOT_DELETED }).select('_id url');
        if (!media) return res.status(404).json({ message: 'Not found' });

        const or = [{ 'images.mediaId': media._id }];
        if (media.url) {
            or.push({ image: media.url }, { 'images.url': media.url });
        }

        const [products, brands, categories] = await Promise.all([
            Product.find({ $and: [{ $or: or }, NOT_DELETED] })
                .select('name image images status code')
                .sort({ name: 1 })
                .lean(),
            media.url
                ? Brand.find({ logo: media.url, ...NOT_DELETED })
                      .select('name logo code isActive')
                      .sort({ name: 1 })
                      .lean()
                : [],
            media.url
                ? Category.find({ image: media.url, ...NOT_DELETED })
                      .select('name image code isActive')
                      .sort({ name: 1 })
                      .lean()
                : [],
        ]);
        await Brand.withCodes(brands);
        await Category.withCodes(categories);

        res.json({
            products: products.map((product) => ({
                _id: product._id,
                code: product.code || null,
                name: product.name,
                image:
                    product.image ||
                    product.images?.find((entry) => entry.isMain)?.url ||
                    product.images?.[0]?.url ||
                    '',
                status: product.status || 'draft',
            })),
            brands: brands.map((brand) => ({
                _id: brand._id,
                code: brand.code || null,
                name: brand.name,
                image: brand.logo || '',
                // Brands/categories carry an isActive flag instead of a
                // status string — expose it as one for the panel.
                status: brand.isActive === false ? 'inactive' : 'active',
            })),
            categories: categories.map((category) => ({
                _id: category._id,
                code: category.code || null,
                name: category.name,
                image: category.image || '',
                status: category.isActive === false ? 'inactive' : 'active',
            })),
        });
    } catch (error) {
        sendError(res, error, 500);
    }
});

// PUT /api/media/:id/file — replace the stored FILE behind a media
// record (the Edit Media panel's optimizer save). The browser uploads
// the optimized file directly to Cloudinary first (same signed flow as
// /register) and sends only the new asset's facts here. The record is
// updated IN PLACE — same _id, same public code — so every link to it
// keeps working; stored URL references elsewhere are rewritten to the
// new URL, and the old Cloudinary asset is destroyed.
router.put('/:id/file', protect, requirePermission('Media', 'edit'), async (req, res) => {
    try {
        const media = await Media.findOne({ _id: req.params.id, ...NOT_DELETED });
        if (!media) return res.status(404).json({ message: 'Not found' });

        const { publicId, size, mimeType, format, dimensions, filename, cloudName, entry: entrySlug, optimizationQuality } = req.body || {};
        if (!publicId || typeof publicId !== 'string') {
            return res.status(400).json({ message: 'The new file publicId is required.' });
        }
        if (mimeType && !ALLOWED_MIME_TYPES.includes(mimeType)) {
            return res.status(400).json({ message: `Unsupported file type: ${mimeType}` });
        }

        // The replacement was uploaded with a signature for the current
        // upload target's account — verify it against THAT entry. The
        // record then lives on that entry; the OLD asset is destroyed
        // through the entry the record used to live on (below).
        const newEntry =
            (await getStorageEntryBySlug(entrySlug)) ||
            (await getStorageEntryByCloudName(cloudName)) ||
            (await resolveUploadTarget());
        if (!newEntry || !newEntry.configured) {
            return res.status(400).json({ message: 'The replacement file could not be verified on Cloudinary.' });
        }
        if (!newEntry.isConnected) {
            return res.status(403).json({
                message: `${newEntry.title} is switched off.`,
            });
        }
        const newEntryCreds = credsOf(newEntry);

        // The replacement asset must be the caller's own claimed
        // upload, and must not already belong to another record —
        // refused before any Cloudinary operation touches it.
        if (publicId !== media.path) {
            const claimedByOther = await Media.exists({
                path: publicId,
                storageEntry: newEntry.slug,
                _id: { $ne: media._id },
            });
            if (claimedByOther) {
                return res.status(409).json({ message: 'This file is already in the media library.' });
            }
            const ownsUpload = await claimUploadOwnership({
                publicId,
                storageEntry: newEntry.slug,
                userId: req.user._id,
            });
            if (!ownsUpload) return res.status(403).json(CLAIM_REFUSAL);
        }

        // Phase A split: the replacement keeps the RECORD's visibility
        // (derived from the record when it predates the field) and
        // must land with the matching delivery type — an asset that
        // arrived with the other type is converted in place on the
        // spot, exactly like /register. The stored URL is derived from
        // Cloudinary's own record of the new asset (never trusted
        // from the client) in the canonical unsigned form of its real
        // delivery type.
        const resourceTypeOf = (mime) =>
            mime?.startsWith('video/')
                ? 'video'
                : mime === 'application/pdf' || mime === 'application/msword'
                  ? 'raw'
                  : 'image';
        const newResourceType = resourceTypeOf(mimeType || media.mimeType);
        const visibility = deriveVisibility({
            entityType: media.entityType,
            publicId: media.path || media.url,
            override: media.visibility,
        });
        const expectedType = deliveryTypeForVisibility(visibility);
        const otherType = expectedType === 'upload' ? 'authenticated' : 'upload';
        let resource;
        try {
            resource = await fetchResource(newEntry, publicId, newResourceType, expectedType);
        } catch {
            try {
                const found = await fetchResource(newEntry, publicId, newResourceType, otherType);
                resource = expectedType === 'upload'
                    ? await ensurePublicAsset({
                          publicId,
                          resourceType: newResourceType,
                          sourceUrl: signedUrl(found.secure_url) || found.secure_url,
                          creds: newEntryCreds,
                      })
                    : await ensureAuthenticatedAsset({
                          publicId,
                          resourceType: newResourceType,
                          sourceUrl: found.secure_url,
                          creds: newEntryCreds,
                      });
            } catch {
                return res.status(400).json({ message: 'The replacement file could not be verified on Cloudinary.' });
            }
        }
        const url = canonicalUrl({
            resourceType: resource.resource_type || newResourceType,
            publicId,
            format: String(resource.format || format || '').toLowerCase(),
            cloudName: newEntry.cloudName,
            deliveryType: resource.type || expectedType,
        });

        const oldUrl = media.url;
        const oldPath = media.path;
        const oldMimeType = media.mimeType;
        const oldSize = media.size;
        const oldExtension = media.extension;
        const oldDimensions = media.dimensions
            ? { width: media.dimensions.width, height: media.dimensions.height }
            : undefined;
        // The entry the OLD asset lives on — its destroy must run
        // against that account, not the replacement's.
        const oldEntry = await entryForMedia(media);

        media.url = url;
        media.path = publicId;
        media.visibility = visibility;
        media.storageEntry = newEntry.slug;
        if (typeof resource.bytes === 'number') media.size = resource.bytes;
        else if (typeof size === 'number' && size >= 0) media.size = size;
        if (mimeType) media.mimeType = mimeType;
        if (resource.format) media.extension = String(resource.format).toLowerCase();
        else if (format) media.extension = String(format).toLowerCase();
        if (filename) media.filename = String(filename);
        if (resource.width && resource.height) {
            media.dimensions = { width: resource.width, height: resource.height };
        } else if (dimensions && (dimensions.width || dimensions.height)) {
            media.dimensions = {
                width: dimensions.width || undefined,
                height: dimensions.height || undefined,
            };
        }
        media.storageType = 'cloud';
        // Optimization bookkeeping: this endpoint exists for the
        // optimizer's replace, and the size drop is server-verified —
        // the record's own previous size against the replacement's
        // real bytes. A smaller replacement marks the record
        // optimized; the recorded original is the TRUE original (an
        // earlier optimization's original facts win over the
        // intermediate file's), so the saved % and the from→to story
        // are always measured against the file the library originally
        // held. Every fact here is server-known: the old record's
        // stored extension/dimensions/size, the new resource's
        // verified format/dimensions/bytes.
        if (typeof oldSize === 'number' && typeof media.size === 'number' && media.size < oldSize) {
            const prev = media.optimization?.status === 'optimized' ? media.optimization : null;
            const keepPrevOriginal =
                prev && typeof prev.originalSize === 'number' && prev.originalSize > oldSize;
            media.optimization = {
                status: 'optimized',
                originalSize: keepPrevOriginal ? prev.originalSize : oldSize,
                originalFormat: keepPrevOriginal
                    ? prev.originalFormat
                    : cleanFormat(oldExtension),
                originalWidth: keepPrevOriginal
                    ? prev.originalWidth
                    : cleanDimension(oldDimensions?.width),
                originalHeight: keepPrevOriginal
                    ? prev.originalHeight
                    : cleanDimension(oldDimensions?.height),
                convertedSize: media.size,
                convertedFormat: cleanFormat(media.extension),
                convertedWidth: cleanDimension(media.dimensions?.width),
                convertedHeight: cleanDimension(media.dimensions?.height),
                savedPercent: Math.round(
                    (1 - media.size / (keepPrevOriginal ? prev.originalSize : oldSize)) * 100,
                ),
                quality: cleanQuality(optimizationQuality),
                method: 'browser',
                at: new Date(),
            };
            // History records THIS run's actual conversion (the file
            // that was replaced → the file now stored), while the
            // headline outcome above keeps measuring against the
            // true original.
            appendOptimizationHistory(media, {
                status: 'optimized',
                originalSize: oldSize,
                originalFormat: cleanFormat(oldExtension),
                originalWidth: cleanDimension(oldDimensions?.width),
                originalHeight: cleanDimension(oldDimensions?.height),
                convertedSize: media.size,
                convertedFormat: cleanFormat(media.extension),
                convertedWidth: cleanDimension(media.dimensions?.width),
                convertedHeight: cleanDimension(media.dimensions?.height),
                savedPercent: Math.round((1 - media.size / oldSize) * 100),
                quality: cleanQuality(optimizationQuality),
                method: 'browser',
                at: new Date(),
            });
        }
        // Format changed (or not) — every displayed name follows the
        // stored file's real extension.
        syncMediaNameExtensions(media, media.extension);
        await media.save();

        // Rewrite every stored reference to the old URL so nothing keeps
        // pointing at the (about to be destroyed) old asset. Gallery
        // entries are matched by mediaId as well as by URL — an entry
        // linked by id must follow the record to its new URL.
        if (oldUrl && oldUrl !== url) {
            await Product.updateMany(
                { 'images.mediaId': media._id },
                { $set: { 'images.$[byId].url': url } },
                { arrayFilters: [{ 'byId.mediaId': media._id }] },
            );
            await Product.updateMany(
                { 'images.url': oldUrl },
                { $set: { 'images.$[byUrl].url': url } },
                { arrayFilters: [{ 'byUrl.url': oldUrl }] },
            );
            await Product.updateMany({ image: oldUrl }, { $set: { image: url } });
            await Brand.updateMany({ logo: oldUrl }, { $set: { logo: url } });
            await Category.updateMany({ image: oldUrl }, { $set: { image: url } });
            await User.updateMany({ avatar: oldUrl }, { $set: { avatar: url } });
            // Store logo/favicon + order-history images follow too —
            // destroying the old asset must not break them.
            await Setting.updateMany({ 'general.logo': oldUrl }, { $set: { 'general.logo': url } });
            await Setting.updateMany({ 'general.favicon': oldUrl }, { $set: { 'general.favicon': url } });
            await Order.updateMany(
                { 'items.image': oldUrl },
                { $set: { 'items.$[byUrl].image': url } },
                { arrayFilters: [{ 'byUrl.image': oldUrl }] },
            );
        }

        // Best effort: remove the replaced file from Cloudinary (in
        // whichever delivery type it exists), through the OLD asset's
        // own entry. The record already points at the new asset, so a
        // failure here only leaves an orphan behind — it must not fail
        // the save.
        if (oldPath && oldPath !== publicId) {
            try {
                await destroyAsset(oldPath, resourceTypeOf(oldMimeType), credsOf(oldEntry));
            } catch {
                /* orphan cleanup is best effort */
            }
        }

        await Media.withCodes([media]);
        res.json(media);
    } catch (error) {
        sendError(res, error, 500);
    }
});

// PUT /api/media/:id/optimization — record that the optimizer RAN on
// this image and kept the original because the processed file was not
// smaller ("already optimal"). This is the one optimization state the
// server cannot verify from bytes (nothing changed), so it accepts
// only the 'optimal' outcome, attested by the staff tool that ran the
// pipeline (the Edit Media panel, the library's Optimize action).
// 'optimized' is never set here — it is derived from a verified size
// drop in /register and PUT /:id/file — and an already-optimized
// record is never downgraded to 'optimal'.
router.put('/:id/optimization', protect, requirePermission('Media', 'edit'), async (req, res) => {
    try {
        const media = await Media.findOne({ _id: req.params.id, ...NOT_DELETED });
        if (!media) return res.status(404).json({ message: 'Not found' });
        if (!String(media.mimeType || '').startsWith('image/')) {
            return res.status(400).json({ message: 'Optimization applies to images only.' });
        }
        if (req.body?.status !== 'optimal') {
            return res.status(400).json({ message: 'Only the already-optimal outcome can be recorded here.' });
        }
        if (media.optimization?.status !== 'optimized') {
            // The checked file IS the stored file — record its facts
            // so the detail can say exactly what was checked and kept
            // ("PNG · 380 KB · 1200×900 — already as small as
            // possible"), not just the bare outcome.
            media.optimization = {
                status: 'optimal',
                originalSize: media.size,
                originalFormat: cleanFormat(media.extension),
                originalWidth: cleanDimension(media.dimensions?.width),
                originalHeight: cleanDimension(media.dimensions?.height),
                // The attempted conversion, when the caller reports
                // it: what the optimizer produced and rejected for
                // not being smaller, so the detail shows why the
                // format did not change.
                convertedSize: Number(req.body?.attemptedSize) > 0 ? Number(req.body.attemptedSize) : undefined,
                convertedFormat: cleanFormat(req.body?.attemptedFormat),
                convertedWidth: cleanDimension(req.body?.attemptedWidth),
                convertedHeight: cleanDimension(req.body?.attemptedHeight),
                savedPercent: 0,
                quality: cleanQuality(req.body?.quality),
                method: 'browser',
                at: new Date(),
            };
            appendOptimizationHistory(media, media.optimization.toObject());
        }
        // Self-heal names left inconsistent by an earlier format
        // change (e.g. a WebP still labelled ".jpg").
        syncMediaNameExtensions(media, media.extension);
        await media.save();
        await Media.withCodes([media]);
        res.json(media);
    } catch (error) {
        sendError(res, error, 500);
    }
});

// POST /api/media/protect-migration — one-time, idempotent migration of
// EXISTING assets to authenticated delivery (asset protection). Each
// call migrates up to `batch` distinct assets: the asset is re-delivered
// as an authenticated-type copy, its public copy is destroyed (with CDN
// invalidation, so old public links die), and every stored reference —
// media records, product galleries, brand logos, category images, user
// avatars, settings logo/favicon — is rewritten to the canonical
// unsigned authenticated URL. Super Admin only. The response reports
// the old→new mapping per asset so the operator can archive it; call
// repeatedly until `remaining` reaches 0.
router.post('/protect-migration', protect, requirePermission('Media', 'edit'), async (req, res) => {
    res.locals.skipUrlSigning = true; // the mapping must report raw stored values
    try {
        if (req.user?.role !== 'Super Admin') {
            return res.status(403).json({ message: 'Only a Super Admin can run the media protection migration.' });
        }
        const { Setting } = require('../models');
        const batchSize = Math.min(Math.max(Number(req.body?.batch) || 6, 1), 10);
        const force = Boolean(req.body?.force);

        // --- Collect every stored reference, grouped by asset ---------
        const assetKey = (p) => `${p.resourceType}:${p.publicId}`;
        const assets = new Map(); // key -> { parts, refs: Set<string> }
        const noteValue = (value) => {
            const parts = parseCloudinaryUrl(value);
            if (!parts) return;
            // This migration runs on the original entry's account only —
            // assets living on other storage entries are left alone.
            if (parts.cloudName !== currentCredentials().cloudinaryCloudName) return;
            const key = assetKey(parts);
            if (!assets.has(key)) assets.set(key, { parts, refs: new Set() });
            assets.get(key).refs.add(value);
        };
        const noteDeep = (value, depth = 0) => {
            if (depth > 8 || value === null || value === undefined) return;
            if (typeof value === 'string') return noteValue(value);
            if (Array.isArray(value)) return value.forEach((v) => noteDeep(v, depth + 1));
            if (typeof value === 'object') Object.values(value).forEach((v) => noteDeep(v, depth + 1));
        };

        const [mediaDocs, productDocs, brandDocs, categoryDocs, userDocs, settingDoc] =
            await Promise.all([
                Media.find().select('url path').lean(),
                Product.find().select('image images').lean(),
                Brand.find().select('logo').lean(),
                Category.find().select('image').lean(),
                User.find().select('avatar').lean(),
                Setting.findOne().select('general').lean(),
            ]);
        mediaDocs.forEach((d) => noteValue(d.url));
        productDocs.forEach((d) => { noteValue(d.image); (d.images || []).forEach((e) => noteValue(e?.url)); });
        brandDocs.forEach((d) => noteValue(d.logo));
        categoryDocs.forEach((d) => noteValue(d.image));
        userDocs.forEach((d) => noteValue(d.avatar));
        if (settingDoc?.general) { noteValue(settingDoc.general.logo); noteValue(settingDoc.general.favicon); }

        // An asset needs work when any stored reference is not already
        // the canonical authenticated form (or when forced to re-verify).
        // Phase A: catalog assets (public folders) are PUBLIC now and
        // are never re-privatised by this legacy migration — the
        // public/private conversion lives in
        // scripts/migrate-media-visibility.js.
        const pending = [...assets.values()].filter(({ parts, refs }) => {
            if (deriveVisibility({ publicId: parts.publicId }) === 'public') return false;
            if (force) return true;
            const canonical = canonicalUrl(parts);
            return [...refs].some((ref) => ref !== canonical);
        });

        const batch = pending.slice(0, batchSize);
        const processed = [];
        const failures = [];

        for (const { parts, refs } of batch) {
            const canonical = canonicalUrl(parts);
            try {
                const uploadRef = [...refs].find((ref) => {
                    const p = parseCloudinaryUrl(ref);
                    return p && p.deliveryType === 'upload';
                });
                const sourceUrl = uploadRef || signedUrl([...refs][0]);
                await ensureAuthenticatedAsset({
                    publicId: parts.publicId,
                    resourceType: parts.resourceType,
                    sourceUrl,
                });
                processed.push({
                    publicId: parts.publicId,
                    resourceType: parts.resourceType,
                    from: [...refs],
                    to: canonical,
                });
            } catch (error) {
                failures.push({
                    publicId: parts.publicId,
                    resourceType: parts.resourceType,
                    error: translateErrorMessage(error),
                });
            }
        }

        // --- Rewrite stored references for the migrated assets --------
        if (processed.length) {
            const migrated = new Map(processed.map((p) => [`${p.resourceType}:${p.publicId}`, p.to]));
            const rewriteValue = (value) => {
                const parts = parseCloudinaryUrl(value);
                if (!parts) return value;
                return migrated.get(assetKey(parts)) || value;
            };
            const rewriteDoc = async (model, id, fields) => {
                const update = {};
                for (const [field, value] of Object.entries(fields)) {
                    if (value !== undefined) update[field] = value;
                }
                if (Object.keys(update).length) {
                    await model.updateOne({ _id: id }, { $set: update });
                }
            };

            const media = await Media.find().select('url path');
            for (const doc of media) {
                const next = rewriteValue(doc.url);
                if (next !== doc.url) await rewriteDoc(Media, doc._id, { url: next });
            }
            const products = await Product.find().select('image images');
            for (const doc of products) {
                const fields = {};
                const nextImage = rewriteValue(doc.image || '');
                if (doc.image && nextImage !== doc.image) fields.image = nextImage;
                let imagesChanged = false;
                const nextImages = (doc.images || []).map((entry) => {
                    const next = rewriteValue(entry?.url || '');
                    if (entry && next !== entry.url) imagesChanged = true;
                    return entry ? { ...entry.toObject(), url: next } : entry;
                });
                if (imagesChanged) fields.images = nextImages;
                await rewriteDoc(Product, doc._id, fields);
            }
            const brands = await Brand.find().select('logo');
            for (const doc of brands) {
                const next = rewriteValue(doc.logo || '');
                if (doc.logo && next !== doc.logo) await rewriteDoc(Brand, doc._id, { logo: next });
            }
            const categories = await Category.find().select('image');
            for (const doc of categories) {
                const next = rewriteValue(doc.image || '');
                if (doc.image && next !== doc.image) await rewriteDoc(Category, doc._id, { image: next });
            }
            const users = await User.find().select('avatar');
            for (const doc of users) {
                const next = rewriteValue(doc.avatar || '');
                if (doc.avatar && next !== doc.avatar) await rewriteDoc(User, doc._id, { avatar: next });
            }
            const setting = await Setting.findOne().select('general');
            if (setting?.general) {
                const fields = {};
                const nextLogo = rewriteValue(setting.general.logo || '');
                if (setting.general.logo && nextLogo !== setting.general.logo) fields['general.logo'] = nextLogo;
                const nextFavicon = rewriteValue(setting.general.favicon || '');
                if (setting.general.favicon && nextFavicon !== setting.general.favicon) fields['general.favicon'] = nextFavicon;
                await rewriteDoc(Setting, setting._id, fields);
            }
        }

        res.json({
            processed,
            failures,
            remaining: pending.length - processed.length - failures.length + failures.length,
            totalAssets: assets.size,
        });
    } catch (error) {
        sendError(res, error, 500);
    }
});

// POST /api/media/folder-migration — one-time, idempotent organization
// of EXISTING assets into the per-purpose folders. Each asset's owner
// decides its folder (product references → products, category images →
// categories, brand logos → brands, user avatars → profiles, settings
// logo/favicon → settings, unreferenced → library). The asset is
// RENAMED on Cloudinary (delivery type preserved — a public asset is
// first re-delivered as authenticated, completing its protection),
// then every stored reference is rewritten to the new canonical URL,
// exactly like the protection migration. Super Admin only.
// Body: { dryRun?: boolean, batch?: number } — dryRun returns the full
// plan without moving anything; otherwise up to `batch` assets move
// per call and the response reports the old→new mapping per asset.
router.post('/folder-migration', protect, requirePermission('Media', 'edit'), async (req, res) => {
    res.locals.skipUrlSigning = true; // mappings must report raw stored values
    try {
        if (req.user?.role !== 'Super Admin') {
            return res.status(403).json({ message: 'Only a Super Admin can run the media folder migration.' });
        }
        const { Setting } = require('../models');
        const dryRun = Boolean(req.body?.dryRun);
        const batchSize = Math.min(Math.max(Number(req.body?.batch) || 6, 1), 10);
        const assetKey = (p) => `${p.resourceType}:${p.publicId}`;

        const [mediaDocs, productDocs, brandDocs, categoryDocs, userDocs, settingDoc] =
            await Promise.all([
                Media.find().select('url path').lean(),
                Product.find().select('image images').lean(),
                Brand.find().select('logo').lean(),
                Category.find().select('image').lean(),
                User.find().select('avatar').lean(),
                Setting.findOne().select('general').lean(),
            ]);

        // Ownership claims, in priority order — the first claim wins.
        const ownerOf = new Map();
        const claim = (value, folder) => {
            const parts = parseCloudinaryUrl(value);
            if (!parts) return;
            const key = assetKey(parts);
            if (!ownerOf.has(key)) ownerOf.set(key, folder);
        };
        productDocs.forEach((d) => { claim(d.image, 'products'); (d.images || []).forEach((e) => claim(e?.url, 'products')); });
        categoryDocs.forEach((d) => claim(d.image, 'categories'));
        brandDocs.forEach((d) => claim(d.logo, 'brands'));
        userDocs.forEach((d) => claim(d.avatar, 'profiles'));
        if (settingDoc?.general) { claim(settingDoc.general.logo, 'settings'); claim(settingDoc.general.favicon, 'settings'); }

        // The plan: one move per distinct asset that is not already in
        // its owner's folder. Non-Cloudinary values are left alone.
        const planByKey = new Map();
        for (const doc of mediaDocs) {
            const parts = parseCloudinaryUrl(doc.url);
            if (!parts) continue;
            // Original entry's account only — see the protection migration.
            if (parts.cloudName !== currentCredentials().cloudinaryCloudName) continue;
            const key = assetKey(parts);
            if (planByKey.has(key)) continue;
            const folder = ownerOf.get(key) || 'library';
            const base = parts.publicId.split('/').pop();
            const toPath = `${UPLOAD_FOLDER}/${folder}/${base}`;
            if (parts.publicId === toPath) continue;
            planByKey.set(key, {
                mediaId: doc._id,
                parts,
                folder,
                fromPath: parts.publicId,
                toPath,
                fromUrl: canonicalUrl(parts),
                toUrl: canonicalUrl({ ...parts, publicId: toPath }),
            });
        }
        const plan = [...planByKey.values()];

        if (dryRun) {
            return res.json({
                dryRun: true,
                totalPlanned: plan.length,
                plan: plan.map((p) => ({
                    mediaId: p.mediaId, folder: p.folder,
                    fromPath: p.fromPath, toPath: p.toPath,
                    from: p.fromUrl, to: p.toUrl,
                })),
            });
        }

        const batch = plan.slice(0, batchSize);
        const processed = [];
        const failures = [];

        for (const item of batch) {
            try {
                // Locate the asset and its delivery type.
                let dtype = 'authenticated';
                let found = true;
                try {
                    await cloudinary.api.resource(item.fromPath, {
                        resource_type: item.parts.resourceType,
                        type: 'authenticated',
                    });
                } catch {
                    try {
                        await cloudinary.api.resource(item.fromPath, {
                            resource_type: item.parts.resourceType,
                            type: 'upload',
                        });
                        dtype = 'upload';
                    } catch {
                        found = false;
                    }
                }
                if (!found) throw new Error('asset not found on Cloudinary');

                // A public asset in a PRIVATE context is re-delivered
                // as authenticated first (same public_id), so the
                // rename below keeps the protected delivery type.
                // Phase A: assets owned by catalog contexts (products /
                // categories / brands / settings) are PUBLIC — they
                // keep their upload delivery type through the move.
                const publicContext = ['products', 'categories', 'brands', 'settings'].includes(item.folder);
                if (dtype === 'upload' && !publicContext) {
                    await ensureAuthenticatedAsset({
                        publicId: item.fromPath,
                        resourceType: item.parts.resourceType,
                        sourceUrl: signedUrl(item.fromUrl),
                    });
                    dtype = 'authenticated';
                }

                // The target name must be free in both delivery types.
                let occupied = false;
                for (const t of ['authenticated', 'upload']) {
                    try {
                        await cloudinary.api.resource(item.toPath, {
                            resource_type: item.parts.resourceType,
                            type: t,
                        });
                        occupied = true;
                    } catch { /* free in this type */ }
                }
                if (occupied) throw new Error('target public_id already exists');

                await cloudinary.uploader.rename(item.fromPath, item.toPath, {
                    resource_type: item.parts.resourceType,
                    type: dtype,
                    invalidate: true,
                });

                // Verify the moved asset answers in its (preserved)
                // delivery type — the split must survive the move.
                await cloudinary.api.resource(item.toPath, {
                    resource_type: item.parts.resourceType,
                    type: dtype,
                });

                processed.push({
                    mediaId: item.mediaId,
                    folder: item.folder,
                    resourceType: item.parts.resourceType,
                    fromPath: item.fromPath,
                    toPath: item.toPath,
                    from: item.fromUrl,
                    to: item.toUrl,
                });
            } catch (error) {
                failures.push({
                    mediaId: item.mediaId,
                    fromPath: item.fromPath,
                    error: translateErrorMessage(error),
                });
            }
        }

        // Rewrite every stored reference for the moved assets (media
        // url + path included), keyed by asset identity so any stored
        // form of the old URL follows.
        if (processed.length) {
            const movedByKey = new Map(
                processed.map((p) => [`${p.resourceType}:${p.fromPath}`, p]),
            );
            const rewriteValue = (value) => {
                const parts = parseCloudinaryUrl(value);
                if (!parts) return value;
                const hit = movedByKey.get(assetKey(parts));
                return hit ? hit.to : value;
            };
            const rewriteDoc = async (model, id, fields) => {
                if (Object.keys(fields).length) {
                    await model.updateOne({ _id: id }, { $set: fields });
                }
            };

            const media = await Media.find().select('url path');
            for (const doc of media) {
                const next = rewriteValue(doc.url);
                if (next !== doc.url) {
                    const parts = parseCloudinaryUrl(doc.url);
                    const hit = parts ? movedByKey.get(assetKey(parts)) : null;
                    await rewriteDoc(Media, doc._id, {
                        url: next,
                        ...(hit ? { path: hit.toPath } : {}),
                    });
                }
            }
            const products = await Product.find().select('image images');
            for (const doc of products) {
                const fields = {};
                const nextImage = rewriteValue(doc.image || '');
                if (doc.image && nextImage !== doc.image) fields.image = nextImage;
                let imagesChanged = false;
                const nextImages = (doc.images || []).map((entry) => {
                    const next = rewriteValue(entry?.url || '');
                    if (entry && next !== entry.url) imagesChanged = true;
                    return entry ? { ...entry.toObject(), url: next } : entry;
                });
                if (imagesChanged) fields.images = nextImages;
                await rewriteDoc(Product, doc._id, fields);
            }
            const brands = await Brand.find().select('logo');
            for (const doc of brands) {
                const next = rewriteValue(doc.logo || '');
                if (doc.logo && next !== doc.logo) await rewriteDoc(Brand, doc._id, { logo: next });
            }
            const categories = await Category.find().select('image');
            for (const doc of categories) {
                const next = rewriteValue(doc.image || '');
                if (doc.image && next !== doc.image) await rewriteDoc(Category, doc._id, { image: next });
            }
            const users = await User.find().select('avatar');
            for (const doc of users) {
                const next = rewriteValue(doc.avatar || '');
                if (doc.avatar && next !== doc.avatar) await rewriteDoc(User, doc._id, { avatar: next });
            }
            const setting = await Setting.findOne().select('general');
            if (setting?.general) {
                const fields = {};
                const nextLogo = rewriteValue(setting.general.logo || '');
                if (setting.general.logo && nextLogo !== setting.general.logo) fields['general.logo'] = nextLogo;
                const nextFavicon = rewriteValue(setting.general.favicon || '');
                if (setting.general.favicon && nextFavicon !== setting.general.favicon) fields['general.favicon'] = nextFavicon;
                await rewriteDoc(Setting, setting._id, fields);
            }
        }

        res.json({
            processed,
            failures,
            remaining: plan.length - processed.length,
            totalPlanned: plan.length,
        });
    } catch (error) {
        sendError(res, error, 500);
    }
});

router.route('/').get(protect, requirePermission('Media', 'view'), listMedia).post(protect, requirePermission('Media', 'create'), async (req, res, next) => {
    // The generic create must not bypass register's ownership rule:
    // a record pointing at a Cloudinary path requires the caller's
    // own live upload claim for that exact asset, and an asset
    // already in the library cannot be claimed twice.
    try {
        const path = typeof req.body?.path === 'string' ? req.body.path : '';
        if (path) {
            const storageEntry = typeof req.body?.storageEntry === 'string' ? req.body.storageEntry : '';
            const alreadyRegistered = await Media.exists({ path, ...(storageEntry ? { storageEntry } : {}) });
            if (alreadyRegistered) {
                return res.status(409).json({ message: 'This file is already in the media library.' });
            }
            const ownsUpload = await claimUploadOwnership({
                publicId: path,
                storageEntry,
                userId: req.user._id,
            });
            if (!ownsUpload) return res.status(403).json(CLAIM_REFUSAL);
            if (storageEntry) req.body.storageEntry = storageEntry;
        }
        return genericController.create(req, res, next);
    } catch (error) {
        return sendError(res, error, 400);
    }
});
router.route('/:id')
    .get(protect, requirePermission('Media', 'view'), genericController.getById)
    .put(protect, requirePermission('Media', 'edit'), (req, res, next) => {
        // Whitelist: identity/file fields change only through the
        // replace flow (which rewrites references); a generic edit
        // may touch title/alt/caption/description/status only, with the
        // no-extension name rule applied.
        const allowed = {};
        for (const key of ['title', 'altText', 'caption', 'description', 'status', 'isActive']) {
            if (req.body && key in req.body) allowed[key] = req.body[key];
        }
        if (allowed.title !== undefined) allowed.title = stripNameExtension(allowed.title);
        if (allowed.altText !== undefined) allowed.altText = stripNameExtension(allowed.altText);
        req.body = allowed;
        return genericController.update(req, res, next);
    })
    .delete(protect, requirePermission('Media', 'delete'), async (req, res) => {
        try {
            const media = await Media.findOne({ _id: req.params.id, ...NOT_DELETED });
            if (!media) return res.status(404).json({ message: 'Not found' });

            // Delete-impact: the media leaves every place it was
            // used (product galleries, category/brand images) and
            // the removals are snapshotted for an exact restore.
            const snapshot = await detachForDelete('media', media);
            if (snapshot) media.set('deletedLinks', snapshot);
            applySoftDelete(Media, media, req.user?._id);
            await media.save();
            res.json({ message: 'Deleted successfully' });
        } catch (error) {
            sendError(res, error, 500);
        }
    });

module.exports = router;
