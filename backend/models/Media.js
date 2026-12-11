// models/Media.js
const mongoose = require('mongoose');
const { addCodeSupport } = require('../utils/code');
const { addSoftDeleteSupport } = require('../utils/softDelete');

const mediaSchema = new mongoose.Schema({
  // File Information
  filename: { 
    type: String, 
    required: true 
  },
  originalName: { 
    type: String, 
    required: true 
  },
  url: { 
    type: String, 
    required: true 
  },
  path: { 
    type: String, 
    required: true 
  },
  
  // File Type & Size
  mimeType: { 
    type: String, 
    required: true,
    enum: ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/svg+xml', 'video/mp4', 'video/mov', 'video/quicktime', 'application/pdf', 'application/msword']
  },
  size: { 
    type: Number, 
    required: true 
  },
  extension: { 
    type: String, 
    required: true 
  },
  
  // Dimensions (for images)
  dimensions: {
    width: { type: Number },
    height: { type: Number }
  },
  
  // Storage Type
  storageType: { 
    type: String, 
    enum: ['local', 'cloud', 'gridfs'], 
    default: 'local' 
  },

  // Storage ENTRY this file lives on — the serviceSlug of the Settings
  // integrations entry (e.g. "cloudinary", "cloudinary-2") whose account
  // holds the asset. Empty on records created before per-entry storage:
  // those are read as belonging to the original (first) Cloudinary entry
  // and are backfilled with its slug by the storage stats endpoint.
  storageEntry: {
    type: String,
    default: ''
  },
  
  // GridFS Reference (if using GridFS)
  gridFsFileId: { 
    type: mongoose.Schema.Types.ObjectId 
  },
  
  // Uploaded By
  uploadedBy: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'User',
    required: true 
  },
  
  // Associated Entity
  entityType: { 
    type: String, 
    enum: ['product', 'category', 'brand', 'user', 'review', 'setting', 'other'],
    default: 'other'
  },
  entityId: { 
    type: mongoose.Schema.Types.ObjectId 
  },
  
  // Image Variants (thumbnails, etc.)
  variants: [{
    name: { type: String }, // 'thumbnail', 'medium', 'large'
    url: { type: String },
    path: { type: String },
    width: { type: Number },
    height: { type: Number },
    size: { type: Number }
  }],
  
  // Metadata
  title: { type: String },
  altText: { type: String },
  // The Edit Media panel's Caption field — stored verbatim like the
  // description; records from before it existed simply read ''.
  caption: { type: String, default: '' },
  description: { type: String },
  tags: [{ type: String }],
  
  // Status
  status: {
    type: String,
    enum: ['published', 'draft', 'archived'],
    default: 'published'
  },
  isActive: {
    type: Boolean,
    default: true
  },
  isPublic: { 
    type: Boolean, 
    default: true 
  },

  // Phase A public/private split (utils/mediaVisibility.js): 'public'
  // records are Cloudinary `upload`-type assets served unsigned;
  // 'private' records are `authenticated`-type and only ever served
  // signed. Default 'private' — the SAFE default: a record whose
  // visibility was never derived stays protected, and upload paths
  // set the derived value explicitly. `isPublic` above is legacy and
  // unreliable (it defaulted true for everything); the pre-save hook
  // keeps it in sync with this field, never the other way round.
  visibility: {
    type: String,
    enum: ['public', 'private'],
    default: 'private'
  },
  
  // Usage Count
  usageCount: { 
    type: Number, 
    default: 0 
  },

  // Image optimization outcome — written ONLY by the paths that
  // actually run the optimizer (routes/media.js): 'optimized' means
  // the stored file is a processed version of a larger original
  // (originalSize = the original's bytes; savedPercent = how much
  // smaller the stored file is than that original); 'optimal' means
  // the optimizer ran and the original was already as small as the
  // pipeline could make it, so the original was kept. The
  // original*/converted* facts carry the whole conversion story —
  // what the file WAS (format, size, dimensions) and what it BECAME
  // — so the admin can show "PNG · 4.2 MB · 4000×3000 → WebP ·
  // 380 KB · 2560×1920" instead of a bare percentage. For 'optimal'
  // the original* fields describe the checked file that was kept
  // and converted* stay empty. Absent entirely on records the
  // optimizer never touched — the admin shows no optimization badge
  // for those, never a guessed one. Records optimized before these
  // fields existed simply lack them; the admin shows what is known.
  optimization: {
    type: new mongoose.Schema({
      status: { type: String, enum: ['optimized', 'optimal'], required: true },
      originalSize: { type: Number },
      originalFormat: { type: String },
      originalWidth: { type: Number },
      originalHeight: { type: Number },
      convertedSize: { type: Number },
      convertedFormat: { type: String },
      convertedWidth: { type: Number },
      convertedHeight: { type: Number },
      savedPercent: { type: Number },
      // Encoder quality that produced the converted file (0–1) and
      // where processing ran ('browser' — the Studio/panel pipeline).
      quality: { type: Number },
      method: { type: String },
      at: { type: Date, default: Date.now }
    }, { _id: false }),
    default: undefined
  },

  // Every optimizer run against this record, newest last (capped in
  // routes/media.js). Entries carry the same verified facts as
  // `optimization` above — never client-claimed sizes. Records from
  // before history existed simply have an empty list; the admin
  // shows the latest outcome from `optimization` and invents no
  // past runs.
  optimizationHistory: {
    type: [new mongoose.Schema({
      status: { type: String, enum: ['optimized', 'optimal'], required: true },
      originalSize: { type: Number },
      originalFormat: { type: String },
      originalWidth: { type: Number },
      originalHeight: { type: Number },
      convertedSize: { type: Number },
      convertedFormat: { type: String },
      convertedWidth: { type: Number },
      convertedHeight: { type: Number },
      savedPercent: { type: Number },
      quality: { type: Number },
      method: { type: String },
      at: { type: Date, default: Date.now }
    }, { _id: false })],
    default: undefined
  },
  
  // Timestamps
  createdAt: { 
    type: Date, 
    default: Date.now 
  },
  updatedAt: { 
    type: Date 
  }
}, {
  timestamps: true
});

// Alt text is the file's name when nobody wrote one — an image without
// alt text is useless to screen readers and search, and every uploader
// already gives the file a name, so fall back to it on EVERY create path
// (register, legacy upload, generic create) instead of storing ''.
mediaSchema.pre('save', function () {
  if ((!this.altText || !String(this.altText).trim()) && this.originalName) {
    this.altText = this.originalName;
  }
  // Keep the legacy isPublic flag honest: it mirrors `visibility`.
  if (this.visibility) {
    this.isPublic = this.visibility === 'public';
  }
});

// Indexes for better performance
mediaSchema.index({ uploadedBy: 1 });
mediaSchema.index({ entityType: 1, entityId: 1 });
mediaSchema.index({ mimeType: 1 });
mediaSchema.index({ createdAt: -1 });

// Method to get public URL
mediaSchema.methods.getPublicUrl = function() {
  return this.url;
};

// Method to check if file is image
mediaSchema.methods.isImage = function() {
  return this.mimeType.startsWith('image/');
};

// Method to check if file is video
mediaSchema.methods.isVideo = function() {
  return this.mimeType.startsWith('video/');
};

// Short public code (6 chars, A–Z0–9) — see utils/code.js.
addCodeSupport(mediaSchema);

// Soft delete (Settings → Deleted Items) — see utils/softDelete.js.
addSoftDeleteSupport(mediaSchema);

module.exports = mongoose.model('Media', mediaSchema);