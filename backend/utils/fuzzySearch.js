// Typo-tolerant catalog search. Exact search stays the fast path;
// when it finds nothing, product names/tags are scored against the
// query tokens with edit distance so "hedphones" still finds
// "Headphones" and "shampo" finds "Shampoo" instead of an empty page.
const editDistance = (a, b) => {
    if (a === b) return 0;
    const rows = a.length + 1;
    const cols = b.length + 1;
    let prev = Array.from({ length: cols }, (_, j) => j);
    for (let i = 1; i < rows; i += 1) {
        const current = [i];
        for (let j = 1; j < cols; j += 1) {
            current[j] = Math.min(
                prev[j] + 1,
                current[j - 1] + 1,
                prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
            );
        }
        prev = current;
    }
    return prev[cols - 1];
};

const wordsOf = (text) =>
    String(text || '')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((word) => word.length > 1);

// Score one product against the query tokens: every token must match
// some word exactly, as a prefix, or within a small edit distance
// (1 for short words, 2 for longer ones). Lower is better; null when
// any token matches nothing.
const fuzzyScore = (product, tokens) => {
    const words = [
        ...wordsOf(product.name),
        ...(product.tags || []).flatMap(wordsOf),
        ...wordsOf(product.brand?.name),
        ...wordsOf(product.category?.name),
    ];
    if (words.length === 0) return null;
    let total = 0;
    for (const token of tokens) {
        let best = Infinity;
        for (const word of words) {
            if (word === token) {
                best = 0;
                break;
            }
            if (word.startsWith(token) || token.startsWith(word)) {
                best = Math.min(best, 1);
                continue;
            }
            const allowed = token.length <= 4 ? 1 : 2;
            if (Math.abs(word.length - token.length) <= allowed) {
                const distance = editDistance(token, word);
                if (distance <= allowed) best = Math.min(best, distance + 1);
            }
        }
        if (best === Infinity) return null;
        total += best;
    }
    return total;
};

const fuzzySearch = (products, query) => {
    const tokens = wordsOf(query);
    if (tokens.length === 0) return [];
    return products
        .map((product) => ({ product, score: fuzzyScore(product, tokens) }))
        .filter((entry) => entry.score !== null)
        .sort((a, b) => a.score - b.score)
        .map((entry) => entry.product);
};

module.exports = { fuzzySearch, fuzzyScore, editDistance };
