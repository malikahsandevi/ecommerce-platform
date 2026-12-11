// models/Product.js
const mongoose = require('mongoose');
const { addCodeSupport } = require('../utils/code');
const { addSoftDeleteSupport } = require('../utils/softDelete');

const productSchema = new mongoose.Schema({
  // Basic Info
  name: { 
    type: String, 
    required: true,
    trim: true,
    maxlength: 200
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
  sku: { 
    type: String, 
    required: true, 
    unique: true,
    trim: true
  },
  description: { 
    type: String,
    required: true,
    maxlength: 2000
  },
  
  // Pricing
  price: { 
    type: Number, 
    required: true,
    min: 0
  },
  comparePrice: {
    type: Number,
    min: 0,
    validate: {
      validator: function(value) {
        // On findByIdAndUpdate, `this` is the query — not the document —
        // so this.price is undefined there. Only enforce the comparison
        // when both values are actually known (document context);
        // otherwise an unrelated edit carrying a compare price would be
        // rejected with a misleading error.
        if (value == null || this.price == null) return true;
        return value > this.price;
      },
      message: 'Compare price must be greater than price'
    }
  },
  costPrice: { 
    type: Number,
    min: 0
  },
  
  // Inventory
  stock: { 
    type: Number, 
    required: true, 
    default: 0,
    min: 0
  },
  lowStockThreshold: { 
    type: Number, 
    default: 10 
  },
  
  // Category & Brand
  // NOT schema-required: the API layer enforces a category on create /
  // update (resolveReference with required=true in the product
  // controller), but deleting a category DETACHES its products by
  // design (the delete-impact "remove" action nulls this field, exactly
  // like brand below). A schema-level `required: true` made that
  // sanctioned state invalid — and, because a backup exports records
  // as they are, one detached product made the store's own backup
  // unrestorable (restore validates every record before writing).
  category: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Category'
  },
  brand: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'Brand' 
  },
  
  // Images — a gallery of at most 7 (enforced in the product controller).
  // Contract: the MAIN image is always the first entry and also carries
  // isMain: true; the top-level `image` below mirrors its URL so older
  // consumers (cards, order snapshots) keep working with one field.
  // altText/isPrimary are the pre-gallery field names — kept so records
  // written before the gallery still load; the controller normalises
  // them into alt/isMain on every read and write.
  image: { type: String, default: '' },
  images: [{
    url: { type: String, required: true },
    publicId: { type: String },
    mediaId: { type: mongoose.Schema.Types.ObjectId, ref: 'Media' },
    alt: { type: String },
    isMain: { type: Boolean, default: false },
    altText: { type: String },
    isPrimary: { type: Boolean, default: false }
  }],
  
  // Variants (Phase 10 — see utils/variants.js for the contract).
  // `variants` = the option groups (Size, Color…); `variantItems` = the
  // sellable combinations, each with an ABSOLUTE price and its own
  // stock, keyed by its label ("Size: M, Color: Red"). When
  // variantItems is non-empty the top-level price/stock are derived
  // mirrors (cheapest combination / sum of stocks), written by the
  // product controller on every save. The pre-phase-10 per-group
  // price/stock/sku fields were never written or read and are gone.
  variants: [{
    name: { type: String, required: true }, // e.g., "Size", "Color"
    options: [{ type: String, required: true }] // e.g., ["S", "M", "L"]
  }],
  variantItems: [{
    label: { type: String, required: true }, // "Size: M, Color: Red"
    selections: [{
      name: { type: String, required: true },
      option: { type: String, required: true }
    }],
    sku: { type: String, trim: true },
    price: { type: Number, required: true, min: 0 },
    stock: { type: Number, min: 0, default: 0 }
  }],
  
  // Attributes
  attributes: [{
    name: { type: String, required: true },
    value: { type: String, required: true }
  }],
  
  // SEO
  metaTitle: { type: String, maxlength: 60 },
  metaDescription: { type: String, maxlength: 160 },
  
  // Status
  status: { 
    type: String, 
    enum: ['active', 'inactive', 'draft', 'published', 'pending_review', 'rejected', 'archived'],
    default: 'draft' 
  },
  
  // Shipping
  weight: { type: Number, min: 0 },
  dimensions: {
    length: { type: Number, min: 0 },
    width: { type: Number, min: 0 },
    height: { type: Number, min: 0 }
  },
  
  // Ratings
  averageRating: { 
    type: Number, 
    default: 0,
    min: 0,
    max: 5
  },
  reviewCount: { 
    type: Number, 
    default: 0,
    min: 0
  },
  
  // Tags
  tags: [{ type: String, trim: true }],
  
  // Timestamps
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date }
}, {
  timestamps: true
});

// Variant mirrors are DERIVED, never authored: whenever a document
// with combinations is validated (create, import, backup restore,
// any save), price/stock are recomputed from the combinations —
// cheapest price, summed stock — so no write path can persist a
// diverged mirror. Query updates bypass document hooks; those paths
// (product controller, stock adjustments) recompute explicitly.
productSchema.pre('validate', function deriveVariantMirrors() {
  if (Array.isArray(this.variantItems) && this.variantItems.length) {
    this.price = Math.min(...this.variantItems.map((item) => Number(item.price) || 0));
    this.stock = this.variantItems.reduce((sum, item) => sum + (Number(item.stock) || 0), 0);
  }
});

// Indexes for better performance
productSchema.index({ category: 1 });
productSchema.index({ brand: 1 });
productSchema.index({ status: 1 });
productSchema.index({ price: 1 });
productSchema.index({ averageRating: -1 });
productSchema.index({ createdAt: -1 });
productSchema.index({ name: 'text', description: 'text' }); // Text search

// Short public code (6 chars, A–Z0–9) — see utils/code.js.
addCodeSupport(productSchema);

// Soft delete (Settings → Deleted Items) — see utils/softDelete.js.
addSoftDeleteSupport(productSchema);

module.exports = mongoose.model('Product', productSchema);