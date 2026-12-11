// Reports (Phase 12, REPORT B15) — accountant-ready figures computed
// from REAL orders only. Every definition is the one the dashboard
// already uses (controllers/dashboardController.js), never a parallel
// invention:
//   • Revenue counts an order's money only while its status is
//     neither 'cancelled' nor 'refunded' (the dashboard's
//     revenueTotalSum rule).
//   • Order COUNTS follow the dashboard's other rule: every order
//     except cancelled counts (a refunded order still happened).
//   • Days are STORE days (utils/storeTime) — the window opens at
//     store-timezone midnight of `from` and closes at store midnight
//     after `to`, exactly like the dashboard revenue-range and the
//     Activity history.
// Money identity per counted order: total = subtotal − discount +
// tax + shippingCost, so Net Revenue below reconciles line by line:
// grossRevenue − refunds, where grossRevenue = grossSales −
// discounts + taxCollected + shippingCharged.
//
// Refunds are read from the records that actually moved money, with
// no double counting:
//   • Completed returns (Phase 11): Return.refundAmount, bucketed by
//     the day the return COMPLETED (completedAt). When such a refund
//     went through Stripe, the same money is ALSO mirrored onto the
//     order (refundAmount / returnsRefundedTotal) — it is counted
//     here once, from the Return record.
//   • Refunded orders: an order whose status is 'refunded'. Its
//     refund basis is Stripe's recorded refundAmount when a succeeded
//     Stripe refund exists (Phase 6), otherwise the order total (the
//     status itself is the store's full-refund assertion — partial
//     refunds never set this status). The part already explained by
//     completed returns (returnsRefundedTotal) is subtracted so a
//     return-driven refund is never counted twice.
// COD "collected" is the order's own payment record: a delivered COD
// order counts as collected exactly while paymentStatus is 'paid' —
// set by the COD auto-paid-on-delivery rule (utils/shipping config
// codPaidOnDelivery) or by a staff member marking it paid. There is
// no separate courier-remittance record in the data, so none is
// invented.
//
// Row order (owner's rule for every date-ordered list): NEWEST
// FIRST — breakdown buckets descend by period and the COD unpaid
// list descends by delivery day. The export renders this same
// object, so sheet and screen always agree on the order too.
const ExcelJS = require('exceljs');
const { Order, Setting } = require('../models');
const Return = require('../models/Return');
const { NOT_DELETED } = require('../utils/softDelete');
const { sendError } = require('../utils/apiError');
const { isCodPayment } = require('../utils/shipping');
const {
    DAY_MS,
    dayInTimezone,
    addDaysToDayKey,
    tzMidnightUtc,
} = require('../utils/storeTime');

const round2 = (value) => Math.round((Number(value) || 0) * 100) / 100;

const storeTimeZoneOf = (settingsDoc) =>
    settingsDoc?.general?.timeZone || 'Asia/Karachi';

const isDayKey = (value) =>
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    addDaysToDayKey(value, 0) === value;

// Monday of the store week containing a day key (calendar math on the
// key itself, like every other helper in storeTime).
const weekStartDayKey = (dayKey) => {
    const [y, m, d] = dayKey.split('-').map(Number);
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = Sunday
    return addDaysToDayKey(dayKey, -((dow + 6) % 7));
};

/** The refunded amount of ONE status-'refunded' order that is NOT
 *  already explained by its completed returns (see header). */
const orderLevelRefund = (order) => {
    const basis =
        order.refundStatus === 'succeeded' && order.refundAmount != null
            ? Number(order.refundAmount) || 0
            : Number(order.total) || 0;
    return Math.max(0, basis - (Number(order.returnsRefundedTotal) || 0));
};

const personName = (user) => {
    if (!user || typeof user !== 'object') return '';
    const name = `${user.firstName || ''} ${user.lastName || ''}`.trim();
    return name || user.username || user.email || '';
};

/**
 * Computes the full report for a window. `from`/`to` are store day
 * keys, or both null for All Dates. Returns the JSON the admin page
 * renders; the export handler renders the same object to xlsx, so
 * the sheet can never disagree with the screen.
 */
const computeReports = async (from, to) => {
    const settingsDoc = await Setting.findOne()
        .sort({ createdAt: 1 })
        .select('general.timeZone')
        .lean();
    const storeTz = storeTimeZoneOf(settingsDoc);
    const todayKey = dayInTimezone(new Date(), storeTz);

    const bounded = Boolean(from && to);
    const windowQuery = bounded
        ? {
              createdAt: {
                  $gte: tzMidnightUtc(from, storeTz),
                  $lt: tzMidnightUtc(addDaysToDayKey(to, 1), storeTz),
              },
          }
        : {};

    const [orders, completedReturns] = await Promise.all([
        Order.find({ ...windowQuery, ...NOT_DELETED })
            .populate('user', 'firstName lastName username email')
            .sort({ createdAt: 1 })
            .lean(),
        // Completed returns are bucketed by their completion day,
        // which can differ from the order's day — they are fetched
        // against the same store-day window on completedAt.
        Return.find({
            status: 'completed',
            ...(bounded
                ? {
                      completedAt: {
                          $gte: tzMidnightUtc(from, storeTz),
                          $lt: tzMidnightUtc(addDaysToDayKey(to, 1), storeTz),
                      },
                  }
                : {}),
        }).lean(),
    ]);

    const isCounted = (o) => o.status !== 'cancelled' && o.status !== 'refunded';
    const counted = orders.filter(isCounted);

    const sum = (rows, get) => round2(rows.reduce((acc, r) => acc + (Number(get(r)) || 0), 0));

    const grossSales = sum(counted, (o) => o.subtotal);
    const discounts = sum(counted, (o) => o.discount);
    const taxCollected = sum(counted, (o) => o.tax);
    const shippingCharged = sum(counted, (o) => o.shippingCost);
    const grossRevenue = sum(counted, (o) => o.total);

    const returnsRefunds = sum(completedReturns, (r) => r.refundAmount);
    const refundedOrders = orders.filter((o) => o.status === 'refunded');
    const orderRefunds = sum(refundedOrders, orderLevelRefund);
    const refundsTotal = round2(returnsRefunds + orderRefunds);
    const netRevenue = round2(grossRevenue - refundsTotal);
    const averageOrderValue = counted.length ? round2(grossRevenue / counted.length) : 0;

    // ── Breakdown buckets ────────────────────────────────────────
    // Per-day while the period is short enough to read (≤ 62 days),
    // per store-week (Monday start) beyond that. All Dates spans
    // from the earliest order in the data to today.
    let spanFrom = from;
    let spanTo = to;
    if (!bounded) {
        spanFrom = orders.length
            ? dayInTimezone(orders[0].createdAt, storeTz)
            : todayKey;
        spanTo = todayKey;
    }
    const spanDays =
        Math.round((Date.parse(`${spanTo}T00:00:00Z`) - Date.parse(`${spanFrom}T00:00:00Z`)) / DAY_MS) + 1;
    const granularity = spanDays > 62 ? 'week' : 'day';
    const bucketKeyOf = (dayKey) => (granularity === 'week' ? weekStartDayKey(dayKey) : dayKey);

    const buckets = new Map();
    const bucketFor = (dayKey) => {
        const key = bucketKeyOf(dayKey);
        if (!buckets.has(key)) {
            buckets.set(key, {
                period: key,
                orders: 0,
                grossSales: 0,
                discounts: 0,
                tax: 0,
                shipping: 0,
                revenue: 0,
                refunds: 0,
                netRevenue: 0,
            });
        }
        return buckets.get(key);
    };
    // Zero-fill every bucket in the span so gaps read as honest zeros.
    for (let i = 0; i < spanDays; i++) bucketFor(addDaysToDayKey(spanFrom, i));

    for (const order of orders) {
        const bucket = bucketFor(dayInTimezone(order.createdAt, storeTz));
        if (order.status !== 'cancelled') bucket.orders += 1;
        if (isCounted(order)) {
            bucket.grossSales += Number(order.subtotal) || 0;
            bucket.discounts += Number(order.discount) || 0;
            bucket.tax += Number(order.tax) || 0;
            bucket.shipping += Number(order.shippingCost) || 0;
            bucket.revenue += Number(order.total) || 0;
        }
        if (order.status === 'refunded') bucket.refunds += orderLevelRefund(order);
    }
    for (const ret of completedReturns) {
        const when = ret.completedAt || ret.updatedAt;
        if (!when) continue;
        bucketFor(dayInTimezone(when, storeTz)).refunds += Number(ret.refundAmount) || 0;
    }
    const breakdown = [...buckets.values()]
        // No $0 rows (Ahsan 2026-12-12): periods with no orders
        // and no money movement are omitted, not zero-filled.
        .filter(
            (b) =>
                b.orders > 0 ||
                b.grossSales || b.discounts || b.tax || b.shipping ||
                b.revenue || b.refunds,
        )
        .sort((a, b) => (a.period < b.period ? 1 : -1))
        .map((b) => ({
            ...b,
            grossSales: round2(b.grossSales),
            discounts: round2(b.discounts),
            tax: round2(b.tax),
            shipping: round2(b.shipping),
            revenue: round2(b.revenue),
            refunds: round2(b.refunds),
            netRevenue: round2(b.revenue - b.refunds),
        }));

    // ── COD reconciliation ───────────────────────────────────────
    const now = Date.now();
    const codOrders = orders.filter((o) => isCodPayment(o.paymentMethod));
    const codDelivered = codOrders.filter((o) => o.status === 'delivered');
    const codPaid = codDelivered.filter((o) => o.paymentStatus === 'paid');
    const codUnpaid = codDelivered.filter((o) => o.paymentStatus !== 'paid');
    const codExpected = sum(codDelivered, (o) => o.total);
    const codCollected = sum(codPaid, (o) => o.total);
    const codUnpaidList = codUnpaid
        .slice()
        // Newest delivery first; a legacy order with no delivery
        // stamp sorts last instead of jumping the queue.
        .sort((a, b) => {
            const ta = a.deliveredAt ? new Date(a.deliveredAt).getTime() : null;
            const tb = b.deliveredAt ? new Date(b.deliveredAt).getTime() : null;
            if (ta == null && tb == null) return new Date(b.updatedAt) - new Date(a.updatedAt);
            if (ta == null) return 1;
            if (tb == null) return -1;
            return tb - ta;
        })
        .map((o) => ({
            id: String(o._id),
            orderNumber: o.orderNumber,
            customer: personName(o.user),
            customerEmail: o.user?.email || '',
            amount: round2(o.total),
            deliveredAt: o.deliveredAt || null,
            // Whole store-agnostic days since the delivery stamp;
            // null when a legacy delivered order carries no stamp.
            daysSinceDelivery: o.deliveredAt
                ? Math.max(0, Math.floor((now - new Date(o.deliveredAt).getTime()) / DAY_MS))
                : null,
        }));

    return {
        period: {
            from: bounded ? from : null,
            to: bounded ? to : null,
            storeTimeZone: storeTz,
            granularity,
        },
        sales: {
            ordersCount: orders.filter((o) => o.status !== 'cancelled').length,
            countedOrders: counted.length,
            cancelledOrders: orders.filter((o) => o.status === 'cancelled').length,
            grossSales,
            discounts,
            taxCollected,
            shippingCharged,
            grossRevenue,
            refunds: {
                total: refundsTotal,
                fromReturns: returnsRefunds,
                completedReturns: completedReturns.length,
                fromRefundedOrders: orderRefunds,
                refundedOrders: refundedOrders.length,
            },
            netRevenue,
            averageOrderValue,
        },
        tax: { total: taxCollected },
        cod: {
            orders: codOrders.length,
            delivered: codDelivered.length,
            paid: codPaid.length,
            unpaid: codUnpaid.length,
            expected: codExpected,
            collected: codCollected,
            outstanding: round2(codExpected - codCollected),
            unpaidOrders: codUnpaidList,
        },
        breakdown,
    };
};

const parseWindow = (req) => {
    const from = String(req.query.from || '').trim();
    const to = String(req.query.to || '').trim();
    if (!from && !to) return { from: null, to: null };
    if (!isDayKey(from) || !isDayKey(to) || from > to) return null;
    const dayCount =
        Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;
    if (dayCount > 366) return null;
    return { from, to };
};

// @desc    Sales / tax / COD reports for a period
// @route   GET /api/reports?from=YYYY-MM-DD&to=YYYY-MM-DD (omit both for All Dates)
// @access  Staff with Reports view permission (route guard)
const getReports = async (req, res) => {
    try {
        const window = parseWindow(req);
        if (!window) {
            return res.status(400).json({ message: 'A valid from/to date range is required.' });
        }
        const report = await computeReports(window.from, window.to);
        return res.json(report);
    } catch (error) {
        return sendError(res, error, 500);
    }
};

// ── Export ───────────────────────────────────────────────────────
// The same computed report rendered to .xlsx (Excel only — CSV was
// removed at the owner's order). One workbook per section so each
// sheet stands alone for the accountant; totals on the sheet are the
// on-screen totals because both come from computeReports.
const SECTION_SHEETS = {
    sales: (report) => {
        const s = report.sales;
        const rows = [
            ['Orders (excl. cancelled)', s.ordersCount],
            ['Cancelled Orders', s.cancelledOrders],
            ['Gross Sales', s.grossSales],
            ['Discounts Given', s.discounts],
            ['Tax Collected', s.taxCollected],
            ['Shipping Charged', s.shippingCharged],
            ['Gross Revenue', s.grossRevenue],
            ['Refunds — Completed Returns', s.refunds.fromReturns],
            ['Refunds — Refunded Orders', s.refunds.fromRefundedOrders],
            ['Refunds — Total', s.refunds.total],
            ['Net Revenue', s.netRevenue],
            ['Average Order Value', s.averageOrderValue],
        ];
        const breakdownHeader = ['Period', 'Orders', 'Gross Sales', 'Discounts', 'Tax', 'Shipping', 'Revenue', 'Refunds', 'Net Revenue'];
        const breakdownRows = report.breakdown.map((b) => [
            b.period, b.orders, b.grossSales, b.discounts, b.tax, b.shipping, b.revenue, b.refunds, b.netRevenue,
        ]);
        return { title: 'Sales Summary', rows, breakdownHeader, breakdownRows };
    },
    tax: (report) => {
        const rows = [['Tax Collected', report.tax.total]];
        const breakdownHeader = ['Period', 'Orders', 'Gross Sales', 'Tax Collected'];
        const breakdownRows = report.breakdown.map((b) => [b.period, b.orders, b.grossSales, b.tax]);
        return { title: 'Tax Collected', rows, breakdownHeader, breakdownRows };
    },
    cod: (report) => {
        const c = report.cod;
        const rows = [
            ['COD Orders', c.orders],
            ['Delivered', c.delivered],
            ['Marked Paid', c.paid],
            ['Delivered — Unpaid', c.unpaid],
            ['Expected (delivered totals)', c.expected],
            ['Collected', c.collected],
            ['Outstanding', c.outstanding],
        ];
        const breakdownHeader = ['Order #', 'Customer', 'Email', 'Amount', 'Delivered At', 'Days Since Delivery'];
        const breakdownRows = c.unpaidOrders.map((o) => [
            o.orderNumber,
            o.customer,
            o.customerEmail,
            o.amount,
            o.deliveredAt ? new Date(o.deliveredAt) : '',
            o.daysSinceDelivery == null ? '' : o.daysSinceDelivery,
        ]);
        return { title: 'COD Reconciliation', rows, breakdownHeader, breakdownRows };
    },
};

// @desc    Export one report section as .xlsx
// @route   GET /api/reports/export?section=sales|tax|cod&from=&to=
// @access  Super Admin / Admin with Reports export permission (route guards)
const exportReport = async (req, res) => {
    const section = String(req.query.section || 'sales').toLowerCase();
    const build = SECTION_SHEETS[section];
    if (!build) {
        return res.status(404).json({ message: 'Unknown report section.' });
    }
    try {
        const window = parseWindow(req);
        if (!window) {
            return res.status(400).json({ message: 'A valid from/to date range is required.' });
        }
        const report = await computeReports(window.from, window.to);
        const { title, rows, breakdownHeader, breakdownRows } = build(report);

        const workbook = new ExcelJS.Workbook();
        workbook.creator = 'E-Commerce Admin';
        workbook.created = new Date();
        const sheet = workbook.addWorksheet(title);
        sheet.columns = [{ width: 34 }, { width: 18 }, { width: 18 }, { width: 18 }, { width: 16 }, { width: 16 }, { width: 16 }, { width: 16 }, { width: 16 }];

        const periodLabel = report.period.from
            ? `${report.period.from} to ${report.period.to}`
            : 'All Dates';
        sheet.addRow([title]);
        sheet.getRow(1).font = { bold: true, size: 14 };
        sheet.addRow(['Period', periodLabel]);
        sheet.addRow(['Store Timezone', report.period.storeTimeZone]);
        sheet.addRow([]);
        const summaryHeader = sheet.addRow(['Summary', 'Amount / Count']);
        summaryHeader.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        summaryHeader.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF374151' } };
        rows.forEach((row) => sheet.addRow(row));
        sheet.addRow([]);
        const tableHeader = sheet.addRow(breakdownHeader);
        tableHeader.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        tableHeader.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF374151' } };
        breakdownRows.forEach((row) => sheet.addRow(row));
        sheet.eachRow((row) => {
            row.eachCell((cell) => {
                if (cell.value instanceof Date) cell.numFmt = 'yyyy-mm-dd hh:mm';
            });
        });

        const day = dayInTimezone(new Date(), report.period.storeTimeZone);
        const filename = `reports-${section}-${day}.xlsx`;
        const buffer = await workbook.xlsx.writeBuffer();
        res.setHeader(
            'Content-Type',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        return res.send(Buffer.from(buffer));
    } catch (error) {
        return sendError(res, error, 500);
    }
};

module.exports = { getReports, exportReport, computeReports };
