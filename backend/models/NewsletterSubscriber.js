const mongoose = require('mongoose');

// Newsletter signups from the storefront band. One row per email;
// re-subscribing an unsubscribed address reactivates it.
const newsletterSubscriberSchema = new mongoose.Schema(
    {
        email: {
            type: String,
            required: true,
            unique: true,
            lowercase: true,
            trim: true,
            index: true,
        },
        source: { type: String, default: 'storefront' },
        active: { type: Boolean, default: true },
    },
    { timestamps: true },
);

module.exports = mongoose.model(
    'NewsletterSubscriber',
    newsletterSubscriberSchema,
);
