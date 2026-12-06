/**
 * generate-openapi.js — builds backend/docs/openapi.json from
 * docs/API_ROUTES.md (the Phase C route inventory, the ground truth).
 *
 * Run from the repo root:  node backend/scripts/generate-openapi.js
 * Re-run it whenever API_ROUTES.md changes; the served spec at
 * GET /api/docs is this generated file.
 */
const fs = require('fs');
const path = require('path');

const routesMd = fs.readFileSync(path.join(__dirname, '..', '..', 'docs', 'API_ROUTES.md'), 'utf8');

const paths = {};
let currentTag = 'general';
let count = 0;

for (const line of routesMd.split('\n')) {
    const heading = line.match(/^###\s+(.*)/);
    if (heading) {
        currentTag = heading[1].replace(/—.*/, '').replace(/\(.*?\)/g, '').trim() || currentTag;
        continue;
    }
    // Table row: | METHOD | `path` or path | Auth | Role | Notes |
    const row = line.match(/^\|\s*(GET|POST|PUT|PATCH|DELETE)(\s*\/\s*(GET|POST|PUT|PATCH|DELETE))?\s*\|\s*`?([^|`]+)`?\s*\|([^|]*)\|([^|]*)\|([^|]*)\|/);
    if (!row) continue;
    const methods = [row[1]];
    if (row[3]) methods.push(row[3]);
    let p = row[4].trim();
    if (!p.startsWith('/')) continue;
    p = p.replace(/:([A-Za-z]+)/g, '{$1}');
    const auth = row[5].trim();
    const notes = row[7].trim();
    for (const m of methods) {
        const method = m.toLowerCase();
        paths[p] = paths[p] || {};
        if (paths[p][method]) continue;
        const params = [...p.matchAll(/\{([A-Za-z]+)\}/g)].map((mm) => ({
            name: mm[1], in: 'path', required: true, schema: { type: 'string' },
        }));
        paths[p][method] = {
            tags: [currentTag],
            summary: notes ? notes.slice(0, 120) : `${m} ${p}`,
            description: notes || undefined,
            parameters: params.length ? params : undefined,
            security: /public/i.test(auth) ? [] : [{ bearerAuth: [] }],
            responses: {
                200: { description: 'Success — JSON body (shape per endpoint; see docs/API.md examples)' },
                400: { description: 'Validation error — { "message": string }' },
                401: { description: 'Missing/invalid token — { "message": string }' },
                403: { description: 'Authenticated but not allowed (role/permission/settings lock)' },
                404: { description: 'Not found — { "message": string }' },
            },
        };
        count += 1;
    }
}

const spec = {
    openapi: '3.0.3',
    info: {
        title: 'Ahsan Mart — E-Commerce Platform API',
        version: '1.0.0',
        description:
            'Backend API for the admin panel and the storefront. Generated from docs/API_ROUTES.md by backend/scripts/generate-openapi.js. ' +
            'Auth: send "Authorization: Bearer <JWT>" (staff token from POST /api/auth/login, customer token from POST /api/storefront/auth/login). ' +
            'All errors are JSON: { "message": string }.',
    },
    servers: [
        { url: 'https://ecommerce-backend-eta-one.vercel.app', description: 'Production' },
        { url: 'http://localhost:5000', description: 'Local (npm run dev in backend/)' },
    ],
    components: {
        securitySchemes: {
            bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
        },
    },
    paths,
};

const out = path.join(__dirname, '..', 'docs', 'openapi.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(spec, null, 2));
console.log(`Wrote ${out} — ${count} operations across ${Object.keys(paths).length} paths`);
