const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const {
    Setting,
    RolePermission,
    Product,
    Category,
    Brand,
    Coupon,
    Order,
    User,
    Review,
    Media,
    BackupSnapshot,
    ActivityLog,
    Credential,
    Return,
    NewsletterSubscriber,
    ErrorLog,
    Job,
} = require('../models');
const { uploadSnapshotOffsite } = require('../utils/offsiteBackup');
const { refreshCredentials } = require('../utils/credentials');
const { invalidatePermissionCache } = require('../utils/permissions');
const { logActivity, actorExtra } = require('../utils/activity');
const { sendError } = require('../utils/apiError');
const mongoose = require('mongoose');
const { transactionsSupported, withTransaction } = require('../utils/transactions');

// ── Backup & Recovery (Ahsan's order) ───────────────────────────────
// A backup is ONE downloadable JSON file holding the COMPLETE system
// state: every Settings document (all panels + all integration
// entries with their stored config — settings recovery is impossible
// without them), the role/permission matrix, every business
// collection (products, categories, brands, coupons, orders, users,
// reviews, media, returns, the activity log), the legacy credential
// store, and the stored backup snapshots themselves — so restoring
// the file brings the system back running in exactly the backed-up
// state, even onto an empty database. It is generated on the fly and
// streamed as a download — never persisted on the server (except as
// gated BackupSnapshot payloads), never written to the repo. Both
// endpoints sit behind the route's Super-Admin gate AND the Settings
// Lock per-save password check (routes/settings.js), because the
// file carries integration secrets.
//
// CREDENTIAL COMPLETENESS (owner's order 2026-12-07: "backup me sari
// details hon ke system wapis uski state se run ho"): user records
// travel WITH their credential material — password hash, TOTP
// secret, recovery-code hashes, reset-token hash — selected
// explicitly (all are select:false on the schema) and restored
// verbatim, so an account can sign in after a restore exactly as it
// could at backup time, 2FA included. That makes the file as
// sensitive as the integration secrets it already carried; the gates
// above are what protect it. The ONE deliberate exclusion from the
// file is AuthThrottle: transient lockout counters that self-expire
// within a day — a restored system correctly starts with clean
// throttles rather than resurrecting spent locks.
//
// BACKWARD COMPATIBILITY: files written before returns / activityLog
// / credentials / backupSnapshots joined the format (and before user
// records carried credentials) still restore. A section a file does
// not contain is left untouched and named in the restore result
// (notInBackup); a user record without a password falls back to the
// old transplant behaviour for that record only.
const BACKUP_FORMAT = 'ecommerce-admin-backup';
const BACKUP_VERSION = 1;

// Credential fields stripped ONLY when a record is rebuilt from the
// live database during a legacy-file restore (see
// prepareRestoredUsers) — never from a current backup's own records.
const USER_CREDENTIAL_FIELDS = [
    'password',
    'twoFactorSecret',
    'twoFactorRecoveryCodes',
    'passwordResetTokenHash',
    'passwordResetExpires',
    'twoFactorLastUsedStep',
];

// Collections restored by straight delete-and-reinsert. Users are
// handled separately (below); settings and the permission matrix get
// their own post-steps (credential resolver refresh, permission
// cache invalidation); stored backup snapshots get a merge-replace
// that always keeps the safety snapshot taken by the restore itself.
const PLAIN_COLLECTIONS = [
    ['products', Product],
    ['categories', Category],
    ['brands', Brand],
    ['coupons', Coupon],
    ['orders', Order],
    ['reviews', Review],
    ['media', Media],
];

// Plain collections a backup file may legitimately not contain
// (older files): restored when present, left untouched and reported
// when absent.
const OPTIONAL_PLAIN_COLLECTIONS = [
    ['returns', Return],
    ['activityLog', ActivityLog],
    ['credentials', Credential],
    // Completeness: newsletter subscribers are customer data, error
    // logs are the store's diagnostic history, and pending jobs are
    // work the store still owes. (Deliberately NOT backed up:
    // AuthThrottle counters, StockReservation holds, LoginSession
    // rows and MediaUploadClaim leases — all transient/security
    // state a restored system must start clean from.)
    ['newsletterSubscribers', NewsletterSubscriber],
    ['errorLogs', ErrorLog],
    ['jobs', Job],
];

const REQUIRED_DATA_KEYS = [
    'settings',
    'rolePermissions',
    'products',
    'categories',
    'brands',
    'coupons',
    'orders',
    'users',
    'reviews',
    'media',
];

const OPTIONAL_DATA_KEYS = [
    'returns',
    'activityLog',
    'credentials',
    'backupSnapshots',
    'newsletterSubscribers',
    'errorLogs',
    'jobs',
];

const ALL_DATA_KEYS = [...REQUIRED_DATA_KEYS, ...OPTIONAL_DATA_KEYS];

const stripUserCredentials = (record) => {
    const clean = { ...record };
    for (const field of USER_CREDENTIAL_FIELDS) delete clean[field];
    return clean;
};

/** YYYY-MM-DD-HHmm in the store's timezone, for the file name. */
const fileStampInTimeZone = (date, timeZone) => {
    try {
        const parts = new Intl.DateTimeFormat('en-CA', {
            timeZone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hourCycle: 'h23',
        }).formatToParts(date);
        const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]));
        return `${byType.year}-${byType.month}-${byType.day}-${byType.hour}${byType.minute}`;
    } catch {
        const iso = date.toISOString();
        return `${iso.slice(0, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}`;
    }
};

// Integrity: every new backup carries per-section record counts and
// a SHA-256 checksum of its data section, verified on restore
// BEFORE anything is written — a truncated or hand-edited file
// fails closed instead of half-restoring. Older files without a
// checksum still restore (the structural checks below still run).
const backupChecksum = (data) =>
    crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');
const backupCounts = (data) =>
    Object.fromEntries(
        Object.entries(data)
            .filter(([, value]) => Array.isArray(value))
            .map(([key, value]) => [key, value.length]),
    );
const stampIntegrity = (payload) => {
    payload.counts = backupCounts(payload.data);
    payload.checksum = backupChecksum(payload.data);
    return payload;
};

/** A stored snapshot's payload is itself a backup file. When a
 *  backup embeds the stored snapshots, each embedded payload is
 *  slimmed of its OWN backupSnapshots section — without that, every
 *  generation of snapshots would embed all previous generations and
 *  the file would grow multiplicatively. The slimmed payload still
 *  restores everything else (its missing section is reported as
 *  notInBackup by that restore, per the optional-section rule). */
const slimSnapshotPayload = (serialized) => {
    try {
        const parsed = JSON.parse(serialized);
        if (parsed && isPlainRecord(parsed.data) && 'backupSnapshots' in parsed.data) {
            delete parsed.data.backupSnapshots;
            // The slimmed payload is a different file — restamp its
            // integrity fields so its own restore still verifies.
            if (parsed.checksum || parsed.counts) stampIntegrity(parsed);
            return JSON.stringify(parsed);
        }
    } catch {
        /* an unparseable stored payload rides along verbatim */
    }
    return serialized;
};

/** Assembles the backup payload for the CURRENT database state —
 *  shared by the download endpoint and the pre-restore safety
 *  snapshot (GAP C), so a snapshot is byte-for-byte a backup file.
 *
 *  Atomicity: on a replica set (Atlas / any transactional MongoDB)
 *  every collection is read inside ONE snapshot-read transaction,
 *  so the file is a single consistent instant — never orders from
 *  after a product write but products from before it. On a
 *  standalone server the same reads run sequentially. */
const buildBackupPayload = async () => {
    const readAll = async (session) => {
        const q = (query) => (session ? query.session(session) : query);
        const [
            settings,
            rolePermissions,
            products,
            categories,
            brands,
            coupons,
            orders,
            users,
            reviews,
            media,
            returns,
            activityLog,
            credentials,
            storedSnapshots,
            newsletterSubscribers,
            errorLogs,
            jobs,
        ] = await (async () => {
            const queries = [
            q(Setting.find()).lean(),
            q(RolePermission.find()).lean(),
            q(Product.find()).lean(),
            q(Category.find()).lean(),
            q(Brand.find()).lean(),
            q(Coupon.find()).lean(),
            q(Order.find()).lean(),
            // Credential material is select:false on the schema — opt
            // in explicitly so accounts restore able to sign in (see
            // the CREDENTIAL COMPLETENESS note at the top).
            q(User.find())
                .select('+password +twoFactorSecret +twoFactorRecoveryCodes +passwordResetTokenHash +twoFactorLastUsedStep')
                .lean(),
            q(Review.find()).lean(),
            q(Media.find()).lean(),
            q(Return.find()).lean(),
            q(ActivityLog.find()).lean(),
            q(Credential.find()).lean(),
            q(BackupSnapshot.find()).lean(),
            q(NewsletterSubscriber.find()).lean(),
            q(ErrorLog.find()).lean(),
            q(Job.find()).lean(),
            ];
            // Operations inside one transaction must run sequentially
            // on a replica set (parallel ops in a transaction are a
            // sharded-cluster-only feature); without a session the
            // reads stay parallel.
            if (!session) return Promise.all(queries);
            const results = [];
            for (const query of queries) {
                // eslint-disable-next-line no-await-in-loop
                results.push(await query);
            }
            return results;
        })();
        return {
            settings, rolePermissions, products, categories, brands,
            coupons, orders, users, reviews, media, returns,
            activityLog, credentials, storedSnapshots,
            newsletterSubscribers, errorLogs, jobs,
        };
    };

    let sections;
    if (await transactionsSupported()) {
        const session = await mongoose.startSession();
        try {
            session.startTransaction({ readConcern: { level: 'snapshot' } });
            try {
                sections = await readAll(session);
                await session.commitTransaction();
            } catch (error) {
                await session.abortTransaction().catch(() => {});
                throw error;
            }
        } finally {
            await session.endSession();
        }
    } else {
        sections = await readAll(null);
    }

    const general = sections.settings[0]?.general || {};
    const timeZone = general.timeZone || 'Asia/Karachi';
    const now = new Date();

    const payload = stampIntegrity({
        format: BACKUP_FORMAT,
        version: BACKUP_VERSION,
        createdAt: now.toISOString(),
        storeName: general.storeName || '',
        data: {
            settings: sections.settings,
            rolePermissions: sections.rolePermissions,
            products: sections.products,
            categories: sections.categories,
            brands: sections.brands,
            coupons: sections.coupons,
            orders: sections.orders,
            users: sections.users,
            reviews: sections.reviews,
            media: sections.media,
            returns: sections.returns,
            activityLog: sections.activityLog,
            credentials: sections.credentials,
            newsletterSubscribers: sections.newsletterSubscribers,
            errorLogs: sections.errorLogs,
            jobs: sections.jobs,
            backupSnapshots: sections.storedSnapshots.map((snapshot) => ({
                ...snapshot,
                payload: slimSnapshotPayload(snapshot.payload),
            })),
        },
    });

    return {
        payload,
        filename: `backup-${fileStampInTimeZone(now, timeZone)}.json`,
    };
};

// POST /api/settings/backup — build the file and stream it as a
// download. The payload goes out with res.send, NOT res.json: the
// media-protection response signer hooks res.json only, and a backup
// must carry the STORED (unsigned) asset URLs verbatim, exactly as
// they would be restored.
const createBackup = async (req, res) => {
    try {
        const { payload, filename } = await buildBackupPayload();
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Cache-Control', 'no-store');
        return res.send(JSON.stringify(payload));
    } catch (error) {
        return sendError(res, error, 500);
    }
};

/** How many pre-restore safety snapshots are retained. */
const SAFETY_SNAPSHOT_KEEP = 3;

/** Captures the current state as a server-side safety snapshot
 *  (GAP C). Runs BEFORE the first restore write; a failure here
 *  aborts the restore — restoring without a way back is worse than
 *  not restoring. Older snapshots beyond the keep-limit are pruned. */
const takeSafetySnapshot = async (req) => {
    const { payload } = await buildBackupPayload();
    const serialized = JSON.stringify(payload);
    const snapshot = await BackupSnapshot.create({
        createdBy: req.user?._id || null,
        reason: 'pre-restore',
        payload: serialized,
        sizeBytes: Buffer.byteLength(serialized),
    });
    await uploadSnapshotOffsite(snapshot);
    // Scoped to pre-restore snapshots: automatic backups share this
    // collection (reason 'auto') under their OWN retention rule, and
    // neither rule may prune the other's snapshots.
    const stale = await BackupSnapshot.find({ reason: 'pre-restore' })
        .sort({ createdAt: -1 })
        .skip(SAFETY_SNAPSHOT_KEEP)
        .select('_id')
        .lean();
    if (stale.length > 0) {
        await BackupSnapshot.deleteMany({ _id: { $in: stale.map((entry) => entry._id) } });
    }
    return snapshot;
};

// GET /api/settings/backup/safety — download the newest pre-restore
// safety snapshot as a backup file (restoring it undoes the restore
// it preceded). Same gates as creating a backup: the payload carries
// the same integration secrets.
const downloadSafetyBackup = async (req, res) => {
    try {
        const snapshot = await BackupSnapshot.findOne({ reason: 'pre-restore' }).sort({ createdAt: -1 }).lean();
        if (!snapshot) {
            return res.status(404).json({
                message: 'No safety backup exists yet — one is saved automatically before every restore.',
            });
        }
        const stamp = fileStampInTimeZone(new Date(snapshot.createdAt), 'Asia/Karachi');
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Content-Disposition', `attachment; filename="safety-backup-${stamp}.json"`);
        res.setHeader('Cache-Control', 'no-store');
        return res.send(snapshot.payload);
    } catch (error) {
        return sendError(res, error, 500);
    }
};

const isPlainRecord = (value) =>
    Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** Full structural validation, run BEFORE anything is written: a
 *  malformed or foreign file fails closed and changes nothing. */
const validateBackup = (backup) => {
    if (!isPlainRecord(backup)) return 'The uploaded file is not a backup file.';
    if (backup.format !== BACKUP_FORMAT) {
        return 'The uploaded file is not a backup file for this store.';
    }
    if (backup.version !== BACKUP_VERSION) {
        return `Unsupported backup version: ${String(backup.version ?? 'unknown')}.`;
    }
    if (!isPlainRecord(backup.data)) return 'The backup file is missing its data section.';
    for (const key of REQUIRED_DATA_KEYS) {
        if (!Array.isArray(backup.data[key])) {
            return `The backup file is incomplete: "${key}" is missing or invalid.`;
        }
    }
    // Optional sections (added to the format later): when a file
    // carries one it must be well-formed; when it does not, the
    // restore leaves that part of the store untouched and says so.
    for (const key of ALL_DATA_KEYS) {
        if (backup.data[key] === undefined) continue;
        if (!Array.isArray(backup.data[key])) {
            return `The backup file is incomplete: "${key}" is missing or invalid.`;
        }
        for (const entry of backup.data[key]) {
            if (!isPlainRecord(entry)) {
                return `The backup file is corrupted: "${key}" contains an invalid record.`;
            }
        }
    }
    for (const user of backup.data.users) {
        if (typeof user.email !== 'string' || typeof user.username !== 'string') {
            return 'The backup file is corrupted: a user record is missing its email or username.';
        }
    }
    if (backup.checksum !== undefined) {
        if (typeof backup.checksum !== 'string' || backup.checksum !== backupChecksum(backup.data)) {
            return 'The backup file is corrupted: its checksum does not match its contents. Nothing was restored.';
        }
    }
    if (backup.counts !== undefined) {
        if (!isPlainRecord(backup.counts)) {
            return 'The backup file is corrupted: its record counts are invalid. Nothing was restored.';
        }
        for (const [key, count] of Object.entries(backup.counts)) {
            if (!Array.isArray(backup.data[key]) || backup.data[key].length !== count) {
                return `The backup file is corrupted: the "${key}" record count does not match. Nothing was restored.`;
            }
        }
    }
    return null;
};

/** Business-unique values per collection — the fields a restore
 *  would collide on at insert time. */
const UNIQUE_VALUE_FIELDS = {
    products: ['slug', 'sku', 'code'],
    categories: ['slug', 'code'],
    brands: ['slug', 'code'],
    coupons: ['code', 'publicId'],
    orders: ['orderNumber', 'code'],
    users: ['email', 'username', 'code'],
    credentials: ['key'],
    newsletterSubscribers: ['email'],
    errorLogs: ['fingerprint'],
};

/**
 * Duplicate pre-flight, run BEFORE anything is written. Structural
 * validation alone cannot see that two products in the file share a
 * slug, or that two records carry the same _id — the restore used to
 * discover that at insert time, AFTER earlier collections had
 * already been replaced, leaving the store half-restored. Any
 * duplicate now refuses the whole restore with nothing changed.
 */
const validateDuplicates = (data) => {
    for (const key of ALL_DATA_KEYS) {
        if (!Array.isArray(data[key])) continue;
        const seenIds = new Set();
        for (const entry of data[key]) {
            if (entry._id == null) continue;
            const id = String(entry._id);
            if (seenIds.has(id)) {
                return `The backup file is corrupted: "${key}" contains the same record twice. Nothing was restored.`;
            }
            seenIds.add(id);
        }
        for (const field of UNIQUE_VALUE_FIELDS[key] || []) {
            const seenValues = new Set();
            for (const entry of data[key]) {
                const raw = entry[field];
                if (raw == null || raw === '') continue;
                const value = field === 'email' ? String(raw).toLowerCase() : String(raw);
                if (seenValues.has(value)) {
                    return `The backup file is corrupted: "${key}" contains two records with the same ${field} ("${String(raw)}"). Nothing was restored.`;
                }
                seenValues.add(value);
            }
        }
    }
    return null;
};

const MODEL_BY_KEY = {
    settings: Setting,
    rolePermissions: RolePermission,
    products: Product,
    categories: Category,
    brands: Brand,
    coupons: Coupon,
    orders: Order,
    users: User,
    reviews: Review,
    media: Media,
    returns: Return,
    activityLog: ActivityLog,
    credentials: Credential,
    backupSnapshots: BackupSnapshot,
    newsletterSubscribers: NewsletterSubscriber,
    errorLogs: ErrorLog,
    jobs: Job,
};

/**
 * Schema pre-flight: every record in the file is validated against
 * its model (required fields, types, enums) BEFORE the first write,
 * so a record MongoDB would refuse at insert time refuses the whole
 * restore up front instead of stranding it half-applied. Users are
 * validated as the PREPARED documents (credentials transplanted), in
 * exactly the shape that will be inserted.
 */
const validateAgainstModels = async (data, preparedUserDocs) => {
    for (const key of ALL_DATA_KEYS) {
        const Model = MODEL_BY_KEY[key];
        if (!Model) continue;
        if (key !== 'users' && !Array.isArray(data[key])) continue;
        const docs = key === 'users' ? preparedUserDocs : data[key];
        for (const doc of docs) {
            try {
                // eslint-disable-next-line no-await-in-loop
                await new Model(doc).validate();
            } catch {
                return `The backup file is corrupted: a "${key}" record is missing required data or holds an invalid value. Nothing was restored.`;
            }
        }
    }
    return null;
};

/** Replaces one collection with the file's records (original _ids
 *  ride along, so cross-references between collections stay intact). */
const replaceCollection = async (Model, docs, session = null) => {
    await Model.deleteMany({}, session ? { session } : undefined);
    if (docs.length > 0) {
        await Model.insertMany(docs, { ordered: true, ...(session ? { session } : {}) });
    }
    return docs.length;
};

/** Users: delete-and-reinsert like the rest, WITH their credential
 *  material — a current backup's records carry the password hash,
 *  TOTP secret, recovery-code hashes and reset fields, and they are
 *  restored verbatim so every account can sign in after the restore
 *  exactly as it could at backup time (even onto an empty database,
 *  where there is nothing to transplant from). Records from a LEGACY
 *  file (written before credentials joined the format) carry no
 *  password: those fall back per-record to the old behaviour — an
 *  account matched by email keeps its live credential material
 *  (transplanted from the current database), and an account the file
 *  brings back from deletion gets a random unknown password
 *  (properly hashed) and 2FA off, so an admin must set a new
 *  password before it can sign in. The caller's own account is never
 *  deleted out from under the restore: if it is not in the file it
 *  is kept as-is.
 *
 *  Split in two: prepareRestoredUsers only READS (it assembles the
 *  exact documents that will be inserted, so the restore's
 *  pre-flight can validate them before anything is written);
 *  writeRestoredUsers performs the replacement. */
const prepareRestoredUsers = async (req, backupUsers) => {
    const current = await User.find()
        .select('+password +twoFactorSecret +passwordResetTokenHash +twoFactorRecoveryCodes +twoFactorLastUsedStep')
        .lean();
    const currentByEmail = new Map(
        current.map((user) => [String(user.email || '').toLowerCase(), user]),
    );
    const callerId = String(req.user?._id || '');
    const callerInFile = backupUsers.some(
        (user) => String(user._id || '') === callerId,
    );

    const docs = [];
    let recreated = 0;
    for (const record of backupUsers) {
        // Current-format record: credentials ride in the file and
        // restore verbatim — no live transplant, no random reset.
        if (typeof record.password === 'string' && record.password) {
            docs.push({ ...record });
            continue;
        }
        const doc = stripUserCredentials(record);
        const existing = currentByEmail.get(String(record.email || '').toLowerCase());
        if (existing) {
            doc.password = existing.password;
            doc.twoFactorSecret = existing.twoFactorSecret ?? null;
            // Recovery codes transplant with the rest of the live
            // credential set (GAP B): a restore must never silently
            // resurrect codes the owner burned or kill the set they
            // are holding.
            doc.twoFactorRecoveryCodes = existing.twoFactorRecoveryCodes ?? [];
            doc.twoFactorEnabled = Boolean(existing.twoFactorEnabled);
            doc.passwordResetTokenHash = existing.passwordResetTokenHash ?? null;
            doc.passwordResetExpires = existing.passwordResetExpires ?? null;
            doc.twoFactorLastUsedStep = existing.twoFactorLastUsedStep ?? null;
        } else {
            // Recreated account: a random password nobody knows,
            // stored as a proper bcrypt hash (insertMany runs no
            // pre-save hooks, so the hashing happens here). An admin
            // sets a real password before this account can sign in;
            // mandatory login-time 2FA enrolment applies as usual.
            // eslint-disable-next-line no-await-in-loop
            doc.password = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 12);
            doc.twoFactorSecret = null;
            doc.twoFactorRecoveryCodes = [];
            doc.twoFactorEnabled = false;
            doc.passwordResetTokenHash = null;
            doc.passwordResetExpires = null;
            doc.twoFactorLastUsedStep = null;
            recreated += 1;
        }
        docs.push(doc);
    }

    const keepIds = callerInFile ? [] : [callerId].filter(Boolean);
    return { docs, recreated, keepIds };
};

const writeRestoredUsers = async (prepared, session = null) => {
    const { docs, recreated, keepIds } = prepared;
    await User.deleteMany(
        keepIds.length ? { _id: { $nin: keepIds } } : {},
        session ? { session } : undefined,
    );
    if (docs.length > 0) {
        await User.insertMany(docs, { ordered: true, ...(session ? { session } : {}) });
    }
    return { restored: docs.length, recreated, kept: keepIds.length };
};

// POST /api/settings/backup/restore — validate everything, then
// replace the backed-up data with the file's contents and report a
// per-collection restored-count summary.
const restoreBackup = async (req, res) => {
    try {
        const backup = req.body?.backup;
        const validationError = validateBackup(backup);
        if (validationError) {
            return res.status(400).json({ message: validationError });
        }
        const data = backup.data;

        // FULL pre-flight before the first write: duplicates the
        // insert would collide on, then every record validated
        // against its schema. A file that fails either check changes
        // NOTHING — a restore never strands the store half-restored.
        const duplicateError = validateDuplicates(data);
        if (duplicateError) {
            return res.status(400).json({ message: duplicateError });
        }
        const preparedUsers = await prepareRestoredUsers(req, data.users);
        const schemaError = await validateAgainstModels(data, preparedUsers.docs);
        if (schemaError) {
            return res.status(400).json({ message: schemaError });
        }

        // SAFETY SNAPSHOT (GAP C): the current state is captured
        // server-side BEFORE the first write, in backup-file format,
        // so this restore can itself be undone. If the snapshot
        // cannot be taken, the restore does not run at all.
        let safetySnapshot;
        try {
            safetySnapshot = await takeSafetySnapshot(req);
        } catch (snapshotError) {
            console.error(`[backup] safety snapshot failed, restore aborted: ${snapshotError.message}`);
            return res.status(500).json({
                message: 'The safety backup before this restore could not be saved, so nothing was restored. Try again.',
            });
        }

        // ATOMICITY: every collection replacement runs in ONE
        // transaction when MongoDB supports it (replica set / Atlas)
        // — a crash or failure mid-restore rolls the whole store
        // back instead of stranding it half-restored. Standalone
        // servers run the same sequence sequentially, exactly as
        // before. The safety snapshot above was taken outside the
        // transaction so it survives either outcome.
        // A job that was 'running' when the backup was taken is not
        // running now — restore it as pending with no claim, so the
        // next cron run picks it up instead of waiting out a lease.
        if (Array.isArray(data.jobs)) {
            data.jobs = data.jobs.map((job) => (job.status === 'running'
                ? { ...job, status: 'pending', claimToken: '', claimedAt: null }
                : job));
        }
        const { counts, notInBackup } = await withTransaction(async (session) => {
            const counts = {};
            const notInBackup = [];
            counts.settings = await replaceCollection(Setting, data.settings, session);
            counts.rolePermissions = await replaceCollection(RolePermission, data.rolePermissions, session);
            for (const [key, Model] of PLAIN_COLLECTIONS) {
                // eslint-disable-next-line no-await-in-loop
                counts[key] = await replaceCollection(Model, data[key], session);
            }
            // Optional sections: restored when the file carries them;
            // when it does not (an older file), that part of the store
            // is left exactly as it is and named in the result — a
            // restore must never silently clear data the file never
            // knew about, nor pretend it restored it.
            for (const [key, Model] of OPTIONAL_PLAIN_COLLECTIONS) {
                if (Array.isArray(data[key])) {
                    // eslint-disable-next-line no-await-in-loop
                    counts[key] = await replaceCollection(Model, data[key], session);
                } else {
                    notInBackup.push(key);
                }
            }
            const userResult = await writeRestoredUsers(preparedUsers, session);
            counts.users = userResult.restored;
            counts.usersRecreated = userResult.recreated;
            counts.usersKept = userResult.kept;

            // Stored backup snapshots: replaced by the file's set,
            // EXCEPT the safety snapshot this restore just took — it
            // is the undo path for this very restore and always
            // survives it.
            if (Array.isArray(data.backupSnapshots)) {
                await BackupSnapshot.deleteMany(
                    { _id: { $ne: safetySnapshot._id } },
                    session ? { session } : undefined,
                );
                const snapshotDocs = data.backupSnapshots.filter(
                    (entry) => String(entry._id || '') !== String(safetySnapshot._id),
                );
                if (snapshotDocs.length > 0) {
                    await BackupSnapshot.insertMany(snapshotDocs, {
                        ordered: true,
                        ...(session ? { session } : {}),
                    });
                }
                counts.backupSnapshots = snapshotDocs.length;
            } else {
                notInBackup.push('backupSnapshots');
            }
            return { counts, notInBackup };
        });

        // The restored settings may carry different integration
        // credentials (Cloudinary, the JWT service) and a different
        // permission matrix — refresh both live resolvers on this
        // instance, exactly like a settings save does.
        invalidatePermissionCache();
        await refreshCredentials(true);

        // The restore itself is written to the activity log — AFTER
        // the log collection has been replaced, so the entry survives
        // in the restored state (a restore that left no trace was how
        // a live revert went unnoticed). logActivity never throws, so
        // a logging failure cannot fail a completed restore.
        const restoredTotal = Object.values(counts)
            .filter((value) => typeof value === 'number')
            .reduce((sum, value) => sum + value, 0);
        await logActivity(
            'UPDATE',
            `Backup restored from a file created ${backup.createdAt || 'at an unknown time'} — ${restoredTotal} records restored${notInBackup.length > 0 ? `; not in the file, left unchanged: ${notInBackup.join(', ')}` : ''}.`,
            {},
            actorExtra(req, 'Settings', 'backup'),
        );

        return res.json({
            message: 'Backup restored.',
            counts,
            notInBackup,
            restoredAt: new Date().toISOString(),
            safetyBackup: {
                id: String(safetySnapshot._id),
                createdAt: safetySnapshot.createdAt,
            },
        });
    } catch (error) {
        return sendError(res, error, 500);
    }
};

module.exports = { createBackup, restoreBackup, downloadSafetyBackup, buildBackupPayload };
