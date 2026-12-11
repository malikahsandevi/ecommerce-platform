// Product Import (Phase 9) — bulk-create products from a CSV or XLSX
// file so a shop with hundreds of products is not typed in one by one.
//
// Shape of the flow: the admin sends the picked file as base64 JSON
// ({ fileName, dataBase64 }) — parsing happens HERE, server-side, so
// the exact same validation runs whatever produced the file. XLSX is
// read with ExcelJS, the library the export path already uses (no new
// dependency); CSV is read by the small parser below. A { rows: [...] }
// JSON body (objects keyed by the template headers) is also accepted.
//
// Every imported product is built and saved through the Product model
// exactly like a hand-created one: the public 6-char code is generated
// by the model's save hook (imports NEVER set codes), the slug is
// derived from the name, and the gallery is stored in the controller's
// canonical shape ({ url, alt, isMain, … } + the top-level `image`
// mirror of the main URL). Products store image URLs directly — a
// Media record is NOT required for a URL-based gallery entry (the
// product controller's gallery normaliser accepts plain URLs), so an
// imported URL image is stored exactly as a hand-picked URL would be.
//
// Decisions (commercial defaults, all reported per row):
// - Category: by subcategory NAME or SLUG. A MAIN category or an
//   unknown category is a row ERROR — a product is never silently
//   filed under a main (the house Main → Sub → Product rule).
// - Brand: by name or slug. Empty or "None" means no brand (or the
//   brand literally named "None" when the shop has one). An unknown
//   brand is a row ERROR — importing never invents taxonomy.
// - Duplicate SKU (existing product, or earlier in the same file) is
//   a row ERROR ("already exists") — never a silent overwrite. A name
//   whose slug already exists errors the same way.
// - Status: an explicit, valid status column is honoured; absent or
//   blank lands as DRAFT (the safe commercial default).
// - Images: problems are WARNINGS, not errors — an unreachable or
//   malformed image URL is skipped, the row still imports without it.
//   Structural problems (missing/invalid fields) are ERRORS and the
//   row is skipped. Valid rows always import: honest partial success,
//   and total = imported + failed reconciles in every response.
// - Caps: at most 1000 data rows and a 5 MB file; beyond either the
//   whole import is refused with an honest error before any row runs.
const ExcelJS = require('exceljs');
const Product = require('../models/Product');
const Category = require('../models/Category');
const Brand = require('../models/Brand');
const { logActivity, actorExtra } = require('../utils/activity');
const { NOT_DELETED } = require('../utils/softDelete');
const { sendError } = require('../utils/apiError');
const { slugify: createSlug } = require('../utils/slug');

const MAX_ROWS = 1000;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_PRODUCT_IMAGES = 7;
const IMAGE_CHECK_TIMEOUT_MS = 4000;

const TEMPLATE_HEADERS = [
    'name', 'sku', 'description', 'category', 'brand',
    'price', 'comparePrice', 'costPrice', 'stock', 'lowStockThreshold',
    'weight', 'tags', 'images', 'status',
];

const TEMPLATE_EXAMPLE = [
    'Example Wireless Headphones', 'EX-HEAD-001',
    'Comfortable wireless headphones with long battery life.',
    'Example Subcategory', 'Example Brand',
    '49.99', '79.99', '25', '100', '10', '0.5',
    'audio|wireless', 'https://example.com/images/headphones-1.jpg|https://example.com/images/headphones-2.jpg',
    'draft',
];

const VALID_STATUSES = ['published', 'active', 'draft', 'inactive', 'pending_review', 'archived', 'rejected'];

// Header aliases → canonical column. Headers are matched stripped of
// case, spaces and underscores, so "Sale Price" and "sale_price" both
// land on `price`.
const HEADER_ALIASES = {
    name: 'name', productname: 'name',
    sku: 'sku', code: 'sku',
    description: 'description', desc: 'description',
    category: 'category', subcategory: 'category',
    brand: 'brand',
    price: 'price', saleprice: 'price',
    compareprice: 'comparePrice', compareatprice: 'comparePrice',
    costprice: 'costPrice', cost: 'costPrice',
    stock: 'stock', stockquantity: 'stock', quantity: 'stock',
    lowstockthreshold: 'lowStockThreshold', lowstockalert: 'lowStockThreshold',
    weight: 'weight',
    tags: 'tags',
    images: 'images', image: 'images', imageurls: 'images', imageurl: 'images',
    status: 'status',
};

const csvEscape = (value) => {
    const text = String(value ?? '');
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

// Minimal RFC-4180 CSV reader: quoted fields, embedded commas /
// newlines / doubled quotes, CRLF or LF endings.
const parseCsv = (text) => {
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;
    const src = String(text).replace(/^﻿/, '');
    for (let i = 0; i < src.length; i++) {
        const ch = src[i];
        if (inQuotes) {
            if (ch === '"') {
                if (src[i + 1] === '"') { field += '"'; i++; }
                else inQuotes = false;
            } else field += ch;
        } else if (ch === '"') {
            inQuotes = true;
        } else if (ch === ',') {
            row.push(field); field = '';
        } else if (ch === '\n' || ch === '\r') {
            if (ch === '\r' && src[i + 1] === '\n') i++;
            row.push(field); field = '';
            rows.push(row); row = [];
        } else field += ch;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows;
};

const cellText = (value) => {
    if (value === null || value === undefined) return '';
    if (value instanceof Date) return value.toISOString();
    if (typeof value === 'object') {
        // ExcelJS rich text / hyperlink / formula shapes.
        if (typeof value.text === 'string') return value.text;
        if (value.result !== undefined) return cellText(value.result);
        if (Array.isArray(value.richText)) return value.richText.map((p) => p.text || '').join('');
        return '';
    }
    return String(value);
};

// Turns a parsed grid (array of cell arrays, header first) into row
// objects keyed by canonical column names. Blank lines are dropped.
const gridToRows = (grid) => {
    if (!grid.length) return { rows: [], ignoredColumns: [] };
    const headers = grid[0].map((cell) => {
        const key = cellText(cell).toLowerCase().replace(/[\s_]+/g, '');
        return HEADER_ALIASES[key] || null;
    });
    const ignoredColumns = grid[0]
        .filter((cell, i) => cellText(cell).trim() && !headers[i])
        .map((cell) => cellText(cell).trim());
    const rows = [];
    for (let r = 1; r < grid.length; r++) {
        const cells = grid[r] || [];
        if (cells.every((c) => !cellText(c).trim())) continue;
        const obj = {};
        headers.forEach((header, i) => {
            if (header) obj[header] = cellText(cells[i]).trim();
        });
        rows.push(obj);
    }
    return { rows, ignoredColumns };
};

const parseFile = async (fileName, buffer) => {
    const lower = String(fileName || '').toLowerCase();
    if (lower.endsWith('.csv')) {
        return gridToRows(parseCsv(buffer.toString('utf8')));
    }
    if (lower.endsWith('.xlsx')) {
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(buffer);
        const sheet = workbook.worksheets[0];
        if (!sheet) return { rows: [], ignoredColumns: [] };
        const grid = [];
        sheet.eachRow({ includeEmpty: false }, (row) => {
            const cells = [];
            row.eachCell({ includeEmpty: true }, (cell) => cells.push(cell.value));
            grid.push(cells);
        });
        return gridToRows(grid);
    }
    throw new Error('Only .csv and .xlsx files can be imported.');
};

const parseNumber = (raw) => {
    if (raw === undefined || raw === null || String(raw).trim() === '') return null;
    const cleaned = String(raw).replace(/[$,\s]/g, '');
    const num = Number(cleaned);
    return Number.isFinite(num) ? num : NaN;
};

// An image URL counts as usable when it is a well-formed http(s) URL
// AND the host answers. Anything else is a per-image warning.
const checkImageUrl = async (url) => {
    let parsed;
    try {
        parsed = new URL(url);
        if (!['http:', 'https:'].includes(parsed.protocol)) return false;
    } catch {
        return false;
    }
    const host = parsed.hostname.toLowerCase();
    const isPrivateHost = host === 'localhost' || host.endsWith('.local') || /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host === '::1' || /^169\.254\./.test(host);
    if (isPrivateHost) return false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), IMAGE_CHECK_TIMEOUT_MS);
    try {
        const res = await fetch(url, { method: 'GET', signal: controller.signal, redirect: 'follow' });
        // Drain nothing — we only needed the status line.
        if (res.body) res.body.cancel().catch(() => {});
        return res.status >= 200 && res.status < 400;
    } catch {
        return false;
    } finally {
        clearTimeout(timer);
    }
};

// @desc    Download the product import template (CSV)
// @route   GET /api/products/import/template
// @access  Admin (Products create)
const downloadTemplate = async (req, res) => {
    const csv = [TEMPLATE_HEADERS, TEMPLATE_EXAMPLE]
        .map((row) => row.map(csvEscape).join(','))
        .join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="product-import-template.csv"');
    res.send(csv);
};

// @desc    Import products from an uploaded CSV/XLSX file (base64) or JSON rows
// @route   POST /api/products/import
// @access  Admin (Products create)
const importProducts = async (req, res) => {
    try {
        let rows;
        let ignoredColumns = [];
        if (Array.isArray(req.body?.rows)) {
            rows = req.body.rows.map((raw) => {
                const obj = {};
                for (const [key, value] of Object.entries(raw || {})) {
                    const canonical = HEADER_ALIASES[String(key).toLowerCase().replace(/[\s_]+/g, '')];
                    if (canonical) obj[canonical] = cellText(value).trim();
                }
                return obj;
            }).filter((obj) => Object.values(obj).some((v) => v !== ''));
        } else if (req.body?.dataBase64) {
            const buffer = Buffer.from(String(req.body.dataBase64), 'base64');
            if (buffer.length > MAX_FILE_BYTES) {
                return res.status(400).json({ message: 'The file is too large. The maximum size is 5 MB.' });
            }
            ({ rows, ignoredColumns } = await parseFile(req.body.fileName, buffer));
        } else {
            return res.status(400).json({ message: 'Choose a .csv or .xlsx file to import.' });
        }

        if (!rows.length) {
            return res.status(400).json({ message: 'The file has no product rows.' });
        }
        if (rows.length > MAX_ROWS) {
            return res.status(400).json({
                message: `The file has ${rows.length} rows. At most ${MAX_ROWS} products can be imported at once.`,
            });
        }

        // Reference data, loaded once: subcategories resolve by name or
        // slug; mains are remembered so naming one errors honestly.
        const [categories, brands, existing] = await Promise.all([
            Category.find({ ...NOT_DELETED }).select('name slug parent').lean(),
            Brand.find({ ...NOT_DELETED }).select('name slug').lean(),
            Product.find({ ...NOT_DELETED }).select('sku slug previousSlugs').lean(),
        ]);
        const categoryByKey = new Map();
        for (const cat of categories) {
            categoryByKey.set(cat.name.toLowerCase(), cat);
            categoryByKey.set(cat.slug.toLowerCase(), cat);
        }
        const brandByKey = new Map();
        for (const brand of brands) {
            brandByKey.set(brand.name.toLowerCase(), brand);
            brandByKey.set((brand.slug || '').toLowerCase(), brand);
        }
        const existingSkus = new Set(existing.map((p) => String(p.sku).toLowerCase()));
        // Previous slugs are reserved (they still redirect to their
        // product) — an import may not take one either.
        const existingSlugs = new Set(existing.flatMap((p) => [p.slug, ...(p.previousSlugs || [])]));
        const fileSkus = new Set();
        const fileSlugs = new Set();

        const errors = [];
        const warnings = [];
        const imported = [];
        const fail = (row, field, reason) => errors.push({ row, field, reason });
        const warn = (row, field, reason) => warnings.push({ row, field, reason });

        for (let i = 0; i < rows.length; i++) {
            const rowNo = i + 2; // the header is spreadsheet row 1
            const raw = rows[i];
            const rowErrors = [];
            const err = (field, reason) => rowErrors.push({ row: rowNo, field, reason });

            // ── Required text fields ──────────────────────────────
            const name = String(raw.name || '').trim();
            if (!name) err('name', 'Product name is required.');
            else if (name.length > 200) err('name', 'Product name is too long (200 characters maximum).');

            const sku = String(raw.sku || '').trim();
            if (!sku) err('sku', 'SKU is required.');
            else if (existingSkus.has(sku.toLowerCase()) || fileSkus.has(sku.toLowerCase())) {
                err('sku', `A product with SKU "${sku}" already exists.`);
            }

            const description = String(raw.description || '').trim();
            if (!description) err('description', 'Description is required.');
            else if (description.length > 2000) err('description', 'Description is too long (2000 characters maximum).');

            const slug = name ? createSlug(name) : '';
            if (name && slug && (existingSlugs.has(slug) || fileSlugs.has(slug))) {
                err('name', `A product named "${name}" already exists.`);
            }

            // ── Category: subcategories only, by name or slug ─────
            let categoryId = null;
            const categoryRaw = String(raw.category || '').trim();
            if (!categoryRaw) err('category', 'Category is required.');
            else {
                const cat = categoryByKey.get(categoryRaw.toLowerCase());
                if (!cat) err('category', `Category "${categoryRaw}" was not found. Use the name or slug of an existing subcategory.`);
                else if (!cat.parent) err('category', `"${cat.name}" is a main category. Products can only be added to a sub category.`);
                else categoryId = cat._id;
            }

            // ── Brand: by name or slug; unknown is an error ───────
            let brandId = null;
            const brandRaw = String(raw.brand || '').trim();
            if (brandRaw) {
                const brand = brandByKey.get(brandRaw.toLowerCase());
                if (brand) brandId = brand._id;
                else if (brandRaw.toLowerCase() === 'none') brandId = null;
                else err('brand', `Brand "${brandRaw}" was not found. Create the brand first, or leave the brand empty.`);
            }

            // ── Prices ────────────────────────────────────────────
            const price = parseNumber(raw.price);
            if (price === null) err('price', 'Sale price is required.');
            else if (Number.isNaN(price)) err('price', 'Sale price must be a number.');
            else if (price < 0) err('price', 'Sale price cannot be negative.');

            let comparePrice;
            const compareParsed = parseNumber(raw.comparePrice);
            if (compareParsed !== null) {
                if (Number.isNaN(compareParsed) || compareParsed < 0) err('comparePrice', 'Compare-at price must be a number.');
                else if (price !== null && !Number.isNaN(price) && compareParsed <= price) {
                    err('comparePrice', 'Compare-at price must be greater than the sale price.');
                } else comparePrice = compareParsed;
            }

            let costPrice;
            const costParsed = parseNumber(raw.costPrice);
            if (costParsed !== null) {
                if (Number.isNaN(costParsed) || costParsed < 0) err('costPrice', 'Cost price must be a number.');
                else costPrice = costParsed;
            }

            // ── Stock & optional numbers ──────────────────────────
            let stock = 0;
            const stockParsed = parseNumber(raw.stock);
            if (stockParsed !== null) {
                if (Number.isNaN(stockParsed)) err('stock', 'Stock must be a number.');
                else if (!Number.isInteger(stockParsed) || stockParsed < 0) err('stock', 'Stock must be a whole number of 0 or more.');
                else stock = stockParsed;
            }

            let lowStockThreshold = 10;
            const thresholdParsed = parseNumber(raw.lowStockThreshold);
            if (thresholdParsed !== null) {
                if (Number.isNaN(thresholdParsed) || thresholdParsed < 0) err('lowStockThreshold', 'Low stock alert must be a number of 0 or more.');
                else lowStockThreshold = thresholdParsed;
            }

            let weight;
            const weightParsed = parseNumber(raw.weight);
            if (weightParsed !== null) {
                if (Number.isNaN(weightParsed) || weightParsed < 0) err('weight', 'Weight must be a number of 0 or more.');
                else weight = weightParsed;
            }

            // ── Status: honoured when valid, draft otherwise ──────
            let status = 'draft';
            const statusRaw = String(raw.status || '').trim().toLowerCase().replace(/\s+/g, '_');
            if (statusRaw) {
                if (VALID_STATUSES.includes(statusRaw)) status = statusRaw;
                else err('status', `Status "${raw.status}" is not valid. Use published, active or draft.`);
            }

            if (rowErrors.length) {
                errors.push(...rowErrors);
                continue;
            }

            // ── Images: warnings only — the row imports regardless ─
            const imageUrls = String(raw.images || '')
                .split(/[|,]/)
                .map((u) => u.trim())
                .filter(Boolean);
            const usable = [];
            for (const url of imageUrls.slice(0, MAX_PRODUCT_IMAGES)) {
                // eslint-disable-next-line no-await-in-loop
                if (await checkImageUrl(url)) usable.push(url);
                else warn(rowNo, 'images', `Image could not be loaded and was skipped: ${url}`);
            }
            if (imageUrls.length > MAX_PRODUCT_IMAGES) {
                warn(rowNo, 'images', `Only the first ${MAX_PRODUCT_IMAGES} images were kept.`);
            }
            const images = usable.map((url, idx) => ({
                url, alt: '', isMain: idx === 0, altText: '', isPrimary: idx === 0,
            }));

            const tags = String(raw.tags || '')
                .split(/[|,]/)
                .map((tag) => tag.trim())
                .filter(Boolean);

            const product = new Product({
                name,
                slug,
                sku,
                description,
                price,
                ...(comparePrice !== undefined ? { comparePrice } : {}),
                ...(costPrice !== undefined ? { costPrice } : {}),
                stock,
                lowStockThreshold,
                category: categoryId,
                brand: brandId,
                images,
                image: images[0]?.url || '',
                status,
                ...(weight !== undefined ? { weight } : {}),
                tags,
            });

            try {
                // eslint-disable-next-line no-await-in-loop
                const saved = await product.save();
                fileSkus.add(sku.toLowerCase());
                fileSlugs.add(slug);
                imported.push({ row: rowNo, _id: saved._id, code: saved.code, name: saved.name, sku: saved.sku, status: saved.status });
            } catch (saveError) {
                // A uniqueness race the pre-checks could not see still
                // answers as an honest per-row error, never a 500.
                const message = /duplicate|E11000/i.test(saveError.message || '')
                    ? 'A product with this SKU or name already exists.'
                    : 'This row could not be saved.';
                fail(rowNo, 'sku', message);
            }
        }

        const report = {
            total: rows.length,
            imported: imported.length,
            failed: rows.length - imported.length,
            errors,
            warnings,
            products: imported,
            ...(ignoredColumns.length ? { ignoredColumns } : {}),
        };

        await logActivity(
            'BULK_ACTION',
            `Product import: ${report.imported} imported, ${report.failed} failed (${report.total} rows)`,
            {},
            actorExtra(req, 'Products', 'product', undefined),
        );

        res.json(report);
    } catch (error) {
        sendError(res, error, { status: 400, noun: 'import' });
    }
};

module.exports = { downloadTemplate, importProducts, TEMPLATE_HEADERS };
