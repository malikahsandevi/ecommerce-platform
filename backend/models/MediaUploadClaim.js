const mongoose = require('mongoose');

// Ownership claim for a direct-to-Cloudinary upload.
//
// The signed-upload flow used to let ANY staff member with Media
// create register ANY publicId already sitting in the Cloudinary
// account — including an asset another user uploaded (or one that
// predates the library) — creating a record they own over someone
// else's file, whose later delete/replace would destroy the asset.
//
// Now the signature endpoint mints the public_id itself and records
// a claim here (publicId + storage entry + the requesting user).
// Registration (and file replacement) must present a live claim
// owned by the caller, and claiming is atomic + single-use: the
// first registration wins, everyone else is refused. Claims expire
// so an abandoned upload cannot be registered days later.
const mediaUploadClaimSchema = new mongoose.Schema(
    {
        publicId: { type: String, required: true },
        storageEntry: { type: String, default: '' },
        uploadedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            required: true,
        },
        expiresAt: { type: Date, required: true },
        claimedAt: { type: Date, default: null },
    },
    { timestamps: true },
);

mediaUploadClaimSchema.index({ publicId: 1, storageEntry: 1 }, { unique: true });
mediaUploadClaimSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('MediaUploadClaim', mediaUploadClaimSchema);
