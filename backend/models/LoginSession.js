const mongoose = require('mongoose');

// One row per customer sign-in, for the account's Login Sessions
// view. Signing out everywhere bumps the user's tokenVersion, which
// kills every token; rows stay as history with revokedAt stamped.
const loginSessionSchema = new mongoose.Schema(
    {
        user: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            required: true,
            index: true,
        },
        userAgent: { type: String, default: '' },
        ip: { type: String, default: '' },
        revokedAt: { type: Date, default: null },
    },
    { timestamps: true },
);

module.exports = mongoose.model('LoginSession', loginSessionSchema);
