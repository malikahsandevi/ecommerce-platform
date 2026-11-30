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
  
  // Discount Type
  discountType: { 
    type: String, 
    enum: ['percentage', 'fixed'], 
    required: true 
  },
  discountValue: { 
    type: Number, 
    required: true,
    min: 0
  },
  
  // Usage Limits
  minPurchaseAmount: { 
    type: Number, 
    default: 0 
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

couponSchema.pre('save', async function () {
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

couponSchema.pre('findOneAndUpdate', async function () {
  if (!welcomeFlagInUpdate(this.getUpdate())) return;
  const doc = await this.model.findOne(this.getQuery()).select('_id').lean();
  if (doc) await unsetOtherWelcomeCoupons(this.model, doc._id);
});

couponSchema.pre('updateOne', async function () {
  if (!welcomeFlagInUpdate(this.getUpdate())) return;
  const doc = await this.model.findOne(this.getQuery()).select('_id').lean();
  if (doc) await unsetOtherWelcomeCoupons(this.model, doc._id);
});

module.exports = mongoose.model('Coupon', couponSchema);