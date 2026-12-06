const mongoose = require('mongoose');

const activityLogSchema = new mongoose.Schema({
  type: { 
    type: String, 
    enum: ['PURCHASE', 'PRICE_UPDATE', 'REVIEW', 'STOCK_ALERT', 'STATUS_CHANGE', 'BULK_ACTION', 'CREATE', 'UPDATE', 'DELETE', 'LOGIN'],
    required: true
  },
  description: { type: String, required: true },
  // Who performed the action (staff), when the caller knows it. Older
  // entries and system/customer events carry no actor — the Activity
  // page falls back to the person in `metadata` for those.
  actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  // The admin module / resource the action belongs to (e.g. module
  // "Products", resource "product"). Optional for the same reason:
  // the listing endpoint derives them for legacy entries.
  module: { type: String },
  resource: { type: String },
  resourceId: { type: String },
  metadata: {
    customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // Assuming User handles customers
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order' }
  }
}, { timestamps: true });

// The activity list sorts newest-first and date-filters on createdAt;
// every other time-sorted model carries this index — this one was missed.
activityLogSchema.index({ createdAt: -1 });

module.exports = mongoose.model('ActivityLog', activityLogSchema);

