const crypto = require('crypto');
const Order = require('../models/Order');
const Product = require('../models/Product');
const User = require('../models/User');
const { logActivity, actorExtra } = require('../utils/activity');
const { formatStoreMoney } = require('../utils/money');
const { resolveCoupon, recordCouponUse, releaseCouponUse, claimCouponUse } = require('../utils/coupon');
const { sendOrderConfirmationEmail, sendOrderStatusEmail, sendReviewRequestEmail } = require('../utils/emailTemplates');
const { NOT_DELETED } = require('../utils/softDelete');
const { transactionsSupported, withTransaction } = require('../utils/transactions');
const {
    getShippingConfig,
    defaultCourier,
    findCourier,
    trackingUrlFor,
    shipmentBlock,
    isCodPayment,
    computeShippingCharge,
} = require('../utils/shipping');
const { getTrackingStatus, hasApiCredentials } = require('../utils/courierSync');
const { bookShipment } = require('../utils/courierBooking');
const { sendError } = require('../utils/apiError');
const { hasVariants, findVariant, variantStockPipeline, mirrorRecomputePipeline } = require('../utils/variants');
const { wantsPagination, sendPaginatedList } = require('../utils/listQuery');
const Setting = require('../models/Setting');
const { isStripePaymentMethod } = require('../utils/stripePay');
const { canTransitionOrder, canTransitionPayment } = require('../utils/orderTransitions');


/**
 * Thrown inside a TRANSACTIONAL placement when the order-number
 * lottery collides: a failed insert can poison the transaction it
 * ran in, so instead of retrying the save inside it, the whole unit
 * is retried with a fresh number — the abort leaves nothing behind,
 * so the fresh attempt starts clean. The sequential path never
 * throws this: it retries the save in place, as it always has.
 */
class OrderNumberRetry extends Error {
    constructor(cause) {
        super(cause.message);
        this.name = 'OrderNumberRetry';
        this.cause = cause;
    }
}

// Human-readable, unique order numbers: ORD-YYMMDD-XXXXXX where XXXXXX
// is a random ALPHANUMERIC block (A–Z0–9) drawn with crypto.randomInt —
// unguessable, so an order number alone is never a tracking credential
// seed a stranger could enumerate (guest tracking also requires the
// checkout email/phone). The admin panel used to invent these in the
// browser from a timestamp slice, which collided whenever two orders
// landed close together; the server owns generation now. The save path
// retries with a fresh suffix when the unique index still reports a
// collision. Pre-change numbers (4-digit suffix) are plain strings and
// keep resolving through the same lookups — no format is validated
// anywhere on read.
const ORDER_NUMBER_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const generateOrderNumber = () => {
    const now = new Date();
    const datePart = [
        String(now.getFullYear()).slice(-2),
        String(now.getMonth() + 1).padStart(2, '0'),
        String(now.getDate()).padStart(2, '0'),
    ].join('');
    let randomPart = '';
    for (let i = 0; i < 6; i += 1) {
        randomPart += ORDER_NUMBER_ALPHABET[crypto.randomInt(ORDER_NUMBER_ALPHABET.length)];
    }
    return `ORD-${datePart}-${randomPart}`;
};

const customerLabel = (userDoc) => {
    const name = [userDoc?.firstName, userDoc?.lastName].filter(Boolean).join(' ').trim();
    return name || userDoc?.email || 'A customer';
};

// The two order statuses in which the order's stock is RETURNED to
// the shelf and its coupon redemption is NOT counted. One state rule
// drives both resources, symmetrically, on every crossing:
//
//   stock is out ⟺ the order is live (not trashed) and its status is
//   not cancelled/refunded — and the coupon's usedCount includes this
//   order under exactly the same condition.
//
// Entering the set returns the units and releases the redemption;
// leaving it takes the units back out and re-records the redemption
// (without re-checking the coupon's limits — the use was legitimate
// when it was made); moving INSIDE the set (cancelled ↔ refunded)
// moves nothing. Trashing behaves like entering the set, restoring
// like leaving it.
const STOCK_RETURNED_STATUSES = ['cancelled', 'refunded'];
const statusReturnsStock = (status) => STOCK_RETURNED_STATUSES.includes(status);

/**
 * Whether this order's coupon redemption is currently inside the
 * coupon's usedCount, per the marker stored on the order. Orders
 * saved before the marker existed have none: the old code recorded
 * the use at creation and never released it, so their use is still
 * counted — a missing marker reads as true.
 */
const couponIsCounted = (order) => {
    if (!order.coupon) return false;
    if (typeof order.couponCounted === 'boolean') return order.couponCounted;
    return true;
};

/**
 * Brings the coupon's usedCount in line with the order's current
 * state (the rule above), moving the counter only on a real crossing
 * and pinning the marker on the order to match. Returns true when the
 * marker on the passed document changed — the caller saves it (every
 * call site saves the order around its side effects anyway).
 */
const syncCouponUse = async (order, session) => {
    if (!order.coupon) return false;
    const shouldCount = !order.deletedAt && !statusReturnsStock(order.status);
    const counted = couponIsCounted(order);
    if (shouldCount !== counted) {
        if (shouldCount) await recordCouponUse(order.coupon, session);
        else await releaseCouponUse(order.coupon, session);
    }
    if (order.couponCounted !== shouldCount) {
        order.couponCounted = shouldCount;
        return true;
    }
    return false;
};

// Moves stock for every line of an order. direction -1 takes stock out
// (order placed), +1 puts it back (order cancelled / deleted). Products
// that no longer exist are skipped — the order snapshot stays valid.
// `session` (optional) joins the writes to the caller's transaction.
const adjustStock = async (items, direction, session) => {
    for (const item of items || []) {
        if (!item.product || !item.quantity) continue;
        const opts = session ? { session } : undefined;
        // Variant products: the combination and BOTH mirrors move in
        // one pipeline write that recomputes price/stock from the
        // combinations, so the mirrors can never diverge — and a
        // previously diverged mirror self-heals on the next move.
        // A line whose combination no longer exists (deleted since
        // the order, or a pre-variant legacy line) moves NO stock:
        // the units have no sellable combination to return to, and
        // moving the mirror alone is exactly how it diverged. The
        // mirrors are still recomputed to the combinations' truth.
        // eslint-disable-next-line no-await-in-loop
        const product = await Product.findOne({ _id: item.product })
            .select('variantItems')
            .lean();
        if (!product) continue;
        if (hasVariants(product)) {
            const variantItem = item.variant ? findVariant(product, item.variant) : null;
            // eslint-disable-next-line no-await-in-loop
            await Product.updateOne(
                variantItem
                    ? { _id: item.product, 'variantItems.label': variantItem.label }
                    : { _id: item.product, 'variantItems.0': { $exists: true } },
                variantItem
                    ? variantStockPipeline(variantItem.label, direction * item.quantity)
                    : mirrorRecomputePipeline(),
                { ...(opts || {}), updatePipeline: true },
            );
            continue;
        }
        // eslint-disable-next-line no-await-in-loop
        await Product.updateOne(
            { _id: item.product },
            { $inc: { stock: direction * item.quantity } },
            opts,
        );
    }
};

// After stock has been taken out, any line whose product dropped to (or
// below) its low-stock threshold earns a STOCK_ALERT entry — this is what
// the dashboard's Recent Activity feed shows as "X is running low".
const logLowStockAlerts = async (items) => {
    for (const item of items || []) {
        if (!item.product) continue;
        const product = await Product.findOne({ _id: item.product, ...NOT_DELETED })
            .select('name stock lowStockThreshold variantItems')
            .lean();
        if (!product) continue;
        const threshold = product.lowStockThreshold ?? 10;
        // A variant line alerts on ITS combination's stock (Phase 10);
        // a simple line keeps the product-level rule exactly as before.
        const variantItem = item.variant ? findVariant(product, item.variant) : null;
        if (variantItem) {
            if (variantItem.stock <= threshold) {
                await logActivity(
                    'STOCK_ALERT',
                    `${product.name} (${variantItem.label}) is running low (${variantItem.stock} left)`,
                    { productId: product._id }
                );
            }
            continue;
        }
        if (product.stock <= threshold) {
            await logActivity(
                'STOCK_ALERT',
                `${product.name} is running low (${product.stock} left)`,
                { productId: product._id }
            );
        }
    }
};

// Every order payload carries its `shipment` block (courier,
// tracking number, shipped/delivered stamps and the computed public
// tracking link) — the admin's order detail renders it straight from
// the list/detail rows, so both reads attach it the same way.
const presentOrders = async (orders) => {
    const config = await getShippingConfig();
    // Order-line product state (Part 5): a line keeps the product
    // NAME snapshot taken at order time forever; this read adds
    // whether that product is now deleted (soft-deleted or
    // permanently gone) so the admin detail can mark the line, and
    // backfills the name for legacy lines that predate the snapshot
    // — resolved from the product record INCLUDING trashed records.
    // A permanently-gone product with no snapshot leaves the name
    // empty and the panel falls back to the stored product id.
    const productIds = new Set();
    for (const order of orders) {
        for (const item of order.items || []) {
            if (item.product) productIds.add(String(item.product));
        }
    }
    const productById = new Map();
    if (productIds.size) {
        const products = await Product.find({ _id: { $in: [...productIds] } })
            .select('name deletedAt')
            .lean();
        for (const product of products) productById.set(String(product._id), product);
    }
    return orders.map((order) => {
        const obj = order.toObject ? order.toObject() : { ...order };
        obj.shipment = shipmentBlock(config, obj);
        obj.items = (obj.items || []).map((item) => {
            const product = item.product ? productById.get(String(item.product)) : undefined;
            return {
                ...item,
                name: item.name || product?.name,
                productDeleted: !product || Boolean(product.deletedAt),
            };
        });
        return obj;
    });
};

const presentOrder = async (order) => (await presentOrders([order]))[0];

/**
 * Auto-booking on confirm (Settings → Shipping → the courier's
 * profile): when a confirmed order's assigned courier allows it, the
 * shipment is booked through the courier's API and the returned
 * tracking number is saved to the order — no portal trip, no typing.
 *
 * Fail-soft by design, layered AFTER the confirm has landed:
 *   - an order that already carries a number is never booked again
 *     (re-confirms and retries are no-ops);
 *   - the courier's auto-booking toggle OFF → returns silently,
 *     the manual flow exactly as it was before the feature;
 *   - no API credentials → an honest activity note that booking was
 *     skipped and the number can be entered manually;
 *   - a booking failure → an activity note with the courier's
 *     reason; the order itself is never blocked or rolled back.
 * The number is stored with an atomic claim that only lands while
 * the order still has none, so a staff member typing a number in
 * the same moment wins and a retry can never store a second one.
 */
const maybeAutoBook = async (order, config) => {
    try {
        if (String(order.trackingNumber || '').trim()) return;
        const courier = findCourier(config, order);
        if (!courier) return;
        if (courier.autoBooking === false) return;
        const extra = { orderId: order._id, customerId: order.user || undefined };
        if (!hasApiCredentials(courier)) {
            await logActivity(
                'STATUS_CHANGE',
                `Order ${order.orderNumber}: Auto-booking skipped — ${courier.name} has no API credentials; the tracking number can be entered manually`,
                extra
            );
            return;
        }
        const userDoc = order.user
            ? await User.findById(order.user).select('firstName lastName email phone').lean()
            : null;
        // Pieces + weight from the order lines (product weights are
        // the catalogue's per-unit kilograms; a product without a
        // weight contributes 0 — the courier still gets the pieces).
        let pieces = 0;
        let weight = 0;
        const productIds = [
            ...new Set((order.items || []).map((item) => item.product).filter(Boolean).map(String)),
        ];
        const products = productIds.length
            ? await Product.find({ _id: { $in: productIds } }).select('weight').lean()
            : [];
        const weightById = new Map(products.map((product) => [String(product._id), Number(product.weight) || 0]));
        const items = (order.items || []).map((item) => {
            const quantity = Number(item.quantity);
            if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999) {
                throw new Error('Invalid item quantity on order — auto-booking skipped.');
            }
            pieces += quantity;
            weight += (weightById.get(String(item.product)) || 0) * quantity;
            return { name: item.name || '', quantity, price: Number(item.price) || 0 };
        });
        const address = order.shippingAddress || {};
        const result = await bookShipment(courier, {
            orderNumber: order.orderNumber,
            consignee: {
                name: customerLabel(userDoc),
                phone: userDoc?.phone || '',
                email: userDoc?.email || '',
                address: [address.street, address.state, address.zipCode].filter(Boolean).join(', '),
                city: address.city || '',
                state: address.state || '',
                zipCode: address.zipCode || '',
                country: address.country || '',
            },
            pickup: {
                name: courier.pickupName || '',
                phone: courier.pickupPhone || '',
                address: courier.pickupAddress || '',
                city: courier.pickupCity || '',
            },
            codAmount: isCodPayment(order.paymentMethod) ? Number(order.total) || 0 : 0,
            amount: Number(order.total) || 0,
            paymentMethod: order.paymentMethod || '',
            pieces,
            weight: Math.round(weight * 1000) / 1000,
            items,
        });
        if (!result.ok) {
            await logActivity(
                'STATUS_CHANGE',
                `Order ${order.orderNumber}: Auto-booking with ${courier.name} failed — ${result.message} The tracking number can be entered manually`,
                extra
            );
            return;
        }
        const claimed = await Order.findOneAndUpdate(
            { _id: order._id, ...NOT_DELETED, trackingNumber: { $in: [null, ''] } },
            { $set: { trackingNumber: result.trackingNumber, trackingSource: 'auto' } },
            { new: true }
        );
        if (claimed) {
            order.trackingNumber = result.trackingNumber;
            order.trackingSource = 'auto';
            await logActivity(
                'STATUS_CHANGE',
                `Order ${order.orderNumber}: Booked with ${courier.name} automatically — tracking number ${result.trackingNumber}`,
                extra
            );
        }
    } catch {
        // Booking is an automation layered on confirm — it must
        // never fail the order itself.
    }
};

// @desc    Get all orders
// @route   GET /api/orders
// @access  Admin
const getOrders = async (req, res) => {
    try {
        const orders = await Order.find({ ...NOT_DELETED }).populate('user', 'firstName lastName email avatar phone').populate('coupon', 'code');
        await Order.withCodes(orders);
        const presented = await presentOrders(orders);
        // Server-side pagination (Phase 15): only when the caller
        // asks for a page — see utils/listQuery.js.
        if (wantsPagination(req)) {
            return await sendPaginatedList(req, res, {
                moduleKey: 'orders',
                segment: 'orders',
                rows: presented,
            });
        }
        res.json(presented);
    } catch (error) {
        sendError(res, error, 500);
    }
};

// @desc    Get order by ID
// @route   GET /api/orders/:id
// @access  Admin
const getOrderById = async (req, res) => {
    try {
        const order = await Order.findOne({ _id: req.params.id, ...NOT_DELETED }).populate('user', 'firstName lastName email avatar phone').populate('coupon', 'code');
        if (!order) {
            return res.status(404).json({ message: 'Order not found' });
        }
        await Order.withCodes(order);
        res.json(await presentOrder(order));
    } catch (error) {
        sendError(res, error, 500);
    }
};

// @desc    Create a new order
// @route   POST /api/orders
// @access  Admin (router requires a signed-in staff token)
const createOrder = async (req, res) => {
    try {
        // Mass-assignment allowlist: a create body may only carry the
        // fields the admin form / storefront checkout legitimately
        // choose. Server-owned state never rides along — trash
        // stamps, shipping snapshots (the calculator names/prices
        // them), money already recomputed below (subtotal/discount/
        // total/coupon), payment/refund settlement fields, delivery
        // and review-request stamps, currency (the store's), public
        // code and timestamps. `couponGuest`/`idempotencyKey` are the
        // storefront's internal placement flags, consumed below.
        const ORDER_CREATE_FIELDS = [
            'user', 'items', 'orderNumber', 'status', 'paymentMethod',
            'paymentStatus', 'shippingAddress', 'billingAddress',
            'shippingCarrier', 'courierId', 'trackingNumber',
            'shippingMethodId', 'deliveryOptionId', 'couponCode',
            'couponGuest', 'idempotencyKey', 'tax', 'shippingCost',
            'customerNote', 'adminNote',
        ];
        const data = {};
        for (const field of ORDER_CREATE_FIELDS) {
            if (req.body && field in req.body) data[field] = req.body[field];
        }
        // Addresses keep only their address fields.
        for (const key of ['shippingAddress', 'billingAddress']) {
            if (data[key] && typeof data[key] === 'object') {
                const addr = {};
                for (const field of ['street', 'city', 'state', 'zipCode', 'country', 'phone', 'firstName', 'lastName', 'name']) {
                    if (field in data[key]) addr[field] = data[key][field];
                }
                data[key] = addr;
            }
        }
        // Caller-set money inputs can never go negative.
        for (const key of ['tax', 'shippingCost']) {
            if (data[key] !== undefined) {
                const amount = Number(data[key]);
                data[key] = Number.isFinite(amount) && amount > 0 ? amount : 0;
            }
        }
        // Out-of-vocabulary lifecycle values are refused up front
        // (checked against the schema enums, like updateOrder).
        for (const field of ['status', 'paymentStatus']) {
            const value = data[field];
            if (value !== undefined && value !== '' && !Order.schema.path(field).enumValues.includes(value)) {
                return res.status(400).json({
                    message: field === 'status' ? 'Invalid order status.' : 'Invalid payment status.',
                });
            }
        }

        if (!Array.isArray(data.items) || data.items.length === 0) {
            return res.status(400).json({ message: 'An order needs at least one item.' });
        }

        // The order must belong to a real, live customer record — an
        // order pointing at a missing or trashed user is an orphan the
        // moment it is written (both callers — the admin form and the
        // storefront's find-or-create — always pass a real one).
        const customer = data.user
            ? await User.findOne({ _id: data.user, ...NOT_DELETED }).select('_id').lean()
            : null;
        if (!customer) {
            return res.status(400).json({ message: 'The selected customer was not found.' });
        }

        // Every line must point at a real product — placing the order
        // takes the units out of inventory. Quantities are aggregated
        // per product first (the reservationQty map built in the loop
        // below): two lines of 6 against a stock of 10 must not pass
        // one by one and drive the stock negative. Prices are re-read
        // from the product documents and the subtotal is recomputed
        // here — the amounts recorded (and the coupon discount below)
        // never trust a caller-supplied price or subtotal.
        const pricedItems = [];
        const couponLines = [];
        const productById = new Map();
        const reservationQty = new Map();
        let computedSubtotal = 0;
        for (const item of data.items) {
            const product = await Product.findOne({ _id: item.product, ...NOT_DELETED })
                .select('stock name sku price image category variantItems')
                .lean();
            if (!product) {
                return res.status(400).json({ message: 'One of the ordered products no longer exists.' });
            }
            productById.set(String(product._id), product);
            // Variant lines (Phase 10): a variant product can only be
            // ordered as one of its combinations — the line's price
            // and SKU come from the combination, never the caller and
            // never the product's derived mirror. A label sent for a
            // simple product is ignored (the line stays exactly as it
            // always was).
            const variantItem = hasVariants(product)
                ? findVariant(product, item.variant)
                : null;
            if (hasVariants(product) && !variantItem) {
                return res.status(400).json({
                    message: item.variant
                        ? `The variant "${item.variant}" is no longer available for "${product.name}".`
                        : `Please choose a variant for "${product.name}".`,
                });
            }
            // No stock DECISION is taken from this read: between the
            // read and the write another order could take the units.
            // The atomic reservation below is the only stock check —
            // this loop prices the lines. The reservation plan is
            // aggregated here, keyed by product + variant label, so
            // it can never drift from the priced lines.
            const quantity = Number(item.quantity);
            if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999) {
                return res.status(400).json({ message: 'Invalid item quantity — each item quantity must be a whole number between 1 and 999.' });
            }
            const reservationKey = `${String(product._id)}::${variantItem ? variantItem.label : ''}`;
            const existingPlan = reservationQty.get(reservationKey);
            reservationQty.set(reservationKey, {
                product,
                variantLabel: variantItem ? variantItem.label : '',
                qty: (existingPlan?.qty || 0) + quantity,
            });
            const price = variantItem ? Number(variantItem.price) || 0 : Number(product.price) || 0;
            computedSubtotal += price * quantity;
            // The coupon resolver's scoping view of this line: which
            // product, which category it belongs to, what it totals.
            couponLines.push({
                product: product._id,
                category: product.category || null,
                lineTotal: price * quantity,
            });
            pricedItems.push({
                product: product._id,
                name: item.name || product.name,
                sku: variantItem ? variantItem.sku || product.sku : item.sku || product.sku,
                price,
                quantity,
                variant: variantItem ? variantItem.label : undefined,
                image: item.image || product.image || '',
            });
        }
        data.items = pricedItems;
        data.subtotal = Math.round(computedSubtotal * 100) / 100;

        // Coupon (optional): a caller may pass `couponCode` — the admin's
        // Create Order form does. The shared resolver (utils/coupon.js)
        // validates it against the real coupon rules and computes the
        // discount from the items subtotal; any rule failure aborts the
        // order with the resolver's message — no phantom discount is
        // ever stored. Callers that pass no code (the storefront today)
        // skip this entirely and keep their exact previous behaviour.
        const couponCode = typeof data.couponCode === 'string' ? data.couponCode.trim() : '';
        delete data.couponCode;
        // Storefront guest flag (Phase 7): the storefront passes true
        // when the shopper is NOT signed in, so a first-order-only
        // coupon cannot be redeemed by a guest checkout even though
        // placement find-or-creates their account first. Server-owned
        // — never stored on the order.
        const couponGuest = data.couponGuest === true;
        delete data.couponGuest;
        // The coupon-counted marker is server-owned: a fresh order
        // starts uncounted, and the sync after the save records the
        // redemption when the created state is a counted one.
        data.couponCounted = false;
        let appliedCoupon = null;
        let couponFreeShipping = false;
        if (couponCode) {
            const resolved = await resolveCoupon(couponCode, {
                subtotal: data.subtotal,
                userId: data.user,
                lines: couponLines,
                authenticated: !couponGuest,
            });
            appliedCoupon = resolved.coupon;
            couponFreeShipping = Boolean(resolved.freeShipping);
            data.coupon = appliedCoupon._id;
            data.discount = resolved.discount;
        }
        // A discount exists only as a resolved coupon's discount: with
        // no coupon code there is no discount and no coupon reference,
        // whatever the caller sent.
        if (!appliedCoupon) {
            data.discount = 0;
            data.coupon = undefined;
        }
        // Shipping: the shared calculator (utils/shipping) prices
        // the chosen method + delivery option + destination city
        // against the recomputed subtotal — the same numbers the
        // admin form previewed through /shipping-quote, recomputed
        // here so a stale or hostile preview can never set the
        // charge. With NO shipping methods configured the calculator
        // reports `configured: false` and the caller's shippingCost
        // stands exactly as before (a fresh store charges nothing
        // and requires nothing new).
        const shippingConfig = await getShippingConfig();
        const shippingQuote = computeShippingCharge(shippingConfig, {
            subtotal: data.subtotal,
            methodId: data.shippingMethodId,
            deliveryOptionId: data.deliveryOptionId,
            city: data.shippingAddress?.city,
        });
        if (shippingQuote.configured) {
            // A free-shipping coupon zeroes the recorded charge —
            // the same zero the storefront quote showed (parity).
            data.shippingCost = couponFreeShipping ? 0 : shippingQuote.charge;
            data.shippingMethodId = shippingQuote.methodId;
            data.shippingMethodName = shippingQuote.methodName;
            data.deliveryOptionId = shippingQuote.deliveryOptionId;
            data.deliveryOptionName = shippingQuote.deliveryOptionName;
            data.deliveryZoneName = shippingQuote.zoneName;
        } else {
            data.shippingMethodId = '';
            data.shippingMethodName = '';
            data.deliveryOptionId = '';
            data.deliveryOptionName = '';
            data.deliveryZoneName = '';
        }

        // The total is always derived here from the recomputed subtotal
        // (never taken from the caller): subtotal − discount + tax +
        // shipping. Tax stays caller-set — no server-side rule
        // computes it — but it can no longer smuggle a wrong
        // subtotal or discount into the recorded total.
        data.total =
            Math.round(
                (data.subtotal -
                    (Number(data.discount) || 0) +
                    (Number(data.tax) || 0) +
                    (Number(data.shippingCost) || 0)) *
                    100
            ) / 100;

        // The state rule applies from birth: an order created directly
        // in a stock-returned status (cancelled/refunded) never takes
        // stock out and its redemption never counts.
        const bornStatus = data.status || 'pending';
        const stockOut = !statusReturnsStock(bornStatus);

        // ── Placement: reservations + coupon claim + the order ──────
        // The writes below form ONE unit — the order must never exist
        // without its stock out and its redemption counted, nor the
        // reverse. When the deployment's MongoDB supports
        // transactions (Atlas / any replica set), the unit runs in a
        // session transaction (utils/transactions): it commits whole
        // or aborts whole, so even a hard crash mid-sequence leaves
        // nothing partial behind. On a standalone server the SAME
        // steps run sequentially with the manual rollbacks — every
        // step already atomic on its own — exactly as before. A
        // refusal inside the unit is thrown as an Error and answered
        // by the outer catch with the same 400 + message the direct
        // returns produced.
        const placeOrder = async (session) => {
            // ── Atomic stock reservation ────────────────────────────
            // Each product's units are taken with ONE conditional
            // update (stock must still cover the aggregated quantity),
            // so two orders placed at the same moment can never both
            // take the last units or drive the stock negative — the
            // loser fails here and every reservation already made for
            // this order is rolled back before the refusal answers.
            // (Inside a transaction the manual rollback stands down:
            // the abort undoes the reservations itself.)
            const reservations = [];
            const rollbackReservations = async () => {
                if (session) return;
                for (const held of reservations) {
                    if (held.variantLabel) {
                        // eslint-disable-next-line no-await-in-loop
                        await Product.updateOne(
                            { _id: held.id, 'variantItems.label': held.variantLabel },
                            variantStockPipeline(held.variantLabel, held.qty),
                            { updatePipeline: true }
                        );
                    } else {
                        // eslint-disable-next-line no-await-in-loop
                        await Product.updateOne({ _id: held.id }, { $inc: { stock: held.qty } });
                    }
                }
                reservations.length = 0;
            };
            if (stockOut) {
                for (const plan of reservationQty.values()) {
                    const { product, variantLabel, qty } = plan;
                    if (!qty) continue;
                    if (variantLabel) {
                        // Variant reservation: ONE conditional filtered
                        // update — the matched combination must still
                        // hold the units; the product mirror (the sum)
                        // moves in the same write.
                        // eslint-disable-next-line no-await-in-loop
                        const taken = await Product.updateOne(
                            {
                                _id: product._id,
                                ...NOT_DELETED,
                                // The stock condition lives in the QUERY
                                // (via $elemMatch on the one element):
                                // the pipeline only runs when the matched
                                // combination still holds the units, and
                                // it recomputes both mirrors from the
                                // combinations in the same write.
                                variantItems: { $elemMatch: { label: variantLabel, stock: { $gte: qty } } },
                            },
                            variantStockPipeline(variantLabel, -qty),
                            { updatePipeline: true, ...(session ? { session } : {}) }
                        );
                        if (taken.modifiedCount !== 1) {
                            // eslint-disable-next-line no-await-in-loop
                            const fresh = await Product.findOne({ _id: product._id, ...NOT_DELETED })
                                .select('variantItems')
                                .lean();
                            // eslint-disable-next-line no-await-in-loop
                            await rollbackReservations();
                            if (!fresh) {
                                throw new Error('One of the ordered products no longer exists.');
                            }
                            const freshItem = findVariant(fresh, variantLabel);
                            throw new Error(
                                `Not enough stock for "${product.name}" (${variantLabel}) — ${freshItem?.stock ?? 0} left, ${qty} requested.`
                            );
                        }
                        reservations.push({ id: product._id, qty, variantLabel });
                        continue;
                    }
                    // eslint-disable-next-line no-await-in-loop
                    const taken = await Product.updateOne(
                        { _id: product._id, ...NOT_DELETED, stock: { $gte: qty } },
                        { $inc: { stock: -qty } },
                        session ? { session } : undefined
                    );
                    if (taken.modifiedCount !== 1) {
                        // eslint-disable-next-line no-await-in-loop
                        const fresh = await Product.findOne({ _id: product._id, ...NOT_DELETED })
                            .select('stock')
                            .lean();
                        // eslint-disable-next-line no-await-in-loop
                        await rollbackReservations();
                        if (!fresh) {
                            throw new Error('One of the ordered products no longer exists.');
                        }
                        throw new Error(
                            `Not enough stock for "${product.name}" — ${fresh.stock ?? 0} left, ${qty} requested.`
                        );
                    }
                    reservations.push({ id: product._id, qty, variantLabel: '' });
                }
            }

            // ── Atomic coupon claim ─────────────────────────────────
            // The redemption is claimed against the global usage limit
            // with the same one-shot conditional update (see
            // claimCouponUse): under parallel orders the counter can
            // never pass the limit. The claim precedes the save; if
            // the save ultimately fails, the claim and the
            // reservations are released again, so a failed order
            // consumes nothing.
            let couponClaimed = false;
            if (appliedCoupon && stockOut) {
                couponClaimed = await claimCouponUse(appliedCoupon._id, session);
                if (!couponClaimed) {
                    await rollbackReservations();
                    throw new Error('This coupon has reached its usage limit.');
                }
                data.couponCounted = true;
            }

            // Generate the order number here unless the caller supplied one.
            let order = null;
            let lastError = null;
            try {
                // Inside a transaction the save gets ONE attempt: a
                // collision signals OrderNumberRetry and the caller
                // retries the whole unit with a fresh number (below).
                const saveAttempts = session ? 1 : 5;
                for (let attempt = 0; attempt < saveAttempts && !order; attempt++) {
                    try {
                        // eslint-disable-next-line no-await-in-loop
                        order = await new Order({
                            ...data,
                            currency: data.currency || (await Setting.findOne().sort({ createdAt: 1 }).select('general.currency').lean())?.general?.currency || 'PKR',
                            orderNumber: data.orderNumber || generateOrderNumber(),
                        }).save(session ? { session } : undefined);
                    } catch (error) {
                        // 11000 = duplicate key. Only an order-number collision is
                        // worth retrying (with a fresh number); anything else is a
                        // real validation problem.
                        if (error.code === 11000 && !data.orderNumber) {
                            lastError = error;
                            continue;
                        }
                        throw error;
                    }
                }
                if (!order) {
                    if (session && lastError) throw new OrderNumberRetry(lastError);
                    throw lastError || new Error('Could not create the order.');
                }
            } catch (saveError) {
                if (saveError instanceof OrderNumberRetry) throw saveError;
                await rollbackReservations();
                if (couponClaimed && !session) await releaseCouponUse(appliedCoupon._id);
                throw saveError;
            }

            // ── Per-customer limit: the ordinal recount ─────────────
            // The resolver's pre-check races under parallel orders by
            // the SAME customer (both reads count the same prior
            // orders), so once this order exists it is counted in
            // (createdAt, _id) order among the customer's counted
            // orders carrying the coupon: if its ordinal passes the
            // limit, THIS order — and only this order — is rolled
            // back (document removed, claim and reservations
            // released) and the refusal answers. Inside a transaction
            // the throw alone rolls the whole unit back.
            if (appliedCoupon && stockOut && appliedCoupon.perCustomerLimit != null) {
                const countedQuery = Order.find({
                    user: order.user,
                    coupon: appliedCoupon._id,
                    ...NOT_DELETED,
                    status: { $nin: STOCK_RETURNED_STATUSES },
                })
                    .sort({ createdAt: 1, _id: 1 })
                    .select('_id')
                    .lean();
                if (session) countedQuery.session(session);
                const countedOrders = await countedQuery;
                const ordinal =
                    countedOrders.findIndex((entry) => String(entry._id) === String(order._id)) + 1;
                if (ordinal > appliedCoupon.perCustomerLimit) {
                    if (!session) {
                        await Order.deleteOne({ _id: order._id });
                        if (couponClaimed) await releaseCouponUse(appliedCoupon._id);
                        await rollbackReservations();
                    }
                    throw new Error(
                        'This customer has already used this coupon the maximum number of times.'
                    );
                }
            }

            // The stock is already out (the reservation above) and the
            // redemption is already counted (the claim above set the
            // marker to match), so this sync is a no-op safeguard that
            // keeps the state rule in exactly one place.
            if (await syncCouponUse(order, session)) {
                await order.save(session ? { session } : undefined);
            }

            return order;
        };

        let order;
        if (await transactionsSupported()) {
            // The order-number lottery gets the same five attempts
            // the sequential path gives the save alone — each retry
            // is a fresh transaction, and the aborted one left
            // nothing behind, so a retry starts from a clean slate.
            // After the fifth collision the last duplicate-key error
            // answers, exactly as the sequential path answers it.
            let attempt = 0;
            // eslint-disable-next-line no-constant-condition
            while (true) {
                attempt += 1;
                try {
                    // eslint-disable-next-line no-await-in-loop
                    order = await withTransaction(placeOrder);
                    break;
                } catch (error) {
                    if (error instanceof OrderNumberRetry && attempt < 5) continue;
                    throw error instanceof OrderNumberRetry ? error.cause : error;
                }
            }
        } else {
            order = await placeOrder(null);
        }

        // An order created straight into the confirmed (processing)
        // state gets the same auto-assignment the confirm transition
        // runs in updateOrder: the default courier, when the
        // automation is on and no courier was chosen by hand.
        if (
            bornStatus === 'processing' &&
            !order.shippingCarrier &&
            !order.courierId &&
            shippingConfig.autoAssignCourier
        ) {
            const courier = defaultCourier(shippingConfig);
            if (courier) {
                order.shippingCarrier = courier.name;
                order.courierId = courier.id;
                await order.save();
                await logActivity(
                    'STATUS_CHANGE',
                    `Order ${order.orderNumber}: ${courier.name} assigned automatically (default courier)`,
                    { orderId: order._id, customerId: order.user || undefined }
                );
            }
        }

        // An order created straight into the confirmed state books
        // with its courier too — the same auto-booking rule the
        // confirm transition runs in updateOrder (a no-op when no
        // courier rides with the order or booking is off/failed).
        if (bornStatus === 'processing') {
            await maybeAutoBook(order, shippingConfig);
        }

        const userDoc = order.user
            ? await User.findById(order.user).select('firstName lastName email').lean()
            : null;
        await logActivity(
            'PURCHASE',
            `Order ${order.orderNumber} placed by ${customerLabel(userDoc)} — ${await formatStoreMoney(order.total)}`,
            { orderId: order._id, customerId: order.user || undefined }
        );
        if (stockOut) await logLowStockAlerts(order.items);

        // Order confirmation email to the customer. Fail-soft: the
        // helper never throws (no email service configured → logged and
        // skipped), so the order succeeds identically either way. This
        // controller is also the storefront's placement path (it invokes
        // createOrder), so guest checkouts get the same email.
        if (userDoc?.email) {
            await sendOrderConfirmationEmail({
                to: userDoc.email,
                customerName: customerLabel(userDoc),
                order,
            });
        }

        res.status(201).json(order);
    } catch (error) {
        sendError(res, error, 400);
    }
};

// @desc    Update an order (status / payment / fulfilment fields)
// @route   PUT /api/orders/:id
// @access  Admin
const updateOrder = async (req, res) => {
    try {
        let order = await Order.findOne({ _id: req.params.id, ...NOT_DELETED });
        if (!order) {
            return res.status(404).json({ message: 'Order not found' });
        }

        const previousStatus = order.status;
        const nextStatus = req.body.status || previousStatus;

        // The status fields are applied below through an atomic
        // findOneAndUpdate, which runs NO schema validators — an
        // out-of-vocabulary status would persist silently, and the
        // poisoned record then fails whole-record validation far
        // away (the backup restore pre-flight rejects the file as
        // corrupted). Refuse such values here, checked against the
        // schema's own enums so the lists can never drift apart.
        // (Found by the default-deny round's regression: a PUT with
        // status "confirmed" — not this system's word — was stored.)
        for (const field of ['status', 'paymentStatus']) {
            const value = req.body[field];
            if (value !== undefined && !Order.schema.path(field).enumValues.includes(value)) {
                return res.status(400).json({
                    message: field === 'status' ? 'Invalid order status.' : 'Invalid payment status.',
                });
            }
        }

        // Lifecycle matrix (utils/orderTransitions): an invalid jump
        // — delivered → cancelled, shipped → pending, refunded →
        // delivered — is rejected server-side and changes nothing,
        // whichever client sent it (admin edit and batch status both
        // land here). Same-status echoes are not transitions.
        if (!canTransitionOrder(previousStatus, nextStatus)) {
            return res.status(400).json({
                message: `An order that is ${previousStatus} cannot be ${nextStatus}.`,
            });
        }
        if (req.body.paymentStatus !== undefined
            && !canTransitionPayment(order.paymentStatus, req.body.paymentStatus)) {
            return res.status(400).json({
                message: `A payment that is ${order.paymentStatus} cannot be ${req.body.paymentStatus}.`,
            });
        }

        // Only the fields an order update may legitimately change are
        // applied — the lifecycle/payment/shipping surface the admin's
        // edit form sends. Anything else in the body (items, totals,
        // subtotal, discount, coupon, customer, order number) is
        // ignored: those are fixed at creation and guarded by the
        // stock/coupon invariants, so a stray or hostile field can no
        // longer rewrite an order's money or contents after the fact.
        const UPDATABLE_FIELDS = [
            'status',
            'paymentStatus',
            'paymentMethod',
            'paymentId',
            'transactionId',
            'shippingCarrier',
            'courierId',
            'trackingNumber',
            'notes',
            'shippingMethodId',
            'deliveryOptionId',
            'shippingAddress',
            'billingAddress',
        ];
        const updates = {};
        for (const field of UPDATABLE_FIELDS) {
            if (req.body[field] !== undefined) updates[field] = req.body[field];
        }

        // The edit form's shipping choices save like every other
        // fulfilment field. Only the choice + its display-name
        // snapshot move — the charge priced at placement is money
        // history and is never repriced by an edit. A changed id
        // resolves its name from the shipping config; an unchanged
        // echo (even of a since-deleted method) keeps its snapshot.
        if (
            (updates.shippingMethodId !== undefined &&
                updates.shippingMethodId !== (order.shippingMethodId || '')) ||
            (updates.deliveryOptionId !== undefined &&
                updates.deliveryOptionId !== (order.deliveryOptionId || ''))
        ) {
            const config = await getShippingConfig();
            if (updates.shippingMethodId !== undefined &&
                updates.shippingMethodId !== (order.shippingMethodId || '')) {
                const method = (config.methods || []).find((m) => m.id === updates.shippingMethodId);
                updates.shippingMethodName = method?.name || '';
            }
            if (updates.deliveryOptionId !== undefined &&
                updates.deliveryOptionId !== (order.deliveryOptionId || '')) {
                const option = (config.deliveryOptions || []).find((o) => o.id === updates.deliveryOptionId);
                updates.deliveryOptionName = option?.name || '';
            }
        }

        // A hand-typed tracking number records its source, so the
        // shipment section can tell staff-entered numbers from
        // courier-booked ones. Saving the SAME number back (the edit
        // form's echo) changes nothing; clearing the number clears
        // the marker with it.
        if (
            updates.trackingNumber !== undefined &&
            updates.trackingNumber !== (order.trackingNumber || '')
        ) {
            updates.trackingSource = updates.trackingNumber ? 'manual' : '';
        }

        // Fulfilment timestamps follow the status, so the record shows
        // when the parcel actually left / arrived.
        if (nextStatus === 'shipped' && !order.shippedAt) updates.shippedAt = new Date();
        if (nextStatus === 'delivered' && !order.deliveredAt) updates.deliveredAt = new Date();

        // ── Shipping automation (Settings → Shipping toggles) ──────
        // Computed BEFORE the atomic claim so the side effects land
        // in the same write as the status itself:
        //  • Confirming an order (pending → processing) with no
        //    courier yet auto-assigns the default courier.
        //  • Delivering a cash-on-delivery order marks its payment
        //    Paid (the courier collected the cash at the door).
        // Both default ON; a toggle OFF leaves the behaviour exactly
        // as it was before the automation existed. The flags below
        // drive the post-save activity entries — the log lines are
        // written only when the claim actually won.
        let shippingConfig = null;
        let autoAssignedCourier = null;
        let codAutoPaid = false;
        let refundPaymentFlip = false;
        if (nextStatus !== previousStatus) {
            shippingConfig = await getShippingConfig();
            if (
                previousStatus === 'pending' &&
                nextStatus === 'processing' &&
                !order.shippingCarrier &&
                !order.courierId &&
                shippingConfig.autoAssignCourier
            ) {
                const courier = defaultCourier(shippingConfig);
                if (courier) {
                    updates.shippingCarrier = courier.name;
                    updates.courierId = courier.id;
                    autoAssignedCourier = courier;
                }
            }
            if (
                nextStatus === 'delivered' &&
                shippingConfig.codPaidOnDelivery &&
                isCodPayment(order.paymentMethod) &&
                order.paymentStatus !== 'paid'
            ) {
                updates.paymentStatus = 'paid';
                updates.paymentDate = updates.deliveredAt || new Date();
                codAutoPaid = true;
            }
            // Payment state follows a refund, so the pair (status,
            // paymentStatus) never contradicts itself on any surface:
            // a Paid order that is refunded reads Refunded in the
            // admin list AND the customer's account; reversing the
            // refund restores Paid — the exact inverse. The rule
            // yields only to a paymentStatus the request actually
            // CHANGES: the edit form echoes the current value back
            // untouched, and an echo is not a decision.
            const paymentEchoed =
                updates.paymentStatus === undefined || updates.paymentStatus === order.paymentStatus;
            if (paymentEchoed) {
                if (nextStatus === 'refunded' && order.paymentStatus === 'paid') {
                    updates.paymentStatus = 'refunded';
                    refundPaymentFlip = true;
                } else if (previousStatus === 'refunded' && order.paymentStatus === 'refunded') {
                    updates.paymentStatus = 'paid';
                    refundPaymentFlip = true;
                }
            }
        }

        // A status change is claimed ATOMICALLY: the conditional
        // update only lands while the stored status is still the one
        // this request read, so when two updates race the same
        // transition (a double-click, two staff members), exactly one
        // of them wins and runs the stock/coupon side effects. The
        // loser answers with the order as it now stands and moves
        // nothing — a cancel can never return the same units twice.
        //
        // The claim and its paired adjustments (coupon counter, then
        // stock) run as ONE unit — inside a MongoDB transaction when
        // the deployment supports it (utils/transactions), so a hard
        // crash between the claim and the adjustments can no longer
        // leave them split; on a standalone server the same steps run
        // sequentially, each already atomic on its own, exactly as
        // before. The activity log and the status email stay outside
        // the unit — they are notifications ABOUT the change, not
        // part of it, and both are fail-soft.
        let updated;
        if (nextStatus !== previousStatus) {
            const outcome = await withTransaction(async (session) => {
                const claimed = await Order.findOneAndUpdate(
                    { _id: req.params.id, ...NOT_DELETED, status: previousStatus },
                    { $set: updates },
                    { new: true, ...(session ? { session } : {}) }
                );
                if (!claimed) return { lost: true };

                // The coupon redemption follows the state rule:
                // entering cancelled/refunded releases it, leaving
                // re-records it (no limit re-check — the use was
                // legitimate when made), moving inside the set
                // changes nothing. The marker on the order makes
                // each crossing happen exactly once.
                if (await syncCouponUse(claimed, session)) {
                    await claimed.save(session ? { session } : undefined);
                }

                // Stock follows the same rule, crossing the boundary
                // of the stock-returned set: entering it (cancelled
                // OR refunded) returns the reserved units, LEAVING it
                // takes them back out — the exact inverse, mirroring
                // how a trash restore re-reserves. Moving inside the
                // set (cancelled ↔ refunded) moves nothing: the units
                // are already back.
                const wasReturned = statusReturnsStock(previousStatus);
                const isReturned = statusReturnsStock(nextStatus);
                if (isReturned && !wasReturned) {
                    await adjustStock(claimed.items, +1, session);
                } else if (wasReturned && !isReturned) {
                    await adjustStock(claimed.items, -1, session);
                }
                return { order: claimed };
            });
            if (outcome.lost) {
                const current = await Order.findOne({ _id: req.params.id, ...NOT_DELETED });
                if (!current) {
                    return res.status(404).json({ message: 'Order not found' });
                }
                return res.json(await presentOrder(current));
            }
            order = outcome.order;
            updated = outcome.order;
        } else {
            for (const [field, value] of Object.entries(updates)) order[field] = value;
            updated = await order.save();

            // The coupon redemption follows the state rule on EVERY
            // update — on a non-status update only the marker can
            // need pinning (the counted state cannot change without
            // a status change), and the save below is that pin.
            if (await syncCouponUse(order)) {
                await order.save();
            }
        }

        if (nextStatus !== previousStatus) {
            // Phase C, PC2-02: this is a STAFF-driven change (the
            // request carries the staff member) — record WHO acted.
            // The courier-sync entries further down are system-driven
            // and correctly carry no actor.
            const staffExtra = actorExtra(req, 'Orders', 'Order', order._id);
            await logActivity(
                'STATUS_CHANGE',
                `Order ${order.orderNumber} status changed from ${previousStatus} to ${nextStatus}`,
                { orderId: order._id, customerId: order.user || undefined },
                staffExtra
            );
            if (autoAssignedCourier) {
                await logActivity(
                    'STATUS_CHANGE',
                    `Order ${order.orderNumber}: ${autoAssignedCourier.name} assigned automatically (default courier)`,
                    { orderId: order._id, customerId: order.user || undefined },
                    staffExtra
                );
            }
            if (codAutoPaid) {
                await logActivity(
                    'STATUS_CHANGE',
                    `Order ${order.orderNumber}: Payment marked Paid automatically — COD collected on delivery`,
                    { orderId: order._id, customerId: order.user || undefined },
                    staffExtra
                );
            }
            if (refundPaymentFlip) {
                await logActivity(
                    'STATUS_CHANGE',
                    `Order ${order.orderNumber}: Payment marked ${nextStatus === 'refunded' ? 'Refunded' : 'Paid'} automatically — follows the refund status`,
                    { orderId: order._id, customerId: order.user || undefined },
                    staffExtra
                );
            }

            // Confirming the order also books its shipment with the
            // assigned courier when that courier's profile allows it
            // (auto-booking, utils/courierBooking) — fail-soft and
            // AFTER the claim, so a booking problem can never touch
            // the order itself. Runs before the status email so the
            // presented order already carries the number.
            if (previousStatus === 'pending' && nextStatus === 'processing') {
                await maybeAutoBook(order, shippingConfig || (await getShippingConfig()));
            }

            // Status-update email to the customer (fail-soft, like the
            // confirmation — see createOrder). A shipped order's email
            // carries the courier tracking link when one can be built.
            const userDoc = order.user
                ? await User.findById(order.user).select('firstName lastName email').lean()
                : null;
            if (userDoc?.email) {
                const config = shippingConfig || (await getShippingConfig());
                await sendOrderStatusEmail({
                    to: userDoc.email,
                    customerName: customerLabel(userDoc),
                    order: updated,
                    previousStatus,
                    trackingUrl: trackingUrlFor(findCourier(config, updated), updated.trackingNumber),
                });
            }

            // Landing on Delivered also invites the customer to
            // review what they bought — exactly once per order.
            if (nextStatus === 'delivered') {
                await maybeSendReviewRequest(updated);
            }
        }

        res.json(await presentOrder(updated));
    } catch (error) {
        sendError(res, error, 400);
    }
};

// @desc    Delete an order (soft — Settings → Deleted Items)
// @route   DELETE /api/orders/:id
// @access  Admin
const deleteOrder = async (req, res) => {
    try {
        // The trash stamp lands ATOMICALLY: the conditional update
        // only matches a still-live order, so two deletes racing (a
        // double-click, two staff members) produce exactly one winner
        // — the loser answers 404 and the stock below can never be
        // returned twice. (Orders carry no tombstoned unique values,
        // so this stamp is the whole of applySoftDelete for them.)
        //
        // The stamp and its paired adjustments (stock return, coupon
        // release) run as ONE unit — inside a MongoDB transaction
        // when the deployment supports it (utils/transactions), so a
        // hard crash between them can no longer leave them split; on
        // a standalone server the same steps run sequentially, each
        // already atomic on its own, exactly as before.
        const outcome = await withTransaction(async (session) => {
            const claimed = await Order.findOneAndUpdate(
                { _id: req.params.id, ...NOT_DELETED },
                { $set: { deletedAt: new Date(), deletedBy: req.user?._id || null } },
                { new: true, ...(session ? { session } : {}) }
            );
            if (!claimed) return { lost: true };

            // A deleted live order frees its stock again; a cancelled
            // or refunded order already returned it when it entered
            // that status. Restoring the order (Settings → Deleted
            // Items) takes the stock back out — the exact inverse,
            // run by the trash controller.
            if (!statusReturnsStock(claimed.status)) {
                await adjustStock(claimed.items, +1, session);
            }

            // Trashing also releases the order's coupon redemption —
            // the redemption counts only while the order is live (the
            // state rule). Restoring the order re-records it.
            if (await syncCouponUse(claimed, session)) {
                await claimed.save(session ? { session } : undefined);
            }
            return { order: claimed };
        });
        if (outcome.lost) {
            return res.status(404).json({ message: 'Order not found' });
        }

        res.json({ message: 'Order removed successfully' });
    } catch (error) {
        sendError(res, error, 500);
    }
};

// @desc    Shipping choices for the order screens (couriers,
// methods, delivery options — active entries only, no credentials)
// @route   GET /api/orders/shipping-options
// @access  Admin (Orders view)
const getShippingOptions = async (req, res) => {
    try {
        const config = await getShippingConfig();
        res.json({
            configured: config.methods.some((method) => method.isActive !== false),
            couriers: config.couriers
                .filter((courier) => courier.isActive !== false)
                .map((courier) => ({ id: courier.id, name: courier.name })),
            methods: config.methods
                .filter((method) => method.isActive !== false)
                .map((method) => ({
                    id: method.id,
                    name: method.name,
                    charge: method.charge,
                    freeAbove: method.freeAbove ?? null,
                    estimatedDays: method.estimatedDays || '',
                })),
            deliveryOptions: config.deliveryOptions
                .filter((option) => option.isActive !== false)
                .map((option) => ({
                    id: option.id,
                    name: option.name,
                    chargeAdjustment: option.chargeAdjustment || 0,
                    isPickup: Boolean(option.isPickup),
                })),
            defaults: {
                courierId: config.defaultCourierId,
                methodId: config.defaultMethodId,
                deliveryOptionId: config.defaultDeliveryOptionId,
            },
        });
    } catch (error) {
        sendError(res, error, 500);
    }
};

// @desc    Shipping quote for the Create Order form — the shared
// calculator over the form's current lines + choices. Advisory
// only: createOrder recomputes the same numbers at placement.
// @route   POST /api/orders/shipping-quote
// @access  Admin (Orders create)
const shippingQuote = async (req, res) => {
    try {
        const { items, shippingMethodId, deliveryOptionId, city } = req.body || {};
        let subtotal = 0;
        for (const item of Array.isArray(items) ? items : []) {
            if (!item?.product || !item?.quantity) continue;
            const quantity = Number(item.quantity);
            if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999) {
                return res.status(400).json({ message: 'Invalid item quantity — each item quantity must be a whole number between 1 and 999.' });
            }
            // eslint-disable-next-line no-await-in-loop
            const product = await Product.findOne({ _id: item.product, ...NOT_DELETED })
                .select('name price variantItems')
                .lean();
            if (!product) continue;
            // Variant lines price from their combination, exactly as
            // createOrder will charge — never the cheapest-combination
            // mirror the product's own price carries.
            const variantItem = hasVariants(product) ? findVariant(product, item.variant) : null;
            if (hasVariants(product) && !variantItem) {
                return res.status(400).json({
                    message: item.variant
                        ? `The variant "${item.variant}" is no longer available for "${product.name}".`
                        : `Please choose a variant for "${product.name}".`,
                });
            }
            const price = variantItem ? Number(variantItem.price) || 0 : Number(product.price) || 0;
            subtotal += price * quantity;
        }
        subtotal = Math.round(subtotal * 100) / 100;
        const config = await getShippingConfig();
        const quote = computeShippingCharge(config, {
            subtotal,
            methodId: shippingMethodId,
            deliveryOptionId,
            city,
        });
        res.json({
            subtotal,
            configured: quote.configured,
            shippingCharge: quote.configured ? quote.charge : 0,
            methodId: quote.methodId || '',
            methodName: quote.methodName || '',
            deliveryOptionId: quote.deliveryOptionId || '',
            deliveryOptionName: quote.deliveryOptionName || '',
            zoneName: quote.zoneName || '',
            freeApplied: Boolean(quote.freeApplied),
            total: Math.round((subtotal + (quote.configured ? quote.charge : 0)) * 100) / 100,
        });
    } catch (error) {
        sendError(res, error, 400);
    }
};

// ── Courier tracking sync ──────────────────────────────────────────
// The forward-only ladder a courier report may climb: a report can
// advance an order, never pull it back.
const SYNC_ORDER_RANK = { pending: 0, processing: 1, shipped: 2, delivered: 3 };
const SYNC_COURIER_RANK = { shipped: 2, out_for_delivery: 2.5, delivered: 3 };

// ── Review-request email ────────────────────────────────────────
// Sent exactly once per order, when it reaches Delivered — from
// either path that can land the transition (the staff update
// above, the courier sync below). The send is claimed atomically
// on the order's reviewRequestSentAt stamp BEFORE mailing, so
// two racing transitions can never invite twice; a failed or
// unconfigured send releases the claim again, so the invitation
// is not burned by a mail outage. Fail-soft throughout: nothing
// here may break the status update that triggered it.
const storefrontBaseUrl = () =>
    (process.env.STOREFRONT_URL || 'https://storefront-gilt-xi.vercel.app').replace(/\/+$/, '');

const maybeSendReviewRequest = async (order) => {
    try {
        if (!order || order.reviewRequestSentAt) return;
        const claimed = await Order.findOneAndUpdate(
            {
                _id: order._id,
                $or: [{ reviewRequestSentAt: null }, { reviewRequestSentAt: { $exists: false } }],
            },
            { $set: { reviewRequestSentAt: new Date() } },
            { new: true }
        );
        if (!claimed) return;
        order.reviewRequestSentAt = claimed.reviewRequestSentAt;
        const userDoc = order.user
            ? await User.findById(order.user).select('firstName lastName email').lean()
            : null;
        if (!userDoc?.email) return;
        const productIds = [...new Set((order.items || []).map((item) => String(item.product)).filter(Boolean))];
        const products = productIds.length
            ? await Product.find({ _id: { $in: productIds } }).select('slug').lean()
            : [];
        const slugById = new Map(products.map((p) => [String(p._id), p.slug]));
        const base = storefrontBaseUrl();
        const items = (order.items || [])
            .map((item) => {
                const slug = slugById.get(String(item.product));
                return slug ? { name: item.name, url: `${base}/product/${slug}` } : null;
            })
            .filter(Boolean);
        const sent = await sendReviewRequestEmail({
            to: userDoc.email,
            customerName: customerLabel(userDoc),
            order,
            items,
        });
        if (!sent) {
            // No mail service connected (or the provider refused):
            // release the claim so a later transition can retry —
            // the invitation itself was never delivered.
            await Order.updateOne({ _id: order._id }, { $set: { reviewRequestSentAt: null } });
            order.reviewRequestSentAt = null;
        }
    } catch (error) {
        console.error(`[email] Review request for order ${order?.orderNumber} failed: ${error.message}`);
    }
};

/**
 * Runs a status transition ARRIVED FROM courier tracking with the
 * full delivered/shipped side-effect set — stamps, the COD
 * auto-paid rule, the activity entries and the customer email —
 * exactly as a staff-driven change to the same status behaves.
 */
const transitionViaSync = async (order, targetStatus, config) => {
    const previousStatus = order.status;
    // The courier ladder obeys the same lifecycle matrix as staff
    // edits, and the transition is claimed atomically from the
    // status this sync read — a racing cancel/refund wins and the
    // courier report changes nothing.
    if (!canTransitionOrder(previousStatus, targetStatus)) return false;
    const updates = { status: targetStatus };
    if (targetStatus === 'shipped' && !order.shippedAt) updates.shippedAt = new Date();
    let codAutoPaid = false;
    if (targetStatus === 'delivered') {
        if (!order.deliveredAt) updates.deliveredAt = new Date();
        if (
            config.codPaidOnDelivery &&
            isCodPayment(order.paymentMethod) &&
            order.paymentStatus !== 'paid'
        ) {
            updates.paymentStatus = 'paid';
            updates.paymentDate = updates.deliveredAt || order.deliveredAt || new Date();
            codAutoPaid = true;
        }
    }
    const claimed = await Order.findOneAndUpdate(
        { _id: order._id, ...NOT_DELETED, status: previousStatus },
        { $set: updates },
        { new: true },
    );
    if (!claimed) return false;
    Object.assign(order, updates);
    await logActivity(
        'STATUS_CHANGE',
        `Order ${order.orderNumber} status changed from ${previousStatus} to ${targetStatus} (courier tracking sync)`,
        { orderId: order._id, customerId: order.user || undefined }
    );
    if (codAutoPaid) {
        await logActivity(
            'STATUS_CHANGE',
            `Order ${order.orderNumber}: Payment marked Paid automatically — COD collected on delivery`,
            { orderId: order._id, customerId: order.user || undefined }
        );
    }
    const userDoc = order.user
        ? await User.findById(order.user).select('firstName lastName email').lean()
        : null;
    if (userDoc?.email) {
        await sendOrderStatusEmail({
            to: userDoc.email,
            customerName: customerLabel(userDoc),
            order,
            previousStatus,
            trackingUrl: trackingUrlFor(findCourier(config, order), order.trackingNumber),
        });
    }
    // A courier-reported delivery invites a review too — the same
    // exactly-once rule as a staff-marked delivery.
    if (targetStatus === 'delivered') {
        await maybeSendReviewRequest(order);
    }
    return true;
};

/**
 * Syncs ONE order against its courier and reports the outcome as
 * { success, changed, message } — shared by the single-order and
 * sync-all endpoints. Every outcome that touches the record (an
 * advance, an out-for-delivery or returned report) is written to
 * the activity log; plain failures answer with the adapter's
 * human message and change nothing.
 */
const syncOneOrder = async (order, config) => {
    if (['cancelled', 'refunded', 'delivered'].includes(order.status)) {
        return {
            success: true,
            changed: false,
            message: `Order is already ${order.status} — nothing to sync.`,
        };
    }
    if (!String(order.trackingNumber || '').trim()) {
        return {
            success: false,
            changed: false,
            message: 'Add a tracking number to this order before syncing.',
        };
    }
    const courier = findCourier(config, order);
    if (!courier) {
        return {
            success: false,
            changed: false,
            message: 'Assign a courier to this order before syncing tracking.',
        };
    }
    const result = await getTrackingStatus(courier, order.trackingNumber);
    if (!result.ok) {
        return { success: false, changed: false, message: result.message };
    }
    if (result.status === 'unknown') {
        return {
            success: true,
            changed: false,
            message: `${courier.name} has not reported a recognizable status for this shipment yet.`,
        };
    }
    if (result.status === 'returned') {
        await logActivity(
            'STATUS_CHANGE',
            `Order ${order.orderNumber}: ${courier.name} reports the shipment was returned`,
            { orderId: order._id, customerId: order.user || undefined }
        );
        return {
            success: true,
            changed: false,
            message: `${courier.name} reports this shipment was returned. The order status was left unchanged — review it and refund or reship as needed.`,
        };
    }
    if (SYNC_COURIER_RANK[result.status] <= SYNC_ORDER_RANK[order.status]) {
        return {
            success: true,
            changed: false,
            message: `Tracking has not moved past the order's current status — nothing changed.`,
        };
    }
    if (result.status === 'out_for_delivery') {
        await logActivity(
            'STATUS_CHANGE',
            `Order ${order.orderNumber} is out for delivery (${courier.name})`,
            { orderId: order._id, customerId: order.user || undefined }
        );
        return {
            success: true,
            changed: false,
            message: `${courier.name} reports the parcel is out for delivery.`,
        };
    }
    const moved = await transitionViaSync(order, result.status, config);
    if (!moved) {
        return {
            success: true,
            changed: false,
            message: 'The order status changed while tracking was syncing — nothing was overwritten.',
        };
    }
    return {
        success: true,
        changed: true,
        message:
            result.status === 'delivered'
                ? 'Order marked delivered from courier tracking.'
                : 'Order marked shipped from courier tracking.',
    };
};

// @desc    Sync one order's status from its courier
// @route   POST /api/orders/:id/sync-tracking
// @access  Admin (Orders edit)
const syncOrderTracking = async (req, res) => {
    try {
        const order = await Order.findOne({ _id: req.params.id, ...NOT_DELETED });
        if (!order) {
            return res.status(404).json({ message: 'Order not found' });
        }
        const config = await getShippingConfig();
        const outcome = await syncOneOrder(order, config);
        res.json({ ...outcome, order: await presentOrder(order) });
    } catch (error) {
        sendError(res, error, 400);
    }
};

// @desc    Sync every open shipped order against its courier
// @route   POST /api/orders/sync-tracking
// @access  Admin (Orders edit)
const syncAllOrderTracking = async (req, res) => {
    try {
        const config = await getShippingConfig();
        const orders = await Order.find({
            ...NOT_DELETED,
            status: 'shipped',
            trackingNumber: { $nin: [null, ''] },
        });
        const results = [];
        let advanced = 0;
        let delivered = 0;
        let failed = 0;
        for (const order of orders) {
            // eslint-disable-next-line no-await-in-loop
            const outcome = await syncOneOrder(order, config);
            if (!outcome.success) failed += 1;
            if (outcome.changed) {
                advanced += 1;
                if (order.status === 'delivered') delivered += 1;
            }
            results.push({ orderNumber: order.orderNumber, ...outcome });
        }
        res.json({
            success: true,
            checked: orders.length,
            advanced,
            delivered,
            unchanged: orders.length - advanced - failed,
            failed,
            results,
        });
    } catch (error) {
        sendError(res, error, 400);
    }
};

// @desc    Refund an order's captured payment through Stripe for
//          real (Phase 6 — until now "Refunded" was bookkeeping
//          only and no money ever moved). FULL refund of the order
//          total is the scope: the order model carries a single
//          captured payment for the full total, so a partial
//          refund would leave paymentStatus with no honest value.
//          TRUTH RULE: paymentStatus becomes 'refunded' ONLY when
//          Stripe's refund status is 'succeeded'; a 'pending'
//          refund is recorded as pending and the order stays Paid
//          until a refund webhook settles it. The fulfilment
//          status is never touched — money and fulfilment are
//          separate axes, exactly as the internal refund path
//          keeps them (it flips paymentStatus only as a follower
//          of a status change the operator made explicitly).
//          A legacy order already marked refunded internally
//          (paymentStatus 'refunded', no refundId) is refundable
//          here too: the real refund reconciles the record.
// @route   POST /api/orders/:id/stripe-refund
// @access  Admin (Orders edit — the same permission as every other
//          order payment mutation, e.g. tracking sync / PUT update)
const refundOrderViaStripe = async (req, res) => {
    try {
        const order = await Order.findOne({ _id: req.params.id, ...NOT_DELETED });
        if (!order) {
            return res.status(404).json({ message: 'Order not found' });
        }
        if (!isStripePaymentMethod(order.paymentMethod) || !String(order.paymentId || '').trim()) {
            return res.status(400).json({
                message: 'This order was not paid through Stripe, so there is no Stripe payment to refund.',
            });
        }
        if (!['paid', 'refunded'].includes(order.paymentStatus)) {
            return res.status(400).json({
                message: 'This order has not been paid, so there is nothing to refund.',
            });
        }
        if (order.status === 'cancelled') {
            return res.status(400).json({ message: 'This order was cancelled.' });
        }
        // Shared capped settlement (utils/gatewayRefund): atomic
        // claim, remaining-refundable cap, deterministic idempotency
        // key, cumulative recording. Already fully refunded answers
        // with the order as it stands — never a second refund.
        const { executeGatewayRefund } = require('../utils/gatewayRefund');
        let result;
        try {
            result = await executeGatewayRefund(order, 'stripe');
        } catch (error) {
            return sendError(res, error, error.statusCode || 400);
        }
        const settled = result.order || order;
        if (result.outcome === 'done') {
            await logActivity(
                'STATUS_CHANGE',
                settled.refundStatus === 'succeeded'
                    ? `Order ${settled.orderNumber}: Refunded through Stripe — ${settled.refundId}`
                    : settled.refundStatus === 'failed'
                      ? `Order ${settled.orderNumber}: Stripe refund failed — ${settled.refundId}`
                      : `Order ${settled.orderNumber}: Stripe refund pending — ${settled.refundId}`,
                { orderId: settled._id, customerId: settled.user || undefined },
                actorExtra(req, 'Orders', 'Order', settled._id)
            );
        }
        return res.json(await presentOrder(settled));
    } catch (error) {
        return sendError(res, error, 400);
    }
};

/**
 * The automatic-expiry cancel (Phase 13) — the SAME transition unit
 * updateOrder runs for a manual cancel, driven by the system instead
 * of a staff request: the status is claimed atomically (only while
 * the stored status AND paymentStatus are still the ones re-read
 * here), then the coupon sync and the stock return run inside the
 * same transaction, so every side effect — stock back per line
 * (variants included, via adjustStock), coupon redemption released
 * (via syncCouponUse and its counted marker) — is identical to a
 * manual cancel, exactly once.
 *
 * The caller (the sweep) pre-filters candidates, but eligibility is
 * RE-VERIFIED here against a fresh read, and the claim re-checks
 * paymentStatus in its filter: a webhook that lands between the
 * sweep's scan and this call flips the order to paid and the claim
 * simply misses — the order is skipped, never cancelled under a
 * payment. Outcomes: 'cancelled' | 'paid' (payment state moved) |
 * 'state' (fulfilment state moved out of the cancellable set) |
 * 'gone' (deleted/missing) | 'lost' (a racing transition won).
 */
const cancelOrderForExpiry = async (orderId, windowHours) => {
    const fresh = await Order.findOne({ _id: orderId, ...NOT_DELETED });
    if (!fresh) return { outcome: 'gone' };
    if (fresh.paymentStatus !== 'pending' || fresh.paymentDate) {
        return { outcome: 'paid', order: fresh };
    }
    if (!['pending', 'processing'].includes(fresh.status)
        || !canTransitionOrder(fresh.status, 'cancelled')) {
        return { outcome: 'state', order: fresh };
    }
    const previousStatus = fresh.status;
    const note = `Auto-cancelled: payment not received within ${windowHours} hours`;
    const adminNote = fresh.adminNote ? `${fresh.adminNote}\n${note}` : note;

    const outcome = await withTransaction(async (session) => {
        const claimed = await Order.findOneAndUpdate(
            { _id: fresh._id, ...NOT_DELETED, status: previousStatus, paymentStatus: 'pending' },
            { $set: { status: 'cancelled', adminNote } },
            { new: true, ...(session ? { session } : {}) }
        );
        if (!claimed) return { lost: true };
        if (await syncCouponUse(claimed, session)) {
            await claimed.save(session ? { session } : undefined);
        }
        await adjustStock(claimed.items, +1, session);
        return { order: claimed };
    });
    if (outcome.lost) return { outcome: 'lost', order: fresh };

    const cancelled = outcome.order;
    await logActivity(
        'STATUS_CHANGE',
        `Order ${cancelled.orderNumber} auto-cancelled — payment not received within ${windowHours} hours (system)`,
        { orderId: cancelled._id, customerId: cancelled.user || undefined },
        { module: 'Orders', resource: 'order', resourceId: cancelled._id }
    );
    // The same fail-soft status email a manual cancel sends.
    const userDoc = cancelled.user
        ? await User.findById(cancelled.user).select('firstName lastName email').lean()
        : null;
    if (userDoc?.email) {
        const config = await getShippingConfig();
        await sendOrderStatusEmail({
            to: userDoc.email,
            customerName: customerLabel(userDoc),
            order: cancelled,
            previousStatus,
            trackingUrl: trackingUrlFor(findCourier(config, cancelled), cancelled.trackingNumber),
        });
    }
    return { outcome: 'cancelled', order: cancelled };
};


// @route POST /api/orders/:id/paypal-refund — real PayPal refund (mirrors Stripe).
const refundOrderViaPaypal = async (req, res) => {
    try {
        const { isPaypalPaymentMethod } = require('../utils/paypalPay');
        const { executeGatewayRefund } = require('../utils/gatewayRefund');
        const order = await Order.findOne({ _id: req.params.id, ...NOT_DELETED });
        if (!order) return res.status(404).json({ message: 'Order not found' });
        if (!isPaypalPaymentMethod(order.paymentMethod) || !String(order.paymentId || '').trim()) return res.status(400).json({ message: 'This order was not paid through PayPal, so there is no PayPal payment to refund.' });
        if (!['paid', 'refunded'].includes(order.paymentStatus)) return res.status(400).json({ message: 'This order has not been paid, so there is nothing to refund.' });
        if (order.status === 'cancelled') return res.status(400).json({ message: 'This order was cancelled.' });
        let result;
        try { result = await executeGatewayRefund(order, 'paypal'); } catch (e) { return sendError(res, e, e.statusCode || 400); }
        if (result.outcome === 'done' && result.order) await logActivity('STATUS_CHANGE', `Order ${result.order.orderNumber}: PayPal refund ${result.order.refundStatus} — ${result.order.refundId || ''}`, { orderId: result.order._id, customerId: result.order.user || undefined }, actorExtra(req, 'Orders', 'Order', result.order._id));
        return res.json(await presentOrder(result.order));
    } catch (error) { return sendError(res, error, 400); }
};

module.exports = {
    getOrders,
    getOrderById,
    createOrder,
    updateOrder,
    cancelOrderForExpiry,
    refundOrderViaStripe,
    refundOrderViaPaypal,
    deleteOrder,
    getShippingOptions,
    shippingQuote,
    syncOrderTracking,
    syncAllOrderTracking,
    // Shared with the Deleted Items restore, which re-reserves the
    // stock a soft delete returned and re-records the coupon
    // redemption it released.
    adjustStock,
    statusReturnsStock,
    syncCouponUse
};
