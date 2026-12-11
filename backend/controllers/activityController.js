const { ActivityLog, User, Setting } = require('../models');
const { sendError } = require('../utils/apiError');
const { tzMidnightUtc, addDaysToDayKey } = require('../utils/storeTime');
const { wantsPagination, parsePageParams, pageMeta } = require('../utils/listQuery');

// Full Activity history (REPORT B13): every ActivityLog entry, with the
// filters the admin page offers — text search, module, action type,
// staff actor and a date range. The dashboard keeps its own last-10
// query; this endpoint is the searchable history behind it.
//
// Legacy entries predate the actor/module fields on the log, so module,
// resource, reference and person are DERIVED here from what the entry
// does carry (its type, description template and metadata ids) — the
// history page therefore covers old entries too, not just new ones.

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const MODULE_BY_MODEL_HINT = [
    [/^Order /, 'Orders'],
    [/review/i, 'Reviews'],
    [/price updated|^.+ is running low/i, 'Products'],
    [/signed in|two-factor|recovery code/i, 'Users'],
];

const deriveModule = (log) => {
    if (log.module) return log.module;
    const bulk = /^Bulk .+ on ([A-Za-z]+):/.exec(log.description || '');
    if (bulk) return bulk[1];
    if (log.metadata?.orderId) return 'Orders';
    if (log.type === 'REVIEW') return 'Reviews';
    if (log.metadata?.productId) return 'Products';
    for (const [pattern, module] of MODULE_BY_MODEL_HINT) {
        if (pattern.test(log.description || '')) return module;
    }
    if (log.metadata?.customerId) return 'Customers';
    return 'General';
};

const deriveResource = (log, module) => {
    if (log.resource) return log.resource;
    if (log.metadata?.orderId) return 'order';
    if (log.metadata?.productId) return module === 'Reviews' ? 'review' : 'product';
    if (log.metadata?.customerId) return module === 'Users' ? 'user' : 'customer';
    return module.toLowerCase().replace(/s$/, '');
};

const deriveReference = (log) => {
    if (log.resourceId) return String(log.resourceId);
    const orderNumber = /Order (\S+?)(?::|\s)/.exec(log.description || '');
    if (orderNumber) return orderNumber[1];
    const id = log.metadata?.orderId || log.metadata?.productId || log.metadata?.customerId;
    return id ? String(id) : null;
};

const personOf = (user) =>
    user
        ? {
              id: String(user._id),
              name:
                  [user.firstName, user.lastName].filter(Boolean).join(' ').trim() ||
                  user.username ||
                  user.email ||
                  'Staff',
              avatar: user.avatar || null,
          }
        : null;

// @desc    List activity history with search / module / type / actor / date filters
// @route   GET /api/activity?search=&module=&type=&actor=&from=YYYY-MM-DD&to=YYYY-MM-DD
// @access  Staff with Activity view permission (route guard)
const listActivity = async (req, res) => {
    try {
        const search = String(req.query.search || '').trim();
        const moduleFilter = String(req.query.module || '').trim();
        const typeFilter = String(req.query.type || '').trim();
        const actorFilter = String(req.query.actor || '').trim();
        const from = String(req.query.from || '').trim();
        const to = String(req.query.to || '').trim();
        const isDayKey = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && addDaysToDayKey(v, 0) === v;
        if ((from && !isDayKey(from)) || (to && !isDayKey(to)) || (from && to && from > to)) {
            return res.status(400).json({ message: 'A valid from/to date range is required.' });
        }

        const query = {};
        if (typeFilter) query.type = typeFilter;
        if (actorFilter) query.actorId = actorFilter;
        if (search) {
            const rx = new RegExp(escapeRegExp(search), 'i');
            query.$or = [{ description: rx }, { type: rx }, { module: rx }, { resource: rx }, { resourceId: rx }];
        }
        if (from || to) {
            const settingsDoc = await Setting.findOne().sort({ createdAt: 1 }).select('general.timeZone').lean();
            const storeTz = settingsDoc?.general?.timeZone || 'Asia/Karachi';
            query.createdAt = {};
            // Day keys are STORE days (same rule as the dashboard range):
            // [store-midnight of `from`, store-midnight after `to`).
            if (from) query.createdAt.$gte = tzMidnightUtc(from, storeTz);
            if (to) query.createdAt.$lt = tzMidnightUtc(addDaysToDayKey(to, 1), storeTz);
        }

        // Default: one generous batch, paginated client-side by the
        // panel (legacy shape preserved). With `page` asked for, the
        // 1000 cap lifts and the filtered entries are sliced
        // server-side below — module/search filtering is derived
        // (legacy entries carry no module, actor names are resolved),
        // so the slice must happen after that derivation, exactly
        // like the house sendPaginatedList pattern.
        const paginated = wantsPagination(req);
        let logsQuery = ActivityLog.find(query).sort({ createdAt: -1 });
        if (!paginated) logsQuery = logsQuery.limit(1000);
        const logs = await logsQuery.lean();

        // Resolve every referenced person (stored actors + the customer
        // a legacy entry is about) in one batch.
        const personIds = [
            ...new Set(
                logs
                    .flatMap((log) => [log.actorId, log.metadata?.customerId])
                    .filter(Boolean)
                    .map(String),
            ),
        ];
        const people = personIds.length
            ? await User.find({ _id: { $in: personIds } }).select('firstName lastName username email avatar').lean()
            : [];
        const personById = new Map(people.map((u) => [String(u._id), personOf(u)]));

        let entries = logs.map((log) => {
            const module = deriveModule(log);
            const actor = log.actorId ? personById.get(String(log.actorId)) || null : null;
            // The person an entry is ABOUT (dashboard semantics): the
            // customer in metadata, unless that person is the actor.
            const about = log.metadata?.customerId ? personById.get(String(log.metadata.customerId)) || null : null;
            return {
                id: String(log._id),
                type: log.type,
                description: log.description,
                createdAt: log.createdAt,
                module,
                resource: deriveResource(log, module),
                reference: deriveReference(log),
                actor,
                person: about && (!actor || about.id !== actor.id) ? about : actor || about,
            };
        });

        if (moduleFilter) entries = entries.filter((e) => e.module === moduleFilter);
        if (search) {
            const needle = search.toLowerCase();
            entries = entries.filter(
                (e) =>
                    e.description.toLowerCase().includes(needle) ||
                    e.type.toLowerCase().includes(needle) ||
                    e.module.toLowerCase().includes(needle) ||
                    (e.reference || '').toLowerCase().includes(needle) ||
                    (e.actor?.name || '').toLowerCase().includes(needle) ||
                    (e.person?.name || '').toLowerCase().includes(needle),
            );
        }

        // Filter vocabularies from the full (unfiltered-by-module) log so
        // the dropdowns never lose an option while a filter is applied.
        const [moduleRows, typeRows, actorRows] = await Promise.all([
            ActivityLog.distinct('module'),
            ActivityLog.distinct('type'),
            ActivityLog.distinct('actorId'),
        ]);
        const derivedModules = new Set([...moduleRows.filter(Boolean), ...logs.map((l) => deriveModule(l))]);
        // Include modules derivable from the wider log for known types.
        for (const t of typeRows) {
            if (t === 'REVIEW') derivedModules.add('Reviews');
            if (t === 'PURCHASE' || t === 'STATUS_CHANGE') derivedModules.add('Orders');
            if (t === 'PRICE_UPDATE' || t === 'STOCK_ALERT') derivedModules.add('Products');
        }
        const actorUsers = actorRows.filter(Boolean).length
            ? await User.find({ _id: { $in: actorRows.filter(Boolean) } }).select('firstName lastName username email avatar').lean()
            : [];

        const vocabularies = {
            modules: [...derivedModules].sort(),
            types: typeRows.sort(),
            actors: actorUsers.map(personOf).filter(Boolean),
        };
        if (paginated) {
            const { page, pageSize } = parsePageParams(req);
            const start = (page - 1) * pageSize;
            return res.json({
                entries: entries.slice(start, start + pageSize),
                ...pageMeta(entries.length, page, pageSize),
                ...vocabularies,
            });
        }
        res.json({
            entries,
            total: entries.length,
            ...vocabularies,
        });
    } catch (error) {
        sendError(res, error, 500);
    }
};

// deriveModule is exported for the per-user activity summary
// (controllers/userController): one derivation rule for an entry's
// module, wherever the entry is shown.
module.exports = { listActivity, deriveModule };
