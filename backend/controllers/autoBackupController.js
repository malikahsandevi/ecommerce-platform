const crypto = require('crypto');
const { Setting, BackupSnapshot } = require('../models');
const { buildBackupPayload } = require('./backupController');
const { logActivity } = require('../utils/activity');
const { sendError } = require('../utils/apiError');
const { uploadSnapshotOffsite, destroyOffsiteCopy } = require('../utils/offsiteBackup');

// ── Automatic (scheduled) backups ───────────────────────────────────
// Vercel Cron fires GET /api/backup/cron once a day (backend
// vercel.json, 02:00 UTC). The schedule itself is DYNAMIC — it lives
// in the Settings store (Setting.backup) and the owner controls it
// from Settings → Backup — so the endpoint decides per call:
// disabled → skip; enabled but not due per the configured frequency
// → skip; due → run. A skip creates nothing and records nothing (the
// panel's "last run" is the last ACTUAL attempt).
//
// AUTH: the caller presents `Authorization: Bearer <secret>` —
// Vercel Cron's standard pattern. The secret is generated in
// Settings → Backup and stored in the Settings credential store
// (Setting.backup.cronSecret, shown once at generation); a
// CRON_SECRET backend env var is ALSO accepted when set, so the
// value the owner pastes into the Vercel dashboard works even before
// they regenerate one in the panel. Comparison is timing-safe and
// the check fails CLOSED: no secret configured anywhere → 401.
//
// The run itself reuses the EXACT manual-backup code path
// (buildBackupPayload — same format, same contents) and persists the
// payload as a BackupSnapshot tagged reason 'auto', restorable by
// downloading it and using the normal restore flow. Retention:
// newest 7 automatic snapshots; pre-restore safety snapshots keep
// their own newest-3 rule and are never pruned here.

const AUTO_SNAPSHOT_KEEP = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
// The daily cron tick is 02:00 UTC (backend vercel.json).
const CRON_HOUR_UTC = 2;
// Due-check tolerance: the cron fires at the same time daily, so a
// run exactly one interval after the last success must count as due
// despite clock jitter.
const DUE_TOLERANCE_MS = 60 * 60 * 1000;

const frequencyIntervalMs = (frequency) =>
    frequency === 'weekly' ? 7 * DAY_MS : DAY_MS;

const getSettingsDoc = () => Setting.findOne().sort({ createdAt: 1 });

const backupConfigOf = (doc) => {
    const backup = doc?.backup?.toObject ? doc.backup.toObject() : doc?.backup || {};
    return {
        autoEnabled: Boolean(backup.autoEnabled),
        frequency: backup.frequency === 'weekly' ? 'weekly' : 'daily',
        cronSecret: typeof backup.cronSecret === 'string' ? backup.cronSecret : '',
        lastAutoRun: backup.lastAutoRun || { at: null, status: '', message: '' },
    };
};

/** The next daily 02:00 UTC cron tick at or after `from`. */
const nextCronTick = (from) => {
    const tick = new Date(from);
    tick.setUTCHours(CRON_HOUR_UTC, 0, 0, 0);
    if (tick.getTime() < from.getTime()) tick.setTime(tick.getTime() + DAY_MS);
    return tick;
};

/** When the next automatic backup is expected, or null when the
 *  schedule is disabled / no secret exists yet (cron calls would be
 *  refused, so nothing can run). */
const computeNextRunAt = (config, now = new Date()) => {
    if (!config.autoEnabled || !config.cronSecret) return null;
    const last = config.lastAutoRun;
    if (last?.status === 'success' && last.at) {
        const dueAt = new Date(last.at).getTime() + frequencyIntervalMs(config.frequency) - DUE_TOLERANCE_MS;
        if (dueAt > now.getTime()) return nextCronTick(new Date(dueAt));
    }
    return nextCronTick(now);
};

const timingSafeEqual = (a, b) => {
    const bufA = Buffer.from(String(a));
    const bufB = Buffer.from(String(b));
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
};

/** Whether the request carries the cron secret — the Settings-store
 *  secret (Setting.backup.cronSecret) or the CRON_SECRET env var,
 *  timing-safe, failing CLOSED when neither is configured. Shared by
 *  every scheduled endpoint (the backup cron and the Phase 13
 *  order-expiry sweep ride the same scheduler credential). */
const cronAuthorized = (req, config) => {
    const header = String(req.headers.authorization || '');
    const presented = header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
    const accepted = [config?.cronSecret, process.env.CRON_SECRET || ''].filter(Boolean);
    return Boolean(presented) && accepted.some((secret) => timingSafeEqual(presented, secret));
};

/** Records an actual attempt on the settings doc (best-effort: a
 *  recording failure must never mask the run's own result). */
const recordAutoRun = async (doc, status, message) => {
    if (!doc) return;
    try {
        doc.set('backup.lastAutoRun', { at: new Date(), status, message });
        await doc.save();
    } catch (error) {
        console.error(`[auto-backup] could not record run result: ${error.message}`);
    }
};

/** Prunes automatic snapshots beyond the newest AUTO_SNAPSHOT_KEEP.
 *  Scoped to reason 'auto' — pre-restore safety snapshots are never
 *  touched here. */
const pruneAutoSnapshots = async () => {
    const stale = await BackupSnapshot.find({ reason: 'auto' })
        .sort({ createdAt: -1 })
        .skip(AUTO_SNAPSHOT_KEEP)
        .select('_id offsite')
        .lean();
    if (stale.length > 0) {
        for (const entry of stale) await destroyOffsiteCopy(entry);
        await BackupSnapshot.deleteMany({ _id: { $in: stale.map((entry) => entry._id) } });
    }
};

/** One automatic run through the real backup path. Returns the
 *  created snapshot; throws on failure (the caller records it). */
const runAutomaticBackup = async () => {
    const { payload } = await buildBackupPayload();
    const serialized = JSON.stringify(payload);
    const snapshot = await BackupSnapshot.create({
        createdBy: null,
        reason: 'auto',
        payload: serialized,
        sizeBytes: Buffer.byteLength(serialized),
    });
    // Offsite copy outside MongoDB; failure is recorded, never fatal.
    await uploadSnapshotOffsite(snapshot);
    await pruneAutoSnapshots();
    return snapshot;
};

// GET|POST /api/backup/cron — the scheduled entry point. Auth and
// skip outcomes are honest JSON results; a failed run answers 200
// with status "failed" (never a 500 loop against the scheduler) and
// is recorded on the settings doc for the panel.
const cronBackup = async (req, res) => {
    try {
        const doc = await getSettingsDoc();
        const config = backupConfigOf(doc);

        if (!cronAuthorized(req, config)) {
            return res.status(401).json({ status: 'unauthorized', message: 'A valid cron secret is required.' });
        }

        if (!config.autoEnabled) {
            return res.json({ status: 'skipped', reason: 'disabled', message: 'Automatic backups are disabled in Settings → Backup.' });
        }

        const now = new Date();
        const last = config.lastAutoRun;
        if (last?.status === 'success' && last.at) {
            const dueAt = new Date(last.at).getTime() + frequencyIntervalMs(config.frequency) - DUE_TOLERANCE_MS;
            if (now.getTime() < dueAt) {
                return res.json({
                    status: 'skipped',
                    reason: 'not-due',
                    message: `Next ${config.frequency} backup is not due yet.`,
                    nextRunAt: computeNextRunAt(config, now),
                });
            }
        }

        try {
            const snapshot = await runAutomaticBackup();
            await recordAutoRun(doc, 'success', `Automatic backup saved (${snapshot.sizeBytes} bytes).`);
            await logActivity(
                'CREATE',
                'Automatic backup created by the schedule (system).',
                {},
                { module: 'Settings', resource: 'backup', resourceId: snapshot._id },
            );
            return res.json({
                status: 'created',
                snapshotId: String(snapshot._id),
                sizeBytes: snapshot.sizeBytes,
                createdAt: snapshot.createdAt,
                nextRunAt: computeNextRunAt({ ...config, lastAutoRun: { at: snapshot.createdAt, status: 'success' } }, now),
            });
        } catch (runError) {
            console.error(`[auto-backup] run failed: ${runError.message}`);
            await recordAutoRun(doc, 'failed', String(runError.message || 'Unknown error').slice(0, 300));
            await logActivity(
                'CREATE',
                `Automatic backup FAILED: ${String(runError.message || 'Unknown error').slice(0, 200)}`,
                {},
                { module: 'Settings', resource: 'backup' },
            );
            return res.json({ status: 'failed', message: 'The automatic backup failed; the failure was recorded in Settings → Backup.' });
        }
    } catch (error) {
        // Even an unexpected failure answers honestly instead of a
        // bare 500 the scheduler would hammer against.
        console.error(`[auto-backup] cron endpoint error: ${error.message}`);
        return res.json({ status: 'failed', message: 'The automatic backup could not run.' });
    }
};

// ── Settings → Backup panel endpoints (Super Admin + Settings Lock
// gates live on the routes) ─────────────────────────────────────────

// GET /api/settings/backup/schedule — schedule state for the panel:
// enabled/frequency, whether a cron secret is set (never the value),
// the last actual run, the next expected run, and the stored
// automatic snapshots (metadata only — payloads never list out).
const getBackupSchedule = async (req, res) => {
    try {
        const doc = await getSettingsDoc();
        const config = backupConfigOf(doc);
        const snapshots = await BackupSnapshot.find({ reason: 'auto' })
            .sort({ createdAt: -1 })
            .select('_id createdAt sizeBytes offsite')
            .lean();
        return res.json({
            enabled: config.autoEnabled,
            frequency: config.frequency,
            hasCronSecret: Boolean(config.cronSecret),
            envCronSecretAccepted: Boolean(process.env.CRON_SECRET),
            lastRun: config.lastAutoRun?.at
                ? { at: config.lastAutoRun.at, status: config.lastAutoRun.status || '', message: config.lastAutoRun.message || '' }
                : null,
            nextRunAt: computeNextRunAt(config),
            retention: AUTO_SNAPSHOT_KEEP,
            snapshots: snapshots.map((snapshot) => ({
                id: String(snapshot._id),
                createdAt: snapshot.createdAt,
                sizeBytes: snapshot.sizeBytes,
                // Offsite state only — never the public id itself.
                offsite: snapshot.offsite
                    ? {
                          stored: Boolean(snapshot.offsite.publicId),
                          error: snapshot.offsite.error || undefined,
                          at: snapshot.offsite.at,
                      }
                    : null,
            })),
        });
    } catch (error) {
        return sendError(res, error, 500);
    }
};

// PUT /api/settings/backup/schedule — enable/disable + frequency.
const updateBackupSchedule = async (req, res) => {
    try {
        const { enabled, frequency } = req.body || {};
        if (frequency !== undefined && !['daily', 'weekly'].includes(frequency)) {
            return res.status(400).json({ message: 'Frequency must be "daily" or "weekly".' });
        }
        let doc = await getSettingsDoc();
        if (!doc) doc = await Setting.create({});
        if (enabled !== undefined) doc.set('backup.autoEnabled', Boolean(enabled));
        if (frequency !== undefined) doc.set('backup.frequency', frequency);
        await doc.save();
        return getBackupSchedule(req, res);
    } catch (error) {
        return sendError(res, error, 500);
    }
};

// POST /api/settings/backup/cron-secret — generate (or rotate) the
// cron secret. The value is returned in THIS response only; it is
// never readable again through any endpoint.
const generateCronSecret = async (req, res) => {
    try {
        let doc = await getSettingsDoc();
        if (!doc) doc = await Setting.create({});
        const secret = crypto.randomBytes(32).toString('hex');
        doc.set('backup.cronSecret', secret);
        await doc.save();
        return res.json({
            secret,
            message: 'Cron secret generated. Copy it now — it is shown only once. Set it as the CRON_SECRET environment variable in the backend Vercel project so Vercel Cron can call the backup endpoint.',
        });
    } catch (error) {
        return sendError(res, error, 500);
    }
};

// GET /api/settings/backup/auto/:id — download one automatic
// snapshot as a backup file (restoring it uses the normal restore
// flow). Same gates as the safety-copy download: the payload carries
// the same integration secrets.
const downloadAutoBackup = async (req, res) => {
    try {
        const snapshot = await BackupSnapshot.findOne({ _id: req.params.id, reason: 'auto' }).lean();
        if (!snapshot) {
            return res.status(404).json({ message: 'That automatic backup no longer exists.' });
        }
        const stamp = new Date(snapshot.createdAt).toISOString().slice(0, 16).replace('T', '-').replace(':', '');
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Content-Disposition', `attachment; filename="auto-backup-${stamp}.json"`);
        res.setHeader('Cache-Control', 'no-store');
        return res.send(snapshot.payload);
    } catch (error) {
        return sendError(res, error, 500);
    }
};

module.exports = {
    cronBackup,
    getBackupSchedule,
    updateBackupSchedule,
    generateCronSecret,
    downloadAutoBackup,
    // Exported for the verification suite.
    runAutomaticBackup,
    AUTO_SNAPSHOT_KEEP,
    // Shared with the order-expiry sweep's cron endpoint (Phase 13).
    cronAuthorized,
    backupConfigOf,
    getSettingsDoc,
};
