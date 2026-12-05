#!/usr/bin/env node
// scripts/migrate-media-visibility.js — Phase A media public/private split.
//
// WHAT IT DOES
//   For every non-deleted Media record:
//     1. Derives the record's visibility (utils/mediaVisibility.js),
//        with one addition the helper cannot know on its own: an asset
//        actually USED as a product image / category image / brand
//        logo / store logo / favicon is public (usage wins).
//     2. Writes the derived value into the record's `visibility` field.
//     3. For records that should be PUBLIC but whose stored URL is an
//        authenticated-type URL, converts the Cloudinary asset IN
//        PLACE to the `upload` delivery type — via the Upload API
//        rename route with `to_type: 'upload'` and the SAME public_id
//        (Cloudinary's Upload API reference: rename "modifies the
//        public ID (or optionally the delivery type)"; `to_type`
//        accepts upload/private/authenticated). No re-upload needed.
//        The stored URL is rewritten to the upload-type canonical
//        form and every stored reference (product galleries, brand
//        logos, category images, settings logo/favicon) follows.
//        Symmetric safety net: a record that should be PRIVATE but is
//        stored upload-type is re-delivered as authenticated.
//     4. Runs a broken-image check: every public stored URL is fetched
//        expecting HTTP 200; every private stored URL is fetched
//        UNSIGNED expecting HTTP 401.
//
// SAFETY
//   - DRY-RUN BY DEFAULT: nothing changes unless `--apply` is passed.
//   - Idempotent: a record already carrying the right visibility and
//     delivery type is a no-op, so re-running is safe.
//   - Cloudinary credentials come ONLY from the existing credentials
//     resolver (utils/credentials.js → Settings integrations entries,
//     environment as seed/fallback). Nothing secret is ever printed.
//   - The Mongo connection string is read from MONGO_URI / MONGODB_URI
//     in the environment (bootstrap credential, same as config/db.js)
//     and is never printed.
//
// USAGE
//   node scripts/migrate-media-visibility.js            # dry run
//   node scripts/migrate-media-visibility.js --apply    # do it

const mongoose = require('mongoose');

const APPLY = process.argv.includes('--apply');

async function main() {
    const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
    if (!uri) {
        console.error('MONGO_URI (or MONGODB_URI) is not set — cannot connect. Aborting.');
        process.exitCode = 1;
        return;
    }

    // Models/utils are required AFTER env is in place so the
    // credentials snapshot seeds from the environment correctly.
    const { Media, Product, Brand, Category, User, Setting } = require('../models');
    const { NOT_DELETED } = require('../utils/softDelete');
    const {
        parseCloudinaryUrl,
        canonicalUrl,
        signedUrl,
        ensurePublicAsset,
        ensureAuthenticatedAsset,
    } = require('../utils/cloudinaryUrl');
    const { deriveVisibility } = require('../utils/mediaVisibility');
    const {
        refreshCredentials,
        getStorageEntryBySlug,
        getStorageEntryByCloudName,
        getDefaultStorageEntry,
    } = require('../utils/credentials');

    await mongoose.connect(uri);
    await refreshCredentials(true);
    console.log(`[migrate-media-visibility] mode: ${APPLY ? 'APPLY' : 'DRY-RUN (no changes)'}`);

    // ── Public usage set: assets actually used as catalog/storefront
    // imagery are public regardless of their record's entityType (this
    // is how the store logo/favicon — Media entityType 'setting' —
    // correctly become public: by USAGE, not by entity type).
    const assetKey = (p) => `${p.resourceType}:${p.publicId}`;
    const publicKeys = new Set();
    const notePublic = (value) => {
        const parts = parseCloudinaryUrl(value || '');
        if (parts) publicKeys.add(assetKey(parts));
    };
    const [products, brands, categories, setting] = await Promise.all([
        Product.find({ ...NOT_DELETED }).select('image images').lean(),
        Brand.find({ ...NOT_DELETED }).select('logo').lean(),
        Category.find({ ...NOT_DELETED }).select('image').lean(),
        Setting.findOne().sort({ createdAt: 1 }).select('general').lean(),
    ]);
    products.forEach((d) => { notePublic(d.image); (d.images || []).forEach((e) => notePublic(e?.url)); });
    brands.forEach((d) => notePublic(d.logo));
    categories.forEach((d) => notePublic(d.image));
    if (setting?.general) { notePublic(setting.general.logo); notePublic(setting.general.favicon); }

    const entryFor = async (media, parts) => {
        const bySlug = await getStorageEntryBySlug(media.storageEntry);
        if (bySlug) return bySlug;
        const byCloud = parts ? await getStorageEntryByCloudName(parts.cloudName) : null;
        if (byCloud) return byCloud;
        return getDefaultStorageEntry();
    };
    const credsOf = (entry) =>
        entry ? { cloudName: entry.cloudName, apiKey: entry.apiKey, apiSecret: entry.apiSecret } : undefined;

    const rewriteReferences = async (oldUrl, newUrl) => {
        if (!oldUrl || oldUrl === newUrl) return;
        await Product.updateMany({ image: oldUrl }, { $set: { image: newUrl } });
        await Product.updateMany(
            { 'images.url': oldUrl },
            { $set: { 'images.$[byUrl].url': newUrl } },
            { arrayFilters: [{ 'byUrl.url': oldUrl }] },
        );
        await Brand.updateMany({ logo: oldUrl }, { $set: { logo: newUrl } });
        await Category.updateMany({ image: oldUrl }, { $set: { image: newUrl } });
        await User.updateMany({ avatar: oldUrl }, { $set: { avatar: newUrl } });
        const doc = await Setting.findOne().sort({ createdAt: 1 }).select('general');
        if (doc?.general) {
            const fields = {};
            if (doc.general.logo === oldUrl) fields['general.logo'] = newUrl;
            if (doc.general.favicon === oldUrl) fields['general.favicon'] = newUrl;
            if (Object.keys(fields).length) await Setting.updateOne({ _id: doc._id }, { $set: fields });
        }
    };

    const records = await Media.find({ ...NOT_DELETED }).sort({ createdAt: 1 });
    console.log(`[migrate-media-visibility] ${records.length} media record(s) to examine`);
    const results = [];

    for (const media of records) {
        const parts = parseCloudinaryUrl(media.url || '');
        const label = `${media._id} (${media.originalName || media.filename || 'unnamed'})`;
        if (!parts) {
            // Non-Cloudinary (legacy local/external) — visibility is
            // still recorded; there is no delivery type to convert.
            const visibility = deriveVisibility({ entityType: media.entityType, publicId: media.path });
            results.push({ id: media._id, action: 'skip-non-cloudinary', visibility });
            console.log(`  SKIP  ${label} — not a Cloudinary URL; visibility would be '${visibility}'`);
            if (APPLY && media.visibility !== visibility) {
                media.visibility = visibility;
                await media.save();
            }
            continue;
        }

        const visibility = publicKeys.has(assetKey(parts))
            ? 'public'
            : deriveVisibility({ entityType: media.entityType, publicId: media.path || parts.publicId });
        const targetType = visibility === 'public' ? 'upload' : 'authenticated';
        const needsVisibilityWrite = media.visibility !== visibility;
        const needsConversion = parts.deliveryType !== targetType;

        if (!needsVisibilityWrite && !needsConversion) {
            results.push({ id: media._id, action: 'already-correct', visibility });
            console.log(`  OK    ${label} — already ${visibility} (${parts.deliveryType})`);
            continue;
        }

        const action = needsConversion
            ? `convert ${parts.deliveryType} → ${targetType}`
            : `set visibility=${visibility}`;
        if (!APPLY) {
            results.push({ id: media._id, action: `dry-run: ${action}`, visibility });
            console.log(`  PLAN  ${label} — ${action}`);
            continue;
        }

        try {
            const entry = await entryFor(media, parts);
            const creds = credsOf(entry);
            if (needsConversion) {
                if (targetType === 'upload') {
                    await ensurePublicAsset({
                        publicId: parts.publicId,
                        resourceType: parts.resourceType,
                        sourceUrl: signedUrl(media.url),
                        creds,
                    });
                } else {
                    await ensureAuthenticatedAsset({
                        publicId: parts.publicId,
                        resourceType: parts.resourceType,
                        sourceUrl: media.url,
                        creds,
                    });
                }
                const newUrl = canonicalUrl({ ...parts, deliveryType: targetType });
                await rewriteReferences(media.url, newUrl);
                media.url = newUrl;
            }
            media.visibility = visibility;
            await media.save();
            results.push({ id: media._id, action, visibility });
            console.log(`  DONE  ${label} — ${action}`);
        } catch (error) {
            results.push({ id: media._id, action: `FAILED: ${action}`, visibility, error: error.message });
            console.log(`  FAIL  ${label} — ${action}: ${error.message}`);
        }
    }

    // ── Broken-image check ──────────────────────────────────────────
    // Public stored URLs must answer 200 unsigned; private stored
    // URLs must answer 401 unsigned (that 401 IS the protection
    // working). In dry-run mode the check runs against the CURRENT
    // stored URLs, so a record still awaiting conversion reports its
    // pre-migration state — read those lines as "before", not failure
    // of the check itself.
    console.log('[migrate-media-visibility] broken-image check…');
    const checkOne = async (url, expect) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10_000);
        try {
            const res = await fetch(url, { signal: controller.signal, redirect: 'follow' });
            try { await res.body?.cancel(); } catch { /* ignore */ }
            return res.status === expect;
        } catch {
            return false;
        } finally {
            clearTimeout(timer);
        }
    };
    let checkFailures = 0;
    const fresh = await Media.find({ ...NOT_DELETED }).select('url visibility originalName').lean();
    for (const media of fresh) {
        const parts = parseCloudinaryUrl(media.url || '');
        if (!parts) continue;
        const visibility = APPLY ? media.visibility : (results.find((r) => String(r.id) === String(media._id))?.visibility || media.visibility);
        const expect = visibility === 'public' ? 200 : 401;
        const ok = await checkOne(media.url, expect);
        if (!ok) checkFailures += 1;
        console.log(`  CHECK ${ok ? 'PASS' : 'FAIL'} ${media._id} (${media.originalName || ''}) — ${visibility}, unsigned fetch expected ${expect}`);
    }

    const summary = results.reduce((acc, r) => {
        const key = r.action.startsWith('FAILED') ? 'failed' : r.action;
        acc[key] = (acc[key] || 0) + 1;
        return acc;
    }, {});
    console.log('[migrate-media-visibility] summary:', JSON.stringify(summary));
    console.log(`[migrate-media-visibility] broken-image check failures: ${checkFailures}`);
    if (!APPLY) console.log('[migrate-media-visibility] dry run only — re-run with --apply to change anything.');

    await mongoose.disconnect();
    if (summary.failed) process.exitCode = 1;
}

main().catch(async (error) => {
    console.error('[migrate-media-visibility] fatal:', error.message);
    try { await mongoose.disconnect(); } catch { /* ignore */ }
    process.exitCode = 1;
});
