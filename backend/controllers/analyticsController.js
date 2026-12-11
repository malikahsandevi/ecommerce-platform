// Per-module analytics (Phase B Part 4). REAL data only; empty DB -> zeros.
// Uniform range rule: ?range=all|7|30|90 or ?range=custom&from=&to= (store day keys).
const Order = require('../models/Order'); const Product = require('../models/Product');
const User = require('../models/User'); const Category = require('../models/Category');
const Brand = require('../models/Brand'); const Coupon = require('../models/Coupon');
const Review = require('../models/Review'); const Return = require('../models/Return');
const Media = require('../models/Media'); const ActivityLog = require('../models/ActivityLog');
const Setting = require('../models/Setting');
const { NOT_DELETED } = require('../utils/softDelete');
const { dayInTimezone, addDaysToDayKey, tzMidnightUtc } = require('../utils/storeTime');
const { sendError } = require('../utils/apiError');
const { isRevenueOrder, netRevenueOf, netRevenueFactor } = require('../utils/revenue');
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const isDayKey = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && addDaysToDayKey(v, 0) === v;

async function resolveWindow(req) {
  const settings = await Setting.findOne().sort({ createdAt: 1 }).select('general.timeZone').lean();
  const tz = settings?.general?.timeZone || 'Asia/Karachi';
  const range = String(req.query.range || '30');
  const today = dayInTimezone(new Date(), tz);
  let from = null, to = today;
  if (range === 'all') { from = null; to = null; }
  else if (range === 'custom') {
    if (!isDayKey(req.query.from) || !isDayKey(req.query.to) || req.query.from > req.query.to) return { error: 'A valid from/to date range is required.' };
    from = req.query.from; to = req.query.to;
  } else { const n = [7, 30, 90].includes(Number(range)) ? Number(range) : 30; from = addDaysToDayKey(today, -(n - 1)); }
  const filter = {};
  if (from && to) filter.createdAt = { $gte: tzMidnightUtc(from, tz), $lt: tzMidnightUtc(addDaysToDayKey(to, 1), tz) };
  return { tz, from, to, filter, range: from ? range : 'all' };
}
// Previous equal-length window for period-over-period comparison.
function prevWindow(w) {
  if (!w.from || !w.to) return null;
  const days = Math.round((Date.parse(`${w.to}T00:00:00Z`) - Date.parse(`${w.from}T00:00:00Z`)) / 86400000) + 1;
  const prevTo = addDaysToDayKey(w.from, -1);
  const prevFrom = addDaysToDayKey(prevTo, -(days - 1));
  return { from: prevFrom, to: prevTo, filter: { createdAt: { $gte: tzMidnightUtc(prevFrom, w.tz), $lt: tzMidnightUtc(addDaysToDayKey(prevTo, 1), w.tz) } } };
}
const deltaPct = (cur, prev) => (prev > 0 ? round2(((cur - prev) / prev) * 100) : cur > 0 ? 100 : 0);
function dailySeries(docs, tz, from, to, valueFn) {
  if (!from || !to) { // all: bucket by actual days present
    const map = new Map();
    for (const d of docs) { const k = dayInTimezone(d.createdAt, tz); const e = map.get(k) || { date: k, count: 0, value: 0 }; e.count += 1; e.value = round2(e.value + (valueFn ? valueFn(d) : 0)); map.set(k, e); }
    return [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
  }
  const days = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1;
  const map = new Map();
  for (let i = 0; i < days; i++) map.set(addDaysToDayKey(from, i), { date: addDaysToDayKey(from, i), count: 0, value: 0 });
  for (const d of docs) { const k = dayInTimezone(d.createdAt, tz); const e = map.get(k); if (e) { e.count += 1; e.value = round2(e.value + (valueFn ? valueFn(d) : 0)); } }
  return [...map.values()];
}
// Revenue surfaces use THE paid/completed net definition
// (utils/revenue.js); coupon redemption counting keeps the live-order
// rule (a redemption counts while its order is live, paid or not).
const counted = isRevenueOrder;
const countedLive = (o) => !['cancelled', 'refunded'].includes(o.status);
const wrap = (fn) => async (req, res) => { try { const w = await resolveWindow(req); if (w.error) return res.status(400).json({ message: w.error }); return await fn(req, res, w); } catch (e) { return sendError(res, e, 500); } };

const ordersAnalytics = wrap(async (req, res, w) => {
  const orders = await Order.find({ ...w.filter, ...NOT_DELETED }).lean();
  const live = orders.filter(counted);
  const revenue = round2(live.reduce((s, o) => s + netRevenueOf(o), 0));
  const byStatus = {}; for (const o of orders) byStatus[o.status || 'unknown'] = (byStatus[o.status || 'unknown'] || 0) + 1;
  res.json({ range: { from: w.from, to: w.to }, kpis: { totalOrders: orders.length, totalRevenue: revenue, averageOrderValue: live.length ? round2(revenue / live.length) : 0 },
    series: dailySeries(orders, w.tz, w.from, w.to, null).map((d) => { const dayOrders = orders.filter((o) => dayInTimezone(o.createdAt, w.tz) === d.date); return { date: d.date, orders: d.count, revenue: round2(dayOrders.filter(counted).reduce((s, o) => s + netRevenueOf(o), 0)) }; }),
    breakdown: Object.entries(byStatus).map(([label, value]) => ({ label, value })) });
});
const productsAnalytics = wrap(async (req, res, w) => {
  const [products, orders] = await Promise.all([Product.find({ ...NOT_DELETED }).lean(), Order.find({ ...w.filter, ...NOT_DELETED }).lean()]);
  const qty = new Map(), rev = new Map();
  for (const o of orders.filter(counted)) for (const it of o.items || []) { const k = String(it.product); qty.set(k, (qty.get(k) || 0) + (Number(it.quantity) || 0)); rev.set(k, round2((rev.get(k) || 0) + (Number(it.price) || 0) * (Number(it.quantity) || 0) * netRevenueFactor(o))); }
  const nameOf = (id) => products.find((p) => String(p._id) === id)?.name || orders.flatMap(o=>o.items||[]).find(i=>String(i.product)===id)?.name || id;
  const top = (m) => [...m.entries()].map(([id, value]) => ({ label: nameOf(id), value })).sort((a, b) => b.value - a.value).slice(0, 8);
  let inStock = 0, low = 0, out = 0;
  for (const p of products) { const s = Number(p.stock) || 0, th = Number(p.lowStockThreshold ?? 10); if (s <= 0) out++; else if (s <= th) low++; else inStock++; }
  res.json({ range: { from: w.from, to: w.to }, kpis: { totalProducts: products.length, inStock, lowStock: low, outOfStock: out }, topSellers: top(qty), salesByProduct: top(rev), stockHealth: [{ label: 'in', value: inStock }, { label: 'low', value: low }, { label: 'out', value: out }] });
});
const customersAnalytics = wrap(async (req, res, w) => {
  const [all, inWin, orders] = await Promise.all([User.find({ role: 'Customer', ...NOT_DELETED }).lean(), User.find({ role: 'Customer', ...w.filter, ...NOT_DELETED }).lean(), Order.find({ ...NOT_DELETED }).lean()]);
  const spend = new Map(); for (const o of orders.filter(counted)) spend.set(String(o.user), round2((spend.get(String(o.user)) || 0) + netRevenueOf(o)));
  const nameOf = (id) => { const u = all.find((x) => String(x._id) === id); return u ? ([u.firstName, u.lastName].filter(Boolean).join(' ') || u.email || id) : id; };
  res.json({ range: { from: w.from, to: w.to }, kpis: { totalCustomers: all.length, newCustomers: inWin.length }, series: dailySeries(inWin, w.tz, w.from, w.to, null), topCustomers: [...spend.entries()].map(([id, value]) => ({ label: nameOf(id), value })).sort((a, b) => b.value - a.value).slice(0, 8) });
});
const catBrand = (kind) => wrap(async (req, res, w) => {
  const Model = kind === 'categories' ? Category : Brand; const field = kind === 'categories' ? 'category' : 'brand';
  const prev = prevWindow(w);
  const [docs, products, orders, prevOrders] = await Promise.all([
    Model.find({ ...NOT_DELETED }).lean(), Product.find({ ...NOT_DELETED }).lean(),
    Order.find({ ...w.filter, ...NOT_DELETED }).lean(),
    prev ? Order.find({ ...prev.filter, ...NOT_DELETED }).lean() : Promise.resolve([]),
  ]);
  const perDoc = docs.map((d) => ({ label: d.name || String(d._id), value: products.filter((p) => String(p[field]) === String(d._id)).length, isSub: kind === 'categories' ? Boolean(d.parent) : undefined }))
    .sort((a, b) => b.value - a.value);
  const prodById = new Map(products.map((p) => [String(p._id), p]));
  const salesOf = (list) => {
    const sales = new Map(); const units = new Map();
    for (const o of list.filter(counted)) for (const it of o.items || []) {
      const p = prodById.get(String(it.product)); if (!p?.[field]) continue;
      const k = String(p[field]);
      sales.set(k, round2((sales.get(k) || 0) + (Number(it.price) || 0) * (Number(it.quantity) || 0) * netRevenueFactor(o)));
      units.set(k, (units.get(k) || 0) + (Number(it.quantity) || 0));
    }
    return { sales, units };
  };
  const cur = salesOf(orders); const before = salesOf(prevOrders);
  const nameOf = (id) => docs.find((d) => String(d._id) === id)?.name || id;
  const totalSales = round2([...cur.sales.values()].reduce((s, v) => s + v, 0));
  const prevTotalSales = round2([...before.sales.values()].reduce((s, v) => s + v, 0));
  // Comparison table: every doc with sales or products, ranked,
  // with share + growth vs the previous equal-length period.
  const comparison = docs.map((d) => {
    const id = String(d._id);
    const sales = cur.sales.get(id) || 0; const prevSales = before.sales.get(id) || 0;
    return {
      label: d.name || id, products: products.filter((p) => String(p[field]) === id).length,
      sales, prevSales, units: cur.units.get(id) || 0,
      share: totalSales > 0 ? round2((sales / totalSales) * 100) : 0,
      growth: prev ? deltaPct(sales, prevSales) : null,
    };
  }).filter((r) => r.sales > 0 || r.products > 0).sort((a, b) => b.sales - a.sales || b.products - a.products);
  // Growth over time: daily revenue lines for the top 5 sellers.
  const topIds = comparison.filter((r) => r.sales > 0).slice(0, 5)
    .map((r) => String(docs.find((d) => (d.name || String(d._id)) === r.label)?._id));
  const growthSeries = dailySeries(orders.filter(counted), w.tz, w.from, w.to, null).map((d) => {
    const row = { date: d.date };
    for (const id of topIds) row[nameOf(id)] = 0;
    return row;
  });
  const rowByDate = new Map(growthSeries.map((r) => [r.date, r]));
  for (const o of orders.filter(counted)) {
    const row = rowByDate.get(dayInTimezone(o.createdAt, w.tz)); if (!row) continue;
    for (const it of o.items || []) {
      const p = prodById.get(String(it.product)); if (!p?.[field]) continue;
      const label = nameOf(String(p[field]));
      if (label in row) row[label] = round2(row[label] + (Number(it.price) || 0) * (Number(it.quantity) || 0) * netRevenueFactor(o));
    }
  }
  const fastest = [...comparison].filter((r) => r.growth !== null && r.prevSales > 0).sort((a, b) => b.growth - a.growth)[0] || null;
  res.json({
    range: { from: w.from, to: w.to }, prevRange: prev ? { from: prev.from, to: prev.to } : null,
    kpis: { total: docs.length, totalProducts: products.length, totalSales, salesGrowth: prev ? deltaPct(totalSales, prevTotalSales) : null },
    productsPer: perDoc,
    salesPer: comparison.filter((r) => r.sales > 0).slice(0, 8).map((r) => ({ label: r.label, value: r.sales })),
    comparison: comparison.slice(0, 10),
    growth: { labels: topIds.map(nameOf), series: growthSeries },
    insights: {
      topSeller: comparison.find((r) => r.sales > 0) || null,
      fastestGrowing: fastest,
      withProducts: perDoc.filter((r) => r.value > 0).length,
      withoutProducts: perDoc.filter((r) => r.value === 0).length,
    },
  });
});
const couponsAnalytics = wrap(async (req, res, w) => {
  const [coupons, orders] = await Promise.all([Coupon.find({ ...NOT_DELETED }).lean(), Order.find({ ...w.filter, coupon: { $ne: null }, ...NOT_DELETED }).lean()]);
  const live = orders.filter(countedLive);
  res.json({ range: { from: w.from, to: w.to }, kpis: { activeCoupons: coupons.filter((c) => c.isActive !== false).length, totalCoupons: coupons.length, totalDiscount: round2(live.reduce((s, o) => s + (Number(o.discount) || 0), 0)), redemptions: live.length },
    series: dailySeries(live, w.tz, w.from, w.to, null), discountSeries: dailySeries(live, w.tz, w.from, w.to, (o) => Number(o.discount) || 0) });
});
const reviewsAnalytics = wrap(async (req, res, w) => {
  // Approved only for public-facing numbers (stated choice).
  const inWin = await Review.find({ ...w.filter, status: 'approved', ...NOT_DELETED }).lean();
  const dist = [1, 2, 3, 4, 5].map((r) => ({ label: String(r), value: inWin.filter((x) => x.rating === r).length }));
  res.json({ range: { from: w.from, to: w.to }, kpis: { totalReviews: inWin.length, averageRating: inWin.length ? round2(inWin.reduce((s, x) => s + (Number(x.rating) || 0), 0) / inWin.length) : 0 }, series: dailySeries(inWin, w.tz, w.from, w.to, null), distribution: dist });
});
const returnsAnalytics = wrap(async (req, res, w) => {
  const rets = await Return.find({ ...w.filter, ...NOT_DELETED }).lean().catch(() => Return.find({ ...w.filter }).lean());
  const byStatus = {}; for (const r of rets) byStatus[r.status || 'unknown'] = (byStatus[r.status || 'unknown'] || 0) + 1;
  res.json({ range: { from: w.from, to: w.to }, kpis: { totalReturns: rets.length }, series: dailySeries(rets, w.tz, w.from, w.to, null), breakdown: Object.entries(byStatus).map(([label, value]) => ({ label, value })) });
});
const mediaAnalytics = wrap(async (req, res, w) => {
  const media = await Media.find({ ...NOT_DELETED }).lean();
  const byType = new Map(), bytesByType = new Map();
  for (const m of media) { const t = String(m.mimeType || 'unknown').split('/')[0]; byType.set(t, (byType.get(t) || 0) + 1); bytesByType.set(t, (bytesByType.get(t) || 0) + (Number(m.size) || 0)); }
  const tiers = new Map(); for (const m of media) { const k = m.storageEntry || m.storageType || 'default'; tiers.set(k, (tiers.get(k) || 0) + (Number(m.size) || 0)); }
  res.json({ range: { from: w.from, to: w.to }, kpis: { totalAssets: media.length, totalBytes: media.reduce((s, m) => s + (Number(m.size) || 0), 0) }, countsByType: [...byType.entries()].map(([label, value]) => ({ label, value })), storageByType: [...bytesByType.entries()].map(([label, value]) => ({ label, value })), tierUsage: [...tiers.entries()].map(([label, value]) => ({ label, value })) });
});
const activityAnalytics = wrap(async (req, res, w) => {
  const logs = await ActivityLog.find({ ...w.filter }).lean();
  const byType = new Map(); for (const l of logs) byType.set(l.type || 'unknown', (byType.get(l.type || 'unknown') || 0) + 1);
  res.json({ range: { from: w.from, to: w.to }, kpis: { totalActions: logs.length }, series: dailySeries(logs, w.tz, w.from, w.to, null), byType: [...byType.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value).slice(0, 8) });
});
module.exports = { ordersAnalytics, productsAnalytics, customersAnalytics, categoriesAnalytics: catBrand('categories'), brandsAnalytics: catBrand('brands'), couponsAnalytics, reviewsAnalytics, returnsAnalytics, mediaAnalytics, activityAnalytics };
