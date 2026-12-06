/**
 * API documentation (Phase D).
 *   GET /api/docs      → the OpenAPI 3 spec as JSON (backend/docs/openapi.json,
 *                        generated from docs/API_ROUTES.md — see
 *                        backend/scripts/generate-openapi.js).
 *   GET /api/docs/ui   → a Swagger UI page (assets from the jsDelivr CDN)
 *                        pointed at the JSON above.
 * Mounted in app.js BEFORE the /api database gate: documentation must
 * stay reachable even when the database is down.
 */
const express = require('express');
const path = require('path');

const router = express.Router();
const SPEC_FILE = path.join(__dirname, '..', 'docs', 'openapi.json');

router.get('/', (req, res) => {
    res.sendFile(SPEC_FILE);
});

router.get('/ui', (req, res) => {
    res.type('html').send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Ahsan Mart API — Docs</title>
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui.css" />
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
  <script>
    window.onload = () => {
      window.ui = SwaggerUIBundle({ url: '/api/docs', dom_id: '#swagger-ui' });
    };
  </script>
</body>
</html>`);
});

module.exports = router;
