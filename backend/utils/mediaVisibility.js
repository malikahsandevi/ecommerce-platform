// utils/mediaVisibility.js — the ONE place that decides whether a
// media asset is PUBLIC (Cloudinary `upload` delivery type, unsigned,
// CDN-cacheable) or PRIVATE (`authenticated` delivery type, only
// reachable through signed URLs). Owner decision, Phase A (2026-12-05):
//
//   CATALOG imagery is public; SENSITIVE imagery stays private.
//
// Derivation table (first matching row wins):
//
//   #  Context                                                        → visibility
//   ─────────────────────────────────────────────────────────────────────────────
//   1  Explicit override passed by the caller ('public'|'private')  → override
//   2  Usage/field: 'logo' | 'favicon' (store branding, Setting
//      .general.logo / .general.favicon — public-facing by nature)  → public
//   3  Usage/field: 'avatar' | 'profile' | 'returnPhoto' |
//      'customerUpload' | 'invoice' | 'document'                    → private
//   4  Purpose (upload folder key): products | categories | brands  → public
//      Purpose: settings (the settings folder only ever receives
//      the store logo/favicon uploads)                              → public
//      Purpose: profiles                                            → private
//      Purpose: library / unknown                                   → fall through
//   5  Folder path inside the public_id: …/products/…,
//      …/categories/…, …/brands/…, …/settings/…                      → public
//      Folder path: …/profiles/…                                    → private
//   6  entityType: product | category | brand                       → public
//      entityType: user | review | setting | other                  → private
//      (entityType 'setting' is private BY ITSELF: a Media record
//      stamped 'setting' is not necessarily the logo — logo/favicon
//      become public only through rows 2/4/5, i.e. the actual
//      logo/favicon usage or the settings upload context, never by
//      blanket-making 'setting' public.)
//   7  Default (no context at all)                                  → private (safe)
//
// Delivery-type mapping: public → 'upload', private → 'authenticated'.
// The stored canonical URL records the asset's REAL delivery type
// (utils/cloudinaryUrl.js canonicalUrl preserves it), and the response
// signer passes upload-type URLs through unsigned while signing
// authenticated ones — so visibility and delivery type never drift.

const PUBLIC_ENTITY_TYPES = ['product', 'category', 'brand'];
const PUBLIC_PURPOSES = ['products', 'categories', 'brands', 'settings'];
const PRIVATE_PURPOSES = ['profiles'];
const PUBLIC_USAGES = ['logo', 'favicon'];
const PRIVATE_USAGES = ['avatar', 'profile', 'returnphoto', 'customerupload', 'invoice', 'document'];
const PUBLIC_FOLDERS = ['products', 'categories', 'brands', 'settings'];
const PRIVATE_FOLDERS = ['profiles'];

const folderOf = (path) => {
    if (typeof path !== 'string') return '';
    const match = path.match(/ecommerce-media\/([a-z]+)\//);
    return match ? match[1] : '';
};

/**
 * Derive 'public' | 'private' from whatever context the caller has.
 * Accepts { override, visibility, usage, field, purpose, entityType,
 * publicId, path, folder } — every field optional.
 */
function deriveVisibility(context = {}) {
    const override = context.override || context.visibility;
    if (override === 'public' || override === 'private') return override;

    const usage = String(context.usage || context.field || '').toLowerCase();
    if (PUBLIC_USAGES.includes(usage)) return 'public';
    if (PRIVATE_USAGES.includes(usage)) return 'private';

    const purpose = String(context.purpose || '').toLowerCase();
    if (PUBLIC_PURPOSES.includes(purpose)) return 'public';
    if (PRIVATE_PURPOSES.includes(purpose)) return 'private';

    const folder = String(context.folder || '').toLowerCase() || folderOf(context.publicId || context.path);
    if (PUBLIC_FOLDERS.includes(folder)) return 'public';
    if (PRIVATE_FOLDERS.includes(folder)) return 'private';

    if (PUBLIC_ENTITY_TYPES.includes(context.entityType)) return 'public';
    // user / review / setting / other — and no context at all — are private.
    return 'private';
}

/** The entityType a purpose key corresponds to (for Media records). */
function entityTypeForPurpose(purpose) {
    switch (String(purpose || '').toLowerCase()) {
        case 'products': return 'product';
        case 'categories': return 'category';
        case 'brands': return 'brand';
        case 'profiles': return 'user';
        case 'settings': return 'setting';
        default: return undefined;
    }
}

const deliveryTypeForVisibility = (visibility) => (visibility === 'public' ? 'upload' : 'authenticated');
const visibilityForDeliveryType = (deliveryType) => (deliveryType === 'upload' ? 'public' : 'private');

module.exports = {
    deriveVisibility,
    entityTypeForPurpose,
    deliveryTypeForVisibility,
    visibilityForDeliveryType,
};
