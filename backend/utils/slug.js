// ── Slugs (owner's pattern, 2026-12-06) ─────────────────────────────
// Every slug-bearing module (Product, Category, Brand) shares ONE
// slug algorithm and ONE uniqueness rule:
//  - the slug auto-generates from the name when none is given;
//  - an explicitly provided slug is normalised and respected;
//  - a collision never fails the save — the slug is suffixed
//    -2, -3, … until it is unique within the model.
// The uniqueness check spans the WHOLE collection, exactly like the
// unique index does; soft-deleted records hold tombstone slugs
// (utils/softDelete), so a trashed record never blocks a real slug.

const slugify = (value) => String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

const uniqueSlug = async (Model, base, excludeId = null) => {
    let candidate = base;
    let suffix = 2;
    // Previous slugs are RESERVED: an old slug still resolves to its
    // record (storefront redirect), so another record taking it would
    // hijack that redirect. A clash is therefore a live slug OR any
    // other record's previousSlugs entry. The record itself is
    // excluded, so it may always reclaim its own old slug.
    const clash = (slug) => Model.exists({
        $or: [{ slug }, { previousSlugs: slug }],
        ...(excludeId ? { _id: { $ne: excludeId } } : {}),
    });
    // eslint-disable-next-line no-await-in-loop
    while (await clash(candidate)) {
        candidate = `${base}-${suffix}`;
        suffix += 1;
    }
    return candidate;
};

/**
 * Resolves the slug a create/update should store: the provided slug
 * (normalised) wins; a missing/empty one is generated from the name;
 * either way the result is made unique within the model. Returns ''
 * only when neither the slug nor the name yields anything usable —
 * the model's required validation then answers as before.
 */
const resolveSlug = async (Model, { slug, name, excludeId = null } = {}) => {
    const base = slugify(slug) || slugify(name);
    if (!base) return '';
    return uniqueSlug(Model, base, excludeId);
};

module.exports = { slugify, uniqueSlug, resolveSlug };
