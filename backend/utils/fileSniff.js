// Upload content sniffing: the claimed MIME type in a data URL is
// whatever the client says it is. Before any base64 upload is stored,
// its first bytes must actually BE the claimed image format — an
// executable or script renamed to .jpg is refused here, before it
// reaches storage. (True antivirus scanning needs a scanning service;
// this closes the disguised-file hole with no external dependency.)
const SIGNATURES = [
    { mime: 'image/jpeg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
    {
        mime: 'image/png',
        test: (b) =>
            b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
    },
    {
        mime: 'image/webp',
        test: (b) =>
            b.toString('ascii', 0, 4) === 'RIFF' &&
            b.toString('ascii', 8, 12) === 'WEBP',
    },
    { mime: 'image/gif', test: (b) => b.toString('ascii', 0, 4) === 'GIF8' },
    {
        mime: 'image/avif',
        test: (b) =>
            b.toString('ascii', 4, 8) === 'ftyp' &&
            ['avif', 'avis'].includes(b.toString('ascii', 8, 12)),
    },
];

const sniffImageMime = (buffer) => {
    if (!buffer || buffer.length < 12) return null;
    const match = SIGNATURES.find((signature) => signature.test(buffer));
    return match ? match.mime : null;
};

/** True when the data URL's bytes really are its claimed image type. */
const dataUrlMatchesClaim = (dataUrl) => {
    try {
        const comma = dataUrl.indexOf(',');
        if (comma < 0) return false;
        const claimed = dataUrl.slice(5, dataUrl.indexOf(';')).toLowerCase();
        // Decode only the head — signatures live in the first bytes.
        const head = Buffer.from(dataUrl.slice(comma + 1, comma + 65), 'base64');
        const actual = sniffImageMime(head);
        return actual !== null && actual === claimed;
    } catch {
        return false;
    }
};

module.exports = { sniffImageMime, dataUrlMatchesClaim };
