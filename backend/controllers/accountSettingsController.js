// Account-settings endpoints for the redesigned customer account
// area: profile stats, notification preferences, saved cards
// (metadata only), login sessions, and self-service account
// deletion (anonymisation — financial records stay, personal data
// is scrubbed, exactly like the staff-side erasure).
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const Order = require('../models/Order');
const Review = require('../models/Review');
const LoginSession = require('../models/LoginSession');
const { NOT_DELETED } = require('../utils/softDelete');
const { sendError } = require('../utils/apiError');
const { logActivity } = require('../utils/activity');
const { getClientIp } = require('../utils/authThrottle');

const recordLoginSession = async (req, user) => {
    try {
        await LoginSession.create({
            user: user._id,
            userAgent: String(req.headers['user-agent'] || '').slice(0, 300),
            ip: getClientIp(req),
        });
    } catch {
        /* session history must never break sign-in */
    }
};

const getAccountStats = async (req, res) => {
    try {
        const user = await User.findById(req.user._id).lean();
        const [totalOrders, reviews] = await Promise.all([
            Order.countDocuments({ user: user._id, ...NOT_DELETED }),
            Review.find({ user: user._id, ...NOT_DELETED }).select('rating').lean(),
        ]);
        const rating =
            reviews.length > 0
                ? Math.round(
                      (reviews.reduce((sum, r) => sum + (r.rating || 0), 0) /
                          reviews.length) *
                          10,
                  ) / 10
                : null;
        const tier =
            totalOrders >= 10
                ? 'Premium Member'
                : totalOrders >= 3
                  ? 'Member'
                  : 'New Member';
        return res.json({
            totalOrders,
            wishlistItems: (user.wishlist || []).length,
            rating,
            reviewCount: reviews.length,
            tier,
            memberSince: user.createdAt,
            passwordChangedAt: user.passwordChangedAt || null,
            twoFactorEnabled: Boolean(user.twoFactorEnabled),
            notificationPrefs: user.notificationPrefs || {
                orderUpdates: true,
                specialOffers: true,
                productUpdates: false,
            },
        });
    } catch (error) {
        return sendError(res, error, 500);
    }
};

const updateNotificationPrefs = async (req, res) => {
    try {
        const prefs = {};
        for (const key of ['orderUpdates', 'specialOffers', 'productUpdates']) {
            if (typeof req.body?.[key] === 'boolean') prefs[key] = req.body[key];
        }
        const user = await User.findById(req.user._id);
        user.notificationPrefs = {
            ...(user.notificationPrefs?.toObject?.() || user.notificationPrefs || {}),
            ...prefs,
        };
        await user.save();
        return res.json({ notificationPrefs: user.notificationPrefs });
    } catch (error) {
        return sendError(res, error, 500);
    }
};

const listSavedCards = async (req, res) => {
    const user = await User.findById(req.user._id).select('savedCards').lean();
    return res.json({ cards: user?.savedCards || [] });
};

const addSavedCard = async (req, res) => {
    try {
        const { brand, last4, expMonth, expYear, holderName } = req.body || {};
        if (!/^\d{4}$/.test(String(last4 || ''))) {
            return res.status(400).json({ message: 'Enter a valid card.' });
        }
        const month = Number(expMonth);
        const year = Number(expYear);
        if (!(month >= 1 && month <= 12) || !(year >= new Date().getFullYear())) {
            return res.status(400).json({ message: 'Enter a valid expiry date.' });
        }
        const user = await User.findById(req.user._id);
        user.savedCards.push({
            brand: String(brand || 'Card').slice(0, 30),
            last4: String(last4),
            expMonth: month,
            expYear: year,
            holderName: String(holderName || '').slice(0, 80),
            isDefault: user.savedCards.length === 0,
        });
        await user.save();
        return res.status(201).json({ cards: user.savedCards });
    } catch (error) {
        return sendError(res, error, 500);
    }
};

const deleteSavedCard = async (req, res) => {
    try {
        const user = await User.findById(req.user._id);
        user.savedCards = user.savedCards.filter(
            (card) => String(card._id) !== String(req.params.id),
        );
        if (
            user.savedCards.length > 0 &&
            !user.savedCards.some((card) => card.isDefault)
        ) {
            user.savedCards[0].isDefault = true;
        }
        await user.save();
        return res.json({ cards: user.savedCards });
    } catch (error) {
        return sendError(res, error, 500);
    }
};

const setDefaultCard = async (req, res) => {
    try {
        const user = await User.findById(req.user._id);
        for (const card of user.savedCards) {
            card.isDefault = String(card._id) === String(req.params.id);
        }
        await user.save();
        return res.json({ cards: user.savedCards });
    } catch (error) {
        return sendError(res, error, 500);
    }
};

const listLoginSessions = async (req, res) => {
    const sessions = await LoginSession.find({ user: req.user._id })
        .sort({ createdAt: -1 })
        .limit(20)
        .lean();
    return res.json({ sessions });
};

const revokeAllSessions = async (req, res) => {
    try {
        await User.updateOne(
            { _id: req.user._id },
            { $inc: { tokenVersion: 1 } },
        );
        await LoginSession.updateMany(
            { user: req.user._id, revokedAt: null },
            { $set: { revokedAt: new Date() } },
        );
        require('../utils/sessionCookie').clearSessionCookie(req, res);
        return res.json({ ok: true });
    } catch (error) {
        return sendError(res, error, 500);
    }
};

const deleteMyAccount = async (req, res) => {
    try {
        const password = String(req.body?.password || '');
        const user = await User.findById(req.user._id).select('+password');
        if (!user || user.role !== 'Customer') {
            return res.status(404).json({ message: 'Account not found.' });
        }
        if (!(await user.comparePassword(password))) {
            return res.status(401).json({ message: 'Password is incorrect.' });
        }
        const openOrders = await Order.countDocuments({
            user: user._id,
            status: { $in: ['pending', 'processing', 'shipped'] },
            ...NOT_DELETED,
        });
        if (openOrders > 0) {
            return res.status(400).json({
                message:
                    'You have orders still in progress. Wait for them to finish, then delete your account.',
            });
        }
        const deadCredential = await bcrypt.hash(
            crypto.randomBytes(32).toString('hex'),
            12,
        );
        await User.updateOne(
            { _id: user._id },
            {
                $set: {
                    firstName: 'Deleted',
                    lastName: 'Customer',
                    email: `deleted-${user._id}@anonymised.invalid`,
                    phone: '',
                    avatar: 'default-avatar.png',
                    addresses: [],
                    wishlist: [],
                    favorites: [],
                    liked: [],
                    cart: [],
                    savedCards: [],
                    welcomeCoupon: null,
                    password: deadCredential,
                    twoFactorEnabled: false,
                    twoFactorSecret: null,
                    twoFactorLastUsedStep: null,
                    twoFactorRecoveryCodes: [],
                    isActive: false,
                    anonymised: true,
                    anonymisedAt: new Date(),
                    anonymisedBy: user._id,
                },
                $inc: { tokenVersion: 1 },
            },
        );
        await LoginSession.updateMany(
            { user: user._id, revokedAt: null },
            { $set: { revokedAt: new Date() } },
        );
        require('../utils/sessionCookie').clearSessionCookie(req, res);
        await logActivity(
            'DELETE',
            'A customer deleted their own account — personal data scrubbed, order financial records retained.',
            {},
            { module: 'Customers', resource: 'account-deletion' },
        );
        return res.json({ ok: true, message: 'Your account has been deleted.' });
    } catch (error) {
        return sendError(res, error, 500);
    }
};

module.exports = {
    recordLoginSession,
    getAccountStats,
    updateNotificationPrefs,
    listSavedCards,
    addSavedCard,
    deleteSavedCard,
    setDefaultCard,
    listLoginSessions,
    revokeAllSessions,
    deleteMyAccount,
};
