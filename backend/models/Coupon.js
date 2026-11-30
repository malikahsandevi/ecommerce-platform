// models/Coupon.js
const mongoose = require('mongoose');
const { addCodeSupport } = require('../utils/code');
const { addSoftDeleteSupport } = require('../utils/softDelete');

const couponSchema = new mongoose.Schema({
  // Basic Information
  code: { 
    type: String, 
    required: true, 
    unique: true,
    uppercase: true,
    trim: true
  },
  description: { 
    type: String 
  },
  
  // Discount Type — Phase 7 (coupon types): 'free_shipping' is its
  // own type and does ONE job: it zeroes the shipping charge. It
  // carries NO discount value (forced to 0 by the hooks below), so a
  // coupon never both discounts the items and frees the shipping.
  discountType: {
    type: String,
    enum: ['percentage', 'fixed', 'free_shipping'],
    required: true
  },
  discountValue: {
    type: Number,
    default: 0,
    min: 0
  },

  // Usage Limits
  // Legacy minimum-spend field (pre-Phase-7 name). Kept in sync with
  // minOrderAmount by the hooks below so old records, exports and
  // callers reading either name always see the same minimum.
  minPurchaseAmount: {
    type: Number,
    default: 0
  },
  // Minimum order amount (Phase 7): null/empty = no minimum. The
  // resolver compares it against the ELIGIBLE lines' subtotal (after
  // product/category scoping), never the raw cart total.
  minOrderAmount: {
    type: Number,
    default: null
  },
  // First-order-only (Phase 7): redeemable only by a signed-in
  // customer with ZERO prior counted orders (counted = live and not
  // cancelled/refunded — the one state rule, see utils/coupon.js).
  firstOrderOnly: {
    type: Boolean,
    default: false
  },
  maxDiscountAmount: { 
    type: Number 
  },
  usageLimit: { 
    type: Number, 
    default: null // null means unlimited; 0 means the coupon can never be used
  },
  perCustomerLimit: { 
    type: Number, 
    default: null // null means no per-customer limit; 0 means no customer may use it
  },
  usedCount: { 
    type: Number, 
    default: 0 
  },
  
  // Validity
  validFrom: { 
    type: Date, 
    required: true 
  },
  validUntil: { 
    type: Date, 
    required: true 
  },
  
  // Applicability
  applicableProducts: [{ 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'Product' 
  }],
  applicableCategories: [{ 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'Category' 
  }],
  applicableUsers: [{ 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'User' 
  }],
  
  // Status
  isActive: { 
    type: Boolean, 
    default: true 
  },

  // Distribution (2026-11-30, Ahsan's coupon-distribution setup — the
  // admin hands coupons out through these two switches instead of
  // one customer at a time):
  //  - showOnStorefront: the coupon is a PUBLIC offer — the storefront
  //    lists it (cart + checkout) with its code and an Apply action.
  //  - isWelcome: the ONE welcome coupon. Every new customer
  //    registration is granted it automatically. Exclusivity is
  //    enforced by the hooks below — setting one unsets any other.
  showOnStorefront: {
    type: Boolean,
    default: false,
  },
  isWelcome: {
    type: Boolean,
    default: false,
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

// Indexes
couponSchema.index({ validFrom: 1, validUntil: 1 });
couponSchema.index({ isActive: 1 });

// Short public ID (6 chars, A–Z0–9) — see utils/code.js. The coupon's
// own `code` field above is the customer-facing REDEEM code, so the
// public ID lives in `publicId` under the same generation/uniqueness
// rules every other resource's `code` follows.
addCodeSupport(couponSchema, { field: 'publicId' });

// Soft delete (Settings → Deleted Items) — see utils/softDelete.js.
addSoftDeleteSupport(couponSchema);

// Welcome-coupon exclusivity: at most ONE live coupon may carry
// isWelcome. Whichever write path sets it (admin form save, generic
// update, bulk action), every other coupon's flag is cleared in the
// same breath, so the storefront registration grant never has to
// guess which coupon is "the" welcome coupon.
const unsetOtherWelcomeCoupons = async (model, exceptId) => {
  await model.updateMany(
    { _id: { $ne: exceptId }, isWelcome: true },
    { $set: { isWelcome: false } },
  );
};

// Minimum-spend sync + free-shipping value rule (Phase 7): the two
// minimum field names mirror each other (whichever was written wins),
// and a free_shipping coupon's discountValue is always 0.
const syncCouponFields = (doc) => {
  if (!doc || typeof doc !== 'object') return;
  const minOrder = doc.minOrderAmount;
  const minPurchase = doc.minPurchaseAmount;
  if (minOrder != null && minOrder !== '') {
    doc.minPurchaseAmount = Number(minOrder) || 0;
  } else if (minPurchase != null && minPurchase !== '') {
    doc.minOrderAmount = Number(minPurchase) || null;
    if (doc.minOrderAmount === 0) doc.minOrderAmount = null;
  }
  if (doc.discountType === 'free_shipping') doc.discountValue = 0;
};

couponSchema.pre('save', async function () {
  syncCouponFields(this);
  if (this.isWelcome) {
    await unsetOtherWelcomeCoupons(this.constructor, this._id);
  }
});

const welcomeFlagInUpdate = (update) => {
  if (!update || typeof update !== 'object') return false;
  // The flag may sit at the top level (a plain-object update) or
  // inside $set — and a plain update can ALSO carry a $set beside it
  // (Mongoose puts the timestamp there), so both places are checked.
  if (update.isWelcome === true) return true;
  const set = update.$set;
  return Boolean(set && typeof set === 'object' && set.isWelcome === true);
};

const syncUpdateFields = (update) => {
  if (!update || typeof update !== 'object') return;
  // Fields may sit at the top level or inside $set (same caveat as
  // the welcome flag) — sync whichever container carries them, in
  // place, so the stored document keeps both minimum names equal.
  for (const bag of [update, update.$set]) {
    if (!bag || typeof bag !== 'object') continue;
    const probe = {
      minOrderAmount: bag.minOrderAmount,
      minPurchaseAmount: bag.minPurchaseAmount,
      discountType: bag.discountType,
      discountValue: bag.discountValue,
    };
    if (probe.minOrderAmount === undefined && probe.minPurchaseAmount === undefined && probe.discountType === undefined) continue;
    syncCouponFields(probe);
    if (probe.minOrderAmount !== undefined || probe.minPurchaseAmount !== undefined) {
      bag.minOrderAmount = probe.minOrderAmount ?? null;
      bag.minPurchaseAmount = probe.minPurchaseAmount ?? 0;
    }
    if (probe.discountType === 'free_shipping') bag.discountValue = 0;
  }
};

couponSchema.pre('findOneAndUpdate', async function () {
  syncUpdateFields(this.getUpdate());
  if (!welcomeFlagInUpdate(this.getUpdate())) return;
  const doc = await this.model.findOne(this.getQuery()).select('_id').lean();
  if (doc) await unsetOtherWelcomeCoupons(this.model, doc._id);
});

couponSchema.pre('updateOne', async function () {
  syncUpdateFields(this.getUpdate());
  if (!welcomeFlagInUpdate(this.getUpdate())) return;
  const doc = await this.model.findOne(this.getQuery()).select('_id').lean();
  if (doc) await unsetOtherWelcomeCoupons(this.model, doc._id);
});

module.exports = mongoose.model('Coupon', couponSchema);