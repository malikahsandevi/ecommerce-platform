// Server-side pagination for the admin lists (Phase 15 — REPORT B14).
//
// Every config-driven module list (products, categories, brands,
// orders, customers, coupons, reviews, media) used to return its
// ENTIRE live collection and let the panel search / filter / sort /
// paginate in the browser. That is fine at today's size and slow at
// thousands of records, so the list endpoints now answer a real page
// from the server — but ONLY when the caller asks for one:
//
//   wantsPagination(req) — true when the request carries `page`.
//   A request without `page` keeps the legacy bare-array response
//   byte-for-byte, because plenty of callers still need the full set
//   (the panel's own dropdown-option loads, the media picker, the
//   Settings users table, order-form product loads). The panel's list
//   view always sends `page`, so it always gets the envelope:
//
//     { items, total, page, pageSize, summary }
//
// Search / filter / sort semantics are NOT reinvented here: they are
// the panel's own rules, already mirrored server-side for the Data
// Export in utils/exportFilter.js (tokenised AND search over the
// module's config searchFields, dropdown filters with the same bucket
// mappers, by-date range in the store timezone) and
// utils/exportSort.js (the panel's sortable columns; no sort key =
// newest first, the order the table has always shown). Reusing those
// two modules is what keeps the list, its export and its totals in
// agreement — the filtered `total` is the count of exactly the set
// the export of the same criteria would contain.
//
// `summary` is computed over the FULL live set (never the filtered
// page): the panel's stat cards have always counted the whole
// collection (StatsGrid / MediaStats receive the unfiltered rows), so
// the counts ride along here instead — total, per-status counts
// (adapted status, normalised the way StatsGrid normalises), the
// amount sums the cards total up, and the small facets the panel
// derives from the full set today (categories hierarchy split, the
// product Category filter's options, the media types present).
const { adaptRow, applyExportFilters } = require('./exportFilter');
const { sortExportRows } = require('./exportSort');
const { Setting } = require('../models');

// The admin route configs' searchFields, per module — identical to
// the Data Export's SPECS (backend/controllers/exportController.js);
// the panel searches exactly these fields, so the server does too.
const SEARCHABLE_FIELDS = {
    products: ['name', 'sku', 'status', 'code', 'category', 'brand'],
    categories: ['name', 'slug', 'description', 'code'],
    brands: ['name', 'slug', 'website', 'code'],
    coupons: ['code', 'publicId', 'discountType', 'description'],
    orders: ['orderNumber', 'status', 'paymentStatus', 'trackingNumber', 'code', 'user'],
    users: ['firstName', 'lastName', 'email', 'username', 'phone', 'code'],
    reviews: ['title', 'content', 'code', 'product', 'user', 'productName', 'customerName'],
    media: ['originalName', 'filename', 'altText', 'mimeType', 'extension', 'code'],
};

async function storeTimeZone() {
    try {
        const setting = await Setting.findOne()
            .sort({ createdAt: 1 })
            .select('general.timeZone')
            .lean();
        return setting?.general?.timeZone || 'Asia/Karachi';
    } catch {
        return 'Asia/Karachi';
    }
}

const wantsPagination = (req) => req.query.page !== undefined;

/** Page/pageSize for a paginated list request (house bounds: page
 *  defaults to 1, pageSize defaults to 10 and caps at 200). Shared by
 *  sendPaginatedList below and the dedicated returns / activity /
 *  trash lists, which keep their own response shapes and only add
 *  this pagination when `page` is present. */
function parsePageParams(req) {
    const parsedSize = Number.parseInt(req.query.pageSize ?? req.query.limit, 10);
    const pageSize = Number.isFinite(parsedSize)
        ? Math.min(Math.max(parsedSize, 1), 200)
        : 10;
    const parsedPage = Number.parseInt(req.query.page, 10);
    const page = Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : 1;
    return { page, pageSize };
}

/** The additive pagination meta those dedicated lists answer with. */
function pageMeta(total, page, pageSize) {
    return { total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}

// Same criteria parsing as the export (backend/controllers/
// exportController.js parseCriteria): search text, a JSON `filters`
// object, and yyyy-mm-dd `from`/`to` day strings.
function parseCriteria(req) {
    let filters = {};
    if (req.query.filters) {
        try {
            const parsed = JSON.parse(String(req.query.filters));
            if (parsed && typeof parsed === 'object') filters = parsed;
        } catch {
            filters = {};
        }
    }
    const day = /^\d{4}-\d{2}-\d{2}$/;
    return {
        search: req.query.search ? String(req.query.search) : '',
        filters,
        from: day.test(String(req.query.from || '')) ? String(req.query.from) : '',
        to: day.test(String(req.query.to || '')) ? String(req.query.to) : '',
    };
}

// StatsGrid's normaliseStatus: lowercase, whitespace → underscore.
const normaliseStatus = (value) =>
    String(value ?? '').toLowerCase().replace(/\s+/g, '_');

/** Media file-type bucket — page.tsx mediaTypeBucket, verbatim. */
function mediaTypeBucket(row) {
    const mime = String(row.mimeType || row.type || '').toLowerCase();
    if (mime.startsWith('image/')) return 'image';
    if (mime.startsWith('video/')) return 'video';
    if (mime.startsWith('audio/')) return 'audio';
    return 'other';
}

function buildSummary(moduleKey, rows) {
    const byStatus = {};
    const amounts = { price: 0, total: 0, discountValue: 0 };
    rows.forEach((row) => {
        const status = normaliseStatus(row.status);
        byStatus[status] = (byStatus[status] || 0) + 1;
        for (const field of Object.keys(amounts)) {
            const n = Number(row[field]);
            if (Number.isFinite(n)) amounts[field] += n;
        }
    });
    const summary = { total: rows.length, byStatus, amounts };
    if (moduleKey === 'categories') {
        // StatsGrid's hierarchy breakdown: parent presence over the
        // full set (the rows populate the ref; a bare id counts too).
        let main = 0;
        let sub = 0;
        rows.forEach((row) => {
            const parent = row.parent;
            const parentId = !parent
                ? ''
                : typeof parent === 'object'
                  ? String(parent._id || parent.id || '')
                  : String(parent);
            if (parentId) sub += 1;
            else main += 1;
        });
        summary.hierarchy = { main, sub };
    }
    if (moduleKey === 'products') {
        // The Products Category filter's options: the categories
        // actually present among the records, name-sorted — exactly
        // what the panel derived from the loaded rows.
        const nameById = new Map();
        rows.forEach((row) => {
            const category = row.category;
            if (!category || typeof category !== 'object') return;
            const id = String(category._id || category.id || '');
            if (id && !nameById.has(id)) nameById.set(id, String(category.name || '') || id);
        });
        summary.categoryFacets = [...nameById.entries()]
            .map(([value, label]) => ({ value, label }))
            .sort((a, b) => a.label.localeCompare(b.label));
    }
    if (moduleKey === 'media') {
        summary.mediaTypes = [...new Set(rows.map(mediaTypeBucket))];
    }
    return summary;
}

/**
 * Answer a paginated list request. `rows` are the module's full live
 * set in the exact shape its legacy response carries (populated /
 * shaped / counted, codes backfilled) — this helper adapts, filters,
 * sorts and slices, and computes the summary over the full set.
 * moduleKey keys the exportFilter mirrors ('users' for customers);
 * segment keys the exportSort column map ('customers' for users).
 */
async function sendPaginatedList(req, res, { moduleKey, segment, rows, searchableFields }) {
    const timeZone = await storeTimeZone();
    const plain = JSON.parse(JSON.stringify(rows));
    const adapted = plain.map((row) => adaptRow(moduleKey, row));
    const summary = buildSummary(moduleKey, adapted);
    const filtered = applyExportFilters(
        moduleKey,
        adapted,
        parseCriteria(req),
        searchableFields || SEARCHABLE_FIELDS[moduleKey] || [],
        timeZone,
    );
    const ordered = sortExportRows(
        segment,
        filtered,
        req.query.sortKey ? String(req.query.sortKey) : '',
        req.query.sortDir ? String(req.query.sortDir) : '',
    );
    const { page, pageSize } = parsePageParams(req);
    const total = ordered.length;
    const start = (page - 1) * pageSize;
    return res.json({
        items: ordered.slice(start, start + pageSize),
        total,
        page,
        pageSize,
        summary,
    });
}

module.exports = {
    SEARCHABLE_FIELDS,
    wantsPagination,
    parsePageParams,
    pageMeta,
    sendPaginatedList,
};
