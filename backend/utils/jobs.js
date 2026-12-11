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

// A claimed job's lease: a runner that dies mid-job leaves it
// 'running'; after this long another runner may reclaim it.
const CLAIM_LEASE_MS = 30 * 60 * 1000;

const runDueJobs = async (limit = 20) => {
    let done = 0;
    let failed = 0;
    let retried = 0;
    let processed = 0;
    for (let i = 0; i < limit; i += 1) {
        // ATOMIC CLAIM: one conditional findOneAndUpdate moves a due
        // pending job (or an expired-lease running job) to running
        // under a fresh claim token. Two cron invocations racing can
        // never both claim the same job — the loser's query simply
        // matches the next job or nothing.
        const now = new Date();
        const claimToken = require('crypto').randomBytes(16).toString('hex');
        // eslint-disable-next-line no-await-in-loop
        const job = await Job.findOneAndUpdate(
            {
                runAt: { $lte: now },
                $or: [
                    { status: 'pending' },
                    {
                        status: 'running',
                        $or: [
                            { claimedAt: { $lt: new Date(now.getTime() - CLAIM_LEASE_MS) } },
                            { claimedAt: null },
                        ],
                    },
                ],
            },
            {
                $set: { status: 'running', claimToken, claimedAt: now },
                $inc: { attempts: 1 },
            },
            { sort: { runAt: 1 }, new: true },
        );
        if (!job) break;
        processed += 1;
        let outcome;
        try {
            const handler = handlers[job.type];
            if (!handler) throw new Error(`Unknown job type: ${job.type}`);
            // eslint-disable-next-line no-await-in-loop
            await handler(job.payload || {});
            outcome = {
                status: 'done',
                finishedAt: new Date(),
                lastError: '',
                claimToken: '',
                claimedAt: null,
            };
            done += 1;
        } catch (error) {
            const message = String(error.message || error).slice(0, 500);
            if (job.attempts >= job.maxAttempts) {
                outcome = {
                    status: 'failed',
                    finishedAt: new Date(),
                    lastError: message,
                    claimToken: '',
                    claimedAt: null,
                };
                failed += 1;
            } else {
                outcome = {
                    status: 'pending',
                    runAt: new Date(
                        Date.now() + job.attempts * job.attempts * 5 * 60 * 1000,
                    ),
                    lastError: message,
                    claimToken: '',
                    claimedAt: null,
                };
                retried += 1;
            }
        }
        // Only the claim owner may record the outcome: if the lease
        // expired and another runner reclaimed the job meanwhile,
        // this write matches nothing instead of clobbering theirs.
        // eslint-disable-next-line no-await-in-loop
        await Job.updateOne(
            { _id: job._id, claimToken },
            { $set: outcome },
        );
    }
    return { processed, done, failed, retried };
};

module.exports = { enqueueJob, runDueJobs, handlers, CLAIM_LEASE_MS };
