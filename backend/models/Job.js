const mongoose = require('mongoose');

// Background job queue: work that should happen later or retry on
// failure (delayed emails, reminders, cleanups). The daily cron
// (/api/cron/jobs) runs due jobs; handlers live in utils/jobs.js.
// Failed jobs retry with backoff up to maxAttempts, then stay as
// 'failed' for inspection instead of vanishing.
const jobSchema = new mongoose.Schema(
    {
        type: { type: String, required: true, index: true },
        payload: { type: mongoose.Schema.Types.Mixed, default: {} },
        status: {
            type: String,
            enum: ['pending', 'running', 'done', 'failed'],
            default: 'pending',
            index: true,
        },
        runAt: { type: Date, default: Date.now, index: true },
        attempts: { type: Number, default: 0 },
        maxAttempts: { type: Number, default: 3 },
        lastError: { type: String, default: '' },
        // Atomic-claim lease: the runner that claimed the job stamps
        // a random token + time; only that token may write the
        // outcome, and a 'running' job whose lease expired (the
        // runner died) becomes claimable again.
        claimToken: { type: String, default: '' },
        claimedAt: { type: Date, default: null },
        finishedAt: { type: Date, default: null },
    },
    { timestamps: true },
);

module.exports = mongoose.model('Job', jobSchema);
