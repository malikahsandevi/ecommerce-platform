const crypto = require('crypto');
const ErrorLog = require('../models/ErrorLog');

// Fire-and-forget error capture for the System Errors page. Never
// throws and never blocks the response: a monitoring failure must
// not become a store failure. Identical errors group into one row
// (fingerprint = source + message + first stack frame) with a count.
const fingerprintOf = (source, message, stack) => {
    const frame = String(stack || '')
        .split('\n')
        .find((line) => line.includes(' at ')) || '';
    return crypto
        .createHash('sha256')
        .update(`${source}|${message}|${frame.trim()}`)
        .digest('hex')
        .slice(0, 32);
};

const captureError = (error, context = {}) => {
    try {
        const message = String(error?.message || error || 'Unknown error').slice(0, 1000);
        const stack = String(error?.stack || '').slice(0, 8000);
        const source = ['backend', 'admin', 'storefront'].includes(context.source)
            ? context.source
            : 'backend';
        const fingerprint = fingerprintOf(source, message, stack);
        const now = new Date();
        ErrorLog.findOneAndUpdate(
            { fingerprint },
            {
                $set: {
                    source,
                    message,
                    stack,
                    route: context.route ? String(context.route).slice(0, 500) : undefined,
                    method: context.method ? String(context.method).slice(0, 10) : undefined,
                    status: context.status,
                    userEmail: context.userEmail
                        ? String(context.userEmail).slice(0, 200)
                        : undefined,
                    lastSeen: now,
                    // A resolved error that happens again is unresolved.
                    resolved: false,
                },
                $setOnInsert: { firstSeen: now },
                $inc: { count: 1 },
            },
            { upsert: true },
        ).catch(() => {});
    } catch {
        // Monitoring must never break the store.
    }
};

module.exports = { captureError, fingerprintOf };
