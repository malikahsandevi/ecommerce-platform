// models/Order.js
const mongoose = require('mongoose');
const { addCodeSupport } = require('../utils/code');
const { addSoftDeleteSupport } = require('../utils/softDelete');

const orderSchema = new mongoose.Schema({
  // Order Information
  orderNumber: { 
    type: String, 
    required: true, 
    unique: true 
  },

  // Storefront checkout idempotency (Phase C, PC1-04): the checkout
  // page mints one key per checkout attempt and sends it with the
  // order; a double-click, a retried submit or a refresh mid-submit
  // carries the SAME key, and placeOrder answers with the order that
  // key already created instead of placing a second one. No default:
  // keyless orders must not store the field at all (see the partial
  // unique index below).
  idempotencyKey: {
    type: String,
  },
  
  // Customer
  user: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'User',
    required: true 
  },
  
  // Order Items
  items: [{
    product: { 
      type: mongoose.Schema.Types.ObjectId, 
      ref: 'Product',
      required: true 
    },
    name: { 
      type: String, 
      required: true 
    },
    sku: { type: String },
    price: { 
      type: Number, 
      required: true 
    },
    quantity: { 
      type: Number, 
      required: true, 
      min: 1 
    },
    variant: { type: String },
    image: { type: String }
  }],
  
  // Pricing
  subtotal: { 
    type: Number, 
    required: true 
  },
  tax: { 
    type: Number, 
    default: 0 
  },
  shippingCost: { 
    type: Number, 
    default: 0 
  },
  discount: { 
    type: Number, 
    default: 0 
  },
  coupon: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'Coupon' 
  },
  // Whether this order's coupon redemption is currently inside the
  // coupon's usedCount. The redemption counts exactly while the order
  // is live (not trashed) and its status is not cancelled/refunded;
  // every state crossing moves the counter and this marker together,
  // so a release or a re-record can never happen twice. Orders saved
  // before this field existed carry no marker — the order controller
  // treats a missing marker on a coupon order as "counted" (the old
  // code recorded the use at creation and never released it).
  couponCounted: {
    type: Boolean
  },
  total: { 
    type: Number, 
    required: true 
  },
  
  // Shipping Address
  shippingAddress: {
    street: { type: String, required: true },
    city: { type: String, required: true },
    state: { type: String, required: true },
    zipCode: { type: String, required: true },
    country: { type: String, required: true }
  },
  
  // Billing Address
  billingAddress: {
    street: { type: String, required: true },
    city: { type: String, required: true },
    state: { type: String, required: true },
    zipCode: { type: String, required: true },
    country: { type: String, required: true }
  },
  
  // Payment
  paymentMethod: { 
    type: String, 
    required: true 
  },
  paymentStatus: { 
    type: String, 
    enum: ['pending', 'paid', 'failed', 'refunded'], 
    default: 'pending' 
  },
  paymentId: { type: String },
  paymentDate: { type: Date },

  // Stripe refund record — written ONLY from Stripe's own word (the
  // refund API response, or a verified refund webhook), never by the
  // internal status edit: marking an order "refunded" by hand moves
  // no money and leaves these fields empty, which is exactly how a
  // legacy internally-refunded order is recognised (paymentStatus
  // 'refunded' with no refundId) and can still be refunded for real.
  // refundStatus mirrors Stripe's refund status: 'pending' means
  // Stripe accepted but has not settled it (paymentStatus stays
  // 'paid' until Stripe says 'succeeded'); 'failed' keeps the last
  // refusal visible while leaving the order payable/refundable.
  refundId: { type: String },
  refundAmount: { type: Number },
  refundCurrency: { type: String },
  // Currency the order was placed in (snapshot): changing the
  // store currency later must never relabel historical orders,
  // emails, invoices or refunds.
  currency: { type: String, uppercase: true, trim: true },
  refundStatus: {
    type: String,
    enum: ['', 'pending', 'succeeded', 'failed'],
    default: ''
  },
  refundRequestedAt: { type: Date },
  // The succeeded gateway-refund total captured atomically at claim
  // time (utils/gatewayRefund), so settlement accumulates onto the
  // exact prior figure the claim saw — a failed prior attempt's
  // amount is never mistaken for money already returned.
  refundPriorAmount: { type: Number, default: 0 },
  refundedAt: { type: Date },
  refundSource: {
    type: String,
    enum: ['', 'admin', 'stripe-dashboard'],
    default: ''
  },
  // Returns (Phase 11): the cumulative amount refunded through
  // COMPLETED returns. paymentStatus becomes 'refunded' only when
  // this reaches the order total — a partial return leaves the
  // order 'paid' with this counter telling the honest story.
  returnsRefundedTotal: {
    type: Number,
    default: 0
  },
  // Bumped inside the transaction that creates a return request or
  // settles one: the shared write makes concurrent return writes
  // against the same order conflict (and retry against fresh
  // claimed quantities / refund caps) instead of both passing a
  // read-then-check race. Never shown to customers.
  returnsVersion: {
    type: Number,
    default: 0
  },
  
  // Order Status
  status: { 
    type: String, 
    enum: ['pending', 'processing', 'shipped', 'delivered', 'cancelled', 'refunded'],
    default: 'pending' 
  },
  
  // Tracking
  trackingNumber: { type: String },
  shippingCarrier: { type: String },
  // The Settings → Shipping courier profile this order rides with
  // (its `id`); shippingCarrier above stays the name snapshot the
  // orders list has always shown. The courier profile supplies the
  // tracking link template and the live-sync API configuration.
  courierId: { type: String, default: '' },
  // How the tracking number arrived: 'auto' when the courier's API
  // issued it at auto-booking time (utils/courierBooking), 'manual'
  // when staff typed it in. '' when the order has no number yet (and
  // on orders that predate the field).
  trackingSource: {
    type: String,
    enum: ['', 'auto', 'manual'],
    default: ''
  },
  shippedAt: { type: Date },
  deliveredAt: { type: Date },
  // When the post-delivery review-request email was claimed/sent.
  // The claim is atomic (orderController.maybeSendReviewRequest),
  // so the invitation goes out exactly once per order, however
  // the Delivered transition was reached.
  reviewRequestSentAt: { type: Date },

  // Shipping choice snapshots — what the shared calculator priced at
  // placement (utils/shipping): the method / delivery option the
  // order was placed with and the delivery zone its city matched.
  // Names are snapshotted so the order's money breakdown keeps
  // reading correctly even if the settings entries are later renamed
  // or removed. Empty on orders placed before the Shipping centre
  // existed (and on any order placed with no methods configured).
  shippingMethodId: { type: String, default: '' },
  shippingMethodName: { type: String, default: '' },
  deliveryOptionId: { type: String, default: '' },
  deliveryOptionName: { type: String, default: '' },
  deliveryZoneName: { type: String, default: '' },
  
  // Notes
  customerNote: { type: String },
  adminNote: { type: String },
  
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

// Indexes for better performance
// Unique over STRING keys only (partial index): a sparse index still
// indexes explicit nulls, which made every second keyless order fail
// as a false duplicate (caught by the Phase C orders test suite).
orderSchema.index(
  { idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }
);
orderSchema.index({ user: 1 });
orderSchema.index({ status: 1 });
orderSchema.index({ paymentStatus: 1 });
orderSchema.index({ createdAt: -1 });

// Short public code (6 chars, A–Z0–9) — see utils/code.js.
addCodeSupport(orderSchema);

// Soft delete (Settings → Deleted Items) — see utils/softDelete.js.
addSoftDeleteSupport(orderSchema);

module.exports = mongoose.model('Order', orderSchema);