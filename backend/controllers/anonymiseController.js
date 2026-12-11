// controllers/anonymiseController.js
//
// Customer anonymisation (Phase 14, admin review item B7) — the
// erasure path for a customer who asks for their personal data to be
// removed (privacy / GDPR-style request), built on legal-retention
// practice for a small shop with no separate legal-hold concept:
//
//   SCRUBBED — everything personal: name, email (replaced with a
//   unique non-deliverable placeholder, which also FREES the original
//   address for a fresh registration), username, phone, the saved
//   address book, the avatar (the stored Cloudinary asset is
//   destroyed best-effort, then the reference reset), cart, wishlist,
//   favorites, liked, favorite categories, the welcome-coupon grant,
//   2FA material and any live password-reset token. The password hash
//   is replaced with a hash of random bytes nobody knows, the account
//   is deactivated, and `protect` + both login paths refuse an
//   anonymised record — the account can NEVER sign in again.
//
//   ORDER / RETURN SNAPSHOTS — scrubbed too: an order's shipping and
//   billing address blocks and its customer note are personal data
//   with no separate legal-hold store to move them to, so they are
//   replaced with the anonymised label. What tax/financial law
//   actually needs — amounts, line items, dates, order numbers,
//   statuses, payment records — is untouched, and the order's `user`
//   reference keeps pointing at this (now anonymised) record.
//
//   PRESERVED — orders' financial facts (above); reviews keep their
//   content and rating (product data once approved) while their
//   author resolves through the user reference and therefore reads
//   as the anonymised label everywhere; the ActivityLog audit trail
//   is NOT rewritten (its stored descriptions are history — the actor
//   name resolution shows the anonymised label going forward).
//
// Gating (routes/users.js): Customers DELETE permission (erasure is
// at least as destructive as delete) PLUS the house per-save password
// verification (middleware/settingsLock's sensitive-action gate) —
// the caller's own password rides with the request and nothing runs
// without it. Staff accounts are refused outright, and the action
// cannot run twice. The whole scrub runs inside withTransaction, so
// it commits or vanishes as one unit.
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const Order = require('../models/Order');
const Return = require('../models/Return');
const Review = require('../models/Review');
const { NOT_DELETED } = require('../utils/softDelete');
const { withTransaction } = require('../utils/transactions');
const { logActivity, actorExtra } = require('../utils/activity');
const { sendError } = require('../utils/apiError');
const { parseCloudinaryUrl, destroyAsset } = require('../utils/cloudinaryUrl');
const {
    getStorageEntryByCloudName,
    getDefaultStorageEntry,
} = require('../utils/credentials');

const ANON_FIRST_NAME = 'Deleted';
const ANON_LAST_NAME = 'Customer';
const OPEN_ORDER_STATUSES = ['pending', 'processing', 'shipped'];
const OPEN_RETURN_STATUSES = ['requested', 'approved', 'received'];

// The replacement address written over every order/return snapshot:
// the schema requires each field, and the label makes the erasure
// visible on the face of the record instead of leaving a blank that
// reads like missing data. The country is preserved — tax records
// legitimately need the jurisdiction, and a country alone does not
// identify a person.
const anonymisedAddress = (original) => ({
    street: 'Anonymised',
    city: 'Anonymised',
    state: 'Anonymised',
    zipCode: '00000',
    country: original?.country || 'Pakistan',
});

const loadCustomerTarget = async (req, res) => {
    const target = await User.findOne({ _id: req.params.id, ...NOT_DELETED });
    if (!target) {
        res.status(404).json({ message: 'Customer not found.' });
        return null;
    }
    if (target.role !== 'Customer') {
        res.status(400).json({
            message: 'Only customer accounts can be anonymised. Staff accounts are managed from Settings → Users & Roles.',
        });
        return null;
    }
    if (target.anonymised) {
        res.status(409).json({ message: 'This customer has already been anonymised.' });
        return null;
    }
    return target;
};

// @desc    Counts the confirm dialog warns about (open work that the
//          anonymisation will NOT block — fulfilment of already-placed
//          orders continues against the anonymised record).
// @route   GET /api/users/:id/anonymise-preview
// @access  Staff with Customers delete permission
const getAnonymisePreview = async (req, res) => {
    try {
        const target = await loadCustomerTarget(req, res);
        if (!target) return;
        const [totalOrders, openOrders, openReturns, reviews] = await Promise.all([
            Order.countDocuments({ user: target._id, ...NOT_DELETED }),
            Order.countDocuments({ user: target._id, status: { $in: OPEN_ORDER_STATUSES }, ...NOT_DELETED }),
            Return.countDocuments({ user: target._id, status: { $in: OPEN_RETURN_STATUSES }, ...NOT_DELETED }),
            Review.countDocuments({ user: target._id, ...NOT_DELETED }),
        ]);
        return res.json({ totalOrders, openOrders, openReturns, reviews });
    } catch (error) {
        return sendError(res, error, 500);
    }
};

/** Best-effort destruction of the customer's uploaded avatar asset —
 *  the same resolution the trash permanent-delete uses (the entry
 *  owning the URL's cloud, else the default entry). A failure never
 *  blocks the erasure: the reference is cleared either way and the
 *  orphaned asset is unreachable once nothing points at it. */
const destroyAvatarAsset = async (avatar) => {
    try {
        const parts = parseCloudinaryUrl(avatar || '');
        if (!parts) return;
        const byCloud = await getStorageEntryByCloudName(parts.cloudName);
        const entry = byCloud || (await getDefaultStorageEntry());
        const creds = entry
            ? { cloudName: entry.cloudName, apiKey: entry.apiKey, apiSecret: entry.apiSecret }
            : null;
        await destroyAsset(parts.publicId, 'image', creds);
    } catch {
        /* best effort — see above */
    }
};

// @desc    Anonymise one customer (irreversible — see header)
// @route   POST /api/users/:id/anonymise
// @access  Staff with Customers delete permission + the caller's own
//          password verified for this action (route middleware)
const anonymiseCustomer = async (req, res) => {
    try {
        const target = await loadCustomerTarget(req, res);
        if (!target) return;
        const targetId = target._id;

        // The avatar asset lives outside the database, so its destroy
        // happens before the transaction (best effort — see helper).
        if (target.avatar && target.avatar !== 'default-avatar.png') {
            await destroyAvatarAsset(target.avatar);
        }

        // A password nobody can ever type: the hash of random bytes.
        // Pre-hashed here and written with updateOne, so the model's
        // pre-save hashing hook never sees it.
        const deadCredential = await bcrypt.hash(
            crypto.randomBytes(32).toString('hex'),
            12,
        );
        const now = new Date();
        const anonymisedEmail = `deleted-${targetId}@anonymised.invalid`;
        const anonymisedUsername = `deleted-${String(targetId).slice(-12)}`;

        const result = await withTransaction(async (session) => {
            const opts = session ? { session } : {};
            // Re-verify inside the unit of work: a concurrent
            // anonymise that already committed must not be re-run.
            const fresh = await User.findById(targetId, null, opts);
            if (!fresh || fresh.role !== 'Customer') {
                const err = new Error('Only customer accounts can be anonymised.');
                err.statusCode = 400;
                throw err;
            }
            if (fresh.anonymised) {
                const err = new Error('This customer has already been anonymised.');
                err.statusCode = 409;
                throw err;
            }

            await User.updateOne(
                { _id: targetId },
                {
                    $set: {
                        firstName: ANON_FIRST_NAME,
                        lastName: ANON_LAST_NAME,
                        username: anonymisedUsername,
                        email: anonymisedEmail,
                        phone: '',
                        avatar: 'default-avatar.png',
                        addresses: [],
                        savedCards: [],
                        wishlist: [],
                        favorites: [],
                        liked: [],
                        cart: [],
                        favoriteCategories: [],
                        welcomeCoupon: null,
                        password: deadCredential,
                        twoFactorEnabled: false,
                        twoFactorSecret: null,
                        twoFactorLastUsedStep: null,
                        twoFactorRecoveryCodes: [],
                        passwordResetTokenHash: null,
                        passwordResetExpires: null,
                        isActive: false,
                        isVerified: false,
                        anonymised: true,
                        anonymisedAt: now,
                        anonymisedBy: req.user._id,
                    },
                    $inc: { tokenVersion: 1 },
                },
                opts,
            );

            // Order snapshots: personal fields out, financial facts
            // (amounts, items, dates, numbers, statuses) untouched.
            const orders = await Order.find({ user: targetId }, null, opts).select(
                'shippingAddress billingAddress',
            );
            for (const order of orders) {
                await Order.updateOne(
                    { _id: order._id },
                    {
                        $set: {
                            shippingAddress: anonymisedAddress(order.shippingAddress),
                            billingAddress: anonymisedAddress(order.billingAddress),
                            customerNote: '',
                        },
                    },
                    opts,
                );
            }

            // Returns carry no address snapshot, but the customer's
            // own free-text note is personal data — cleared. Amounts,
            // items, statuses and the staff-written history stay.
            await Return.updateMany({ user: targetId }, { $set: { note: '' } }, opts);

            return { ordersScrubbed: orders.length };
        });

        // The audit entry names NO personal data — not the old name,
        // not the old email: only the record's public code/id and the
        // shape of what happened.
        await User.withCodes(target);
        await logActivity(
            'DELETE',
            `Customer account ${target.code || targetId} anonymised at the customer's erasure request — personal data scrubbed, order financial records retained.`,
            { customerId: String(targetId), ordersScrubbed: result.ordersScrubbed },
            actorExtra(req, 'Customers', 'user', targetId),
        );

        const scrubbed = await User.findById(targetId).select('-password');
        await User.withCodes(scrubbed);
        return res.json({
            message: 'Customer anonymised. Their personal data has been erased and the account can no longer sign in.',
            user: scrubbed,
            ordersScrubbed: result.ordersScrubbed,
        });
    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json({ message: error.message });
        }
        return sendError(res, error, 500);
    }
};

module.exports = { getAnonymisePreview, anonymiseCustomer };
