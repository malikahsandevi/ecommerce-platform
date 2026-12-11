// Palette sync guard: admin/services/palettes.ts and
// backend/config/palettes.js are two copies of one table and must
// never drift (ids + every hex, both modes).
const fs = require('fs');
const path = require('path');

const extract = (file) => {
    const text = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const ids = [...text.matchAll(/id:\s*['"]([a-z-]+)['"]/g)].map((m) => m[1]);
    const hexes = [...text.matchAll(/#[0-9a-fA-F]{6}/g)].map((m) => m[0].toLowerCase());
    return { ids, hexes };
};

describe('palette tables stay in sync', () => {
    test('admin and backend palettes carry identical ids and hexes', () => {
        const backend = extract(path.join(__dirname, '..', 'config', 'palettes.js'));
        const admin = extract(path.join(__dirname, '..', '..', 'admin', 'services', 'palettes.ts'));
        expect(admin.ids).toEqual(backend.ids);
        expect(admin.hexes).toEqual(backend.hexes);
        expect(backend.ids.length).toBe(7);
    });
});
