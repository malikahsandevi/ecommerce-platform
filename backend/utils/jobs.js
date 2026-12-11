// Background jobs: enqueue now, run when due. Handlers are plain
// async functions keyed by job type; the cron endpoint calls
// runDueJobs(). Retry backoff: 5m, 25m, 2h (attempt² × 5 minutes).
const Job = require('../models/Job');

const handlers = {
    // One abandoned-cart reminder sweep (also on its own cron).
    'abandoned-carts': async () => {
        const { runAbandonedCartReminders } = require('../controllers/abandonedCartController');
        return runAbandonedCartReminders();
    },
    // Send one email later (payload: {to, subject, text}).
    'send-email': async (payload) => {
        const { sendMail } = require('./mailer');
        if (!payload?.to || !payload?.subject) {
            throw new Error('send-email job needs to + subject.');
        }
        return sendMail({
            to: payload.to,
            subject: payload.subject,
            text: payload.text || '',
        });
    },
    // Drop expired cart stock holds (TTL index also does this; the
    // job keeps the collection tidy on quiet stores).
    'cleanup-reservations': async () => {
        const StockReservation = require('../models/StockReservation');
        const result = await StockReservation.deleteMany({
            expiresAt: { $lt: new Date() },
        });
        return { removed: result.deletedCount || 0 };
    },
};

const enqueueJob = async (type, payload = {}, options = {}) => {
    if (!handlers[type]) throw new Error(`Unknown job type: ${type}`);
    return Job.create({
        type,
        payload,
        runAt: options.runAt || new Date(),
        maxAttempts: options.maxAttempts || 3,
    });
};

const runDueJobs = async (limit = 20) => {
    const due = await Job.find({
        status: 'pending',
        runAt: { $lte: new Date() },
    })
        .sort({ runAt: 1 })
        .limit(limit);
    let done = 0;
    let failed = 0;
    let retried = 0;
    for (const job of due) {
        job.status = 'running';
        job.attempts += 1;
        await job.save();
        try {
            await handlers[job.type](job.payload || {});
            job.status = 'done';
            job.finishedAt = new Date();
            job.lastError = '';
            done += 1;
        } catch (error) {
            job.lastError = String(error.message || error).slice(0, 500);
            if (job.attempts >= job.maxAttempts) {
                job.status = 'failed';
                job.finishedAt = new Date();
                failed += 1;
            } else {
                job.status = 'pending';
                job.runAt = new Date(
                    Date.now() + job.attempts * job.attempts * 5 * 60 * 1000,
                );
                retried += 1;
            }
        }
        await job.save();
    }
    return { processed: due.length, done, failed, retried };
};

module.exports = { enqueueJob, runDueJobs, handlers };
