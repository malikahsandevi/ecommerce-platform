const express = require('express');
const router = express.Router();
const { batchPermission, makeBatchHandler } = require('../controllers/batchController');
const {
    getOrders,
    getOrderById,
    createOrder,
    updateOrder,
    deleteOrder,
    getShippingOptions,
    shippingQuote,
    syncOrderTracking,
    syncAllOrderTracking,
    refundOrderViaStripe,
    refundOrderViaPaypal
} = require('../controllers/orderController');
const { protect } = require('../middleware/auth');
const { ordersAnalytics } = require('../controllers/analyticsController');
const { requireStaff } = require('../middleware/admin');
const { requirePermission } = require('../middleware/permissions');


// DEFAULT-DENY (Claude Section 9 follow-up): the group guard carries
// the staff check too — orders are panel data, and a customer session
// token must be refused here, not only by the permission matrix.
router.use(protect, requireStaff);

// Bulk (selection) actions — see controllers/batchController.js.
router.get('/analytics', requirePermission('Orders', 'view'), ordersAnalytics);
router.post('/batch', protect, batchPermission('orders'), makeBatchHandler('orders'));

router.route('/')
    .get(requirePermission('Orders', 'view'), getOrders)
    .post(requirePermission('Orders', 'create'), createOrder);

// Shipping centre reads + courier tracking sync. Declared before
// '/:id' so the literal segments are never read as an order id.
router.get('/shipping-options', requirePermission('Orders', 'view'), getShippingOptions);
router.post('/shipping-quote', requirePermission('Orders', 'create'), shippingQuote);
router.post('/sync-tracking', requirePermission('Orders', 'edit'), syncAllOrderTracking);
router.post('/:id/sync-tracking', requirePermission('Orders', 'edit'), syncOrderTracking);
router.post('/:id/stripe-refund', requirePermission('Orders', 'edit'), refundOrderViaStripe);
router.post('/:id/paypal-refund', requirePermission('Orders', 'edit'), refundOrderViaPaypal);

router.route('/:id')
    .get(requirePermission('Orders', 'view'), getOrderById)
    .put(requirePermission('Orders', 'edit'), updateOrder)
    .delete(requirePermission('Orders', 'delete'), deleteOrder);

module.exports = router;
