// utils/variants.js — the one place that knows the variant contract
// (DESIGN: ~/workspace/fixcheck/variants/DESIGN.md).
//
// A product opts into variants with TWO arrays:
//   variants:     option groups [{ name, options: [..] }] — the choices.
//   variantItems: combinations  [{ label, selections: [{name, option}],
//                                  sku, price, stock }] — the sellable
//                 units; each carries an ABSOLUTE price and its own stock.
// A combination's identity is its LABEL — "Size: M, Color: Red" — built
// from the groups in order. The cart, the order snapshot and the invoice
// all already speak that string, so it is the key everywhere.
//
// When variantItems is non-empty the product's own price/stock are
// DERIVED mirrors (price = cheapest combination, stock = sum), kept in
// sync here so every surface that reads them stays truthful.

const buildLabel = (selections) =>
    (selections || []).map((s) => `${s.name}: ${s.option}`).join(', ');

const slugPart = (value) =>
    String(value || '')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '')
        .slice(0, 12) || 'X';

/**
 * Validates and canonicalises the variant payload of a product write.
 * Returns { variants, variantItems } in stored shape, or throws an
 * Error with a main-point message (the product controller's sendError
 * passes it through as the toast). An empty/absent payload is a simple
 * product: both arrays empty. `baseSku` seeds generated SKUs.
 */
const normalizeVariantData = (data, baseSku) => {
    const groupsIn = Array.isArray(data.variants) ? data.variants : [];
    const itemsIn = Array.isArray(data.variantItems) ? data.variantItems : [];

    const groups = groupsIn
        .map((group) => ({
            name: String(group?.name || '').trim(),
            options: [...new Set((Array.isArray(group?.options) ? group.options : [])
                .map((option) => String(option || '').trim()).filter(Boolean))],
        }))
        .filter((group) => group.name && group.options.length);

    if (!itemsIn.length) {
        // Groups without combinations are not sellable variants (the
        // vestigial pre-phase-10 shape) — a simple product.
        return { variants: [], variantItems: [] };
    }
    if (!groups.length) {
        throw new Error('Variant combinations need at least one option group (e.g. Size).');
    }
    const groupNames = groups.map((g) => g.name);
    if (new Set(groupNames).size !== groupNames.length) {
        throw new Error('Variant option group names must be unique.');
    }

    const seenLabels = new Set();
    const seenSkus = new Set();
    const variantItems = itemsIn.map((item) => {
        const selectionsIn = Array.isArray(item?.selections) ? item.selections : [];
        const selections = groups.map((group) => {
            const found = selectionsIn.find((s) => String(s?.name || '').trim() === group.name);
            const option = String(found?.option || '').trim();
            if (!group.options.includes(option)) {
                throw new Error(`Each variant must pick one ${group.name} option.`);
            }
            return { name: group.name, option };
        });
        const label = buildLabel(selections);
        if (seenLabels.has(label)) throw new Error(`Duplicate variant: ${label}.`);
        seenLabels.add(label);

        const price = Number(item?.price);
        if (!Number.isFinite(price) || price < 0) {
            throw new Error(`Variant ${label} needs a price of 0 or more.`);
        }
        const stock = Number(item?.stock);
        if (!Number.isFinite(stock) || stock < 0 || Math.floor(stock) !== stock) {
            throw new Error(`Variant ${label} needs a whole-number stock of 0 or more.`);
        }
        let sku = String(item?.sku || '').trim();
        if (!sku) {
            sku = `${baseSku || 'ITEM'}-${selections.map((s) => slugPart(s.option)).join('-')}`;
        }
        if (seenSkus.has(sku.toLowerCase())) {
            throw new Error(`Variant SKUs must be unique — "${sku}" is used twice.`);
        }
        seenSkus.add(sku.toLowerCase());
        return { label, selections, sku, price, stock };
    });

    return { variants: groups, variantItems };
};

/** Derived mirrors for a variant product (decision 4). */
const derivePriceStock = (variantItems) => ({
    price: Math.min(...variantItems.map((item) => Number(item.price) || 0)),
    stock: variantItems.reduce((sum, item) => sum + (Number(item.stock) || 0), 0),
});

const hasVariants = (product) =>
    Array.isArray(product?.variantItems) && product.variantItems.length > 0;

/** The combination a label names on this product, or null. */
const findVariant = (product, label) => {
    if (!label || !hasVariants(product)) return null;
    return product.variantItems.find((item) => item.label === String(label).trim()) || null;
};

/**
 * Aggregation-pipeline update that moves ONE combination's stock by
 * `delta` and recomputes BOTH mirrors from the combinations in the
 * same atomic write — the mirror can never drift from the variants,
 * even if it was already diverged before the write.
 */
const variantStockPipeline = (label, delta) => [
    {
        $set: {
            variantItems: {
                $map: {
                    input: '$variantItems',
                    as: 'v',
                    in: {
                        $mergeObjects: [
                            '$$v',
                            {
                                stock: {
                                    $cond: [
                                        { $eq: ['$$v.label', label] },
                                        { $add: ['$$v.stock', delta] },
                                        '$$v.stock',
                                    ],
                                },
                            },
                        ],
                    },
                },
            },
        },
    },
    {
        $set: {
            stock: { $sum: '$variantItems.stock' },
            price: { $min: '$variantItems.price' },
        },
    },
];

/** Pipeline update that only recomputes the mirrors (self-heal). */
const mirrorRecomputePipeline = () => [
    {
        $set: {
            stock: { $sum: '$variantItems.stock' },
            price: { $min: '$variantItems.price' },
        },
    },
];

module.exports = {
    buildLabel,
    normalizeVariantData,
    derivePriceStock,
    hasVariants,
    findVariant,
    variantStockPipeline,
    mirrorRecomputePipeline,
};
