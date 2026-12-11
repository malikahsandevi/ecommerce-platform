// models/Category.js
const mongoose = require('mongoose');
const { addCodeSupport } = require('../utils/code');
const { addSoftDeleteSupport } = require('../utils/softDelete');
const { slugify } = require('../utils/slug');

const categorySchema = new mongoose.Schema({
  name: { 
    type: String, 
    required: true,
    trim: true,
    maxlength: 100
  },
  slug: { 
    type: String, 
    required: true, 
    unique: true,
    lowercase: true,
    trim: true
  },
  // Old slugs keep working (redirect history) after a rename.
  previousSlugs: [{ type: String, lowercase: true, trim: true }],
  description: { type: String, maxlength: 500 },
  image: { type: String },
  
  // Hierarchy (Parent-Child)
  parent: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Category',
    default: null
  },

  // Additional parents (industry standard many-to-many, Ahsan
  // 2026-12-12): a subcategory may ALSO list under other main
  // categories. `parent` stays the PRIMARY parent (breadcrumb,
  // SEO, reporting); these are listing parents only.
  alsoParents: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Category',
  }],
  
  // SEO
  metaTitle: { type: String, maxlength: 60 },
  metaDescription: { type: String, maxlength: 160 },
  
  // Status
  isActive: { type: Boolean, default: true },
  sortOrder: { type: Number, default: 0 },
  
  // Timestamps
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date }
}, {
  timestamps: true
});

// Index for better performance
categorySchema.index({ parent: 1 });
categorySchema.index({ alsoParents: 1 });

// Slug is required + unique, but API callers should not have to invent one:
// derive it from the name when it is missing (document saves only —
// findByIdAndUpdate bypasses this hook, as before; the generic
// controller resolves slug + uniqueness for API writes, see
// utils/slug).
categorySchema.pre('validate', function () {
  if (!this.slug && this.name) {
    this.slug = slugify(this.name);
  }
});

// Short public code (6 chars, A–Z0–9) — see utils/code.js.
addCodeSupport(categorySchema);

// Soft delete (Settings → Deleted Items) — see utils/softDelete.js.
addSoftDeleteSupport(categorySchema);

module.exports = mongoose.model('Category', categorySchema);