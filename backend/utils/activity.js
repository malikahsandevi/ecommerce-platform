const ActivityLog = require('../models/ActivityLog');

// Writes one entry to the dashboard's Recent Activity feed.
//
// This helper NEVER throws: activity logging is a side record of an action
// that already succeeded (an order, a review, a price change), so a logging
// failure must never fail the request that triggered it. Callers can safely
// `await logActivity(...)` or fire-and-forget it.
//
// type must be one of the ActivityLog enum values:
// PURCHASE | PRICE_UPDATE | REVIEW | STOCK_ALERT | STATUS_CHANGE
const logActivity = async (type, description, metadata = {}, extra = {}) => {
    try {
        const doc = { type, description, metadata };
        if (extra.actorId) doc.actorId = extra.actorId;
        if (extra.module) doc.module = extra.module;
        if (extra.resource) doc.resource = extra.resource;
        if (extra.resourceId) doc.resourceId = String(extra.resourceId);
        await ActivityLog.create(doc);
    } catch (error) {
        console.error(`Activity log failed (${type}): ${error.message}`);
    }
};

/** The `extra` fields for an action performed by the signed-in staff
 *  member on `req` (every staff route runs behind `protect`). */
const actorExtra = (req, module, resource, resourceId) => ({
    actorId: req?.user?._id || undefined,
    module,
    resource,
    resourceId,
});

module.exports = { logActivity, actorExtra };
