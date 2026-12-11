const User = require('../models/User');
const Order = require('../models/Order');
const { sendMail } = require('../utils/mailer');
const { cronAuthorized, backupConfigOf, getSettingsDoc } = require('./autoBackupController');
const { logActivity } = require('../utils/activity');

// Abandoned-cart reminders: signed-in customers whose saved cart has
// sat untouched for 24+ hours (and who have not ordered since) get
// ONE reminder email per cart. Runs from the daily cron with the
// same secret as the automatic backup; without email configured the
// mailer simply reports not-sent and nothing is marked, so enabling
// email later starts reminders cleanly.
const STALE_MS = 24 * 60 * 60 * 1000;

const runAbandonedCartReminders = async () => {
    const cutoff = new Date(Date.now() - STALE_MS);
    const candidates = await User.find({
        role: 'Customer',
        'cart.0': { $exists: true },
        cartUpdatedAt: { $lt: cutoff },
        $or: [
            { cartReminderSentAt: null },
            { cartReminderSentAt: { $lt: cutoff } },
        ],
    })
        .populate('cart.product', 'name price slug status deletedAt')
        .limit(100);

    let sent = 0;
    for (const user of candidates) {
        // Ordered since the cart went stale? Then it is not abandoned.
        const orderedSince = await Order.exists({
            user: user._id,
            createdAt: { $gt: user.cartUpdatedAt },
        });
        if (orderedSince) continue;
        const lines = (user.cart || [])
            .filter((line) => line.product && line.product.status === 'published' && !line.product.deletedAt)
            .map(
                (line) =>
                    `- ${line.product.name} x${line.quantity}`,
            );
        if (lines.length === 0) continue;
        const result = await sendMail({
            to: user.email,
            subject: 'You left something in your cart',
            text: [
                `Hi ${user.firstName || 'there'},`,
                '',
                'These items are still waiting in your cart:',
                ...lines,
                '',
                'Complete your order whenever you are ready — your cart is saved.',
            ].join('\n'),
        }).catch(() => null);
        if (result && result.sent !== false) {
            user.cartReminderSentAt = new Date();
            await user.save();
            sent += 1;
        }
    }
    return { candidates: candidates.length, sent };
};

const cronAbandonedCarts = async (req, res) => {
    try {
        const doc = await getSettingsDoc();
        const config = backupConfigOf(doc);
        if (!cronAuthorized(req, config)) {
            return res
                .status(401)
                .json({ status: 'unauthorized', message: 'A valid cron secret is required.' });
        }
        const result = await runAbandonedCartReminders();
        if (result.sent > 0) {
            await logActivity(
                'CREATE',
                `Abandoned-cart reminders sent to ${result.sent} customer(s) (system).`,
                {},
                { module: 'Customers', resource: 'cart-reminder' },
            );
        }
        return res.json({ status: 'done', ...result });
    } catch (error) {
        console.error(`[abandoned-cart] run failed: ${error.message}`);
        return res.json({ status: 'failed', message: 'The reminder run failed.' });
    }
};

module.exports = { cronAbandonedCarts, runAbandonedCartReminders };
