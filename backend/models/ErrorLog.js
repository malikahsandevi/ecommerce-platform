const mongoose = require('mongoose');

// One row per distinct error (grouped by fingerprint), not per
// occurrence — a repeating fault increments `count` and moves
// `lastSeen` instead of flooding the collection. Captured from:
// backend 5xx responses (utils/apiError sendError + the global
// error handler), unhandled process errors, and browser error
// reports from the admin/storefront (POST /api/errors/report).
// Message + stack only — never request bodies, headers or secrets.
const errorLogSchema = new mongoose.Schema({
    fingerprint: { type: String, required: true, unique: true, index: true },
    source: {
        type: String,
        enum: ['backend', 'admin', 'storefront'],
        default: 'backend',
        index: true,
    },
    message: { type: String, required: true, maxlength: 1000 },
    stack: { type: String, maxlength: 8000 },
    route: { type: String, maxlength: 500 },
    method: { type: String, maxlength: 10 },
    status: { type: Number },
    userEmail: { type: String, maxlength: 200 },
    count: { type: Number, default: 1 },
    resolved: { type: Boolean, default: false, index: true },
    firstSeen: { type: Date, default: Date.now },
    lastSeen: { type: Date, default: Date.now, index: true },
});

module.exports = mongoose.model('ErrorLog', errorLogSchema);
