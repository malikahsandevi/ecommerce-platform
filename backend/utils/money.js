// Money formatting for backend-built text (activity feed entries,
// notifications) — the mirror of the admin panel's formatMoney
// (admin/services/currency.ts): the same symbol table and the same
// rule (letter symbols take a space — "Rs 5,249.00"; sign symbols
// attach — "$5,249.00"). Backend strings are stored verbatim (the
// activity log is append-only), so they must be written in the
// store's configured currency at write time; a hard-coded "$" made
// PKR amounts read as dollars on the dashboard's Recent Activity.
const Setting = require('../models/Setting');

const CURRENCY_SYMBOLS = { AED: 'AED', AFN: '؋', ALL: 'L', AMD: '֏', ANG: 'ƒ', AOA: 'Kz', ARS: '$', AUD: '$', AWG: 'ƒ', AZN: '₼', BAM: 'KM', BBD: '$', BDT: '৳', BGN: 'лв', BHD: 'BHD', BIF: 'BIF', BMD: '$', BND: '$', BOB: 'Bs', BRL: 'R$', BSD: '$', BTN: 'BTN', BWP: 'P', BYN: 'Br', BZD: '$', CAD: '$', CDF: 'CDF', CHF: 'CHF', CLP: '$', CNY: '¥', COP: '$', CRC: '₡', CUP: '$', CVE: '$', CZK: 'Kč', DJF: 'DJF', DKK: 'kr', DOP: '$', DZD: 'DZD', EGP: '£', ERN: 'ERN', ETB: 'ETB', EUR: '€', FJD: '$', FKP: '£', GBP: '£', GEL: '₾', GHS: '₵', GIP: '£', GMD: 'GMD', GNF: 'GNF', GTQ: 'Q', GYD: '$', HKD: '$', HNL: 'L', HTG: 'HTG', HUF: 'Ft', IDR: 'Rp', ILS: '₪', INR: '₹', IQD: 'IQD', IRR: 'IRR', ISK: 'kr', JMD: '$', JOD: 'JOD', JPY: '¥', KES: 'KSh', KGS: 'KGS', KHR: '៛', KMF: 'KMF', KPW: '₩', KRW: '₩', KWD: 'KWD', KYD: '$', KZT: '₸', LAK: '₭', LBP: 'LBP', LKR: 'Rs', LRD: '$', LSL: 'LSL', LYD: 'LYD', MAD: 'MAD', MDL: 'MDL', MGA: 'MGA', MKD: 'MKD', MMK: 'MMK', MNT: '₮', MOP: 'MOP', MRU: 'MRU', MUR: 'Rs', MVR: 'MVR', MWK: 'MWK', MXN: '$', MYR: 'RM', MZN: 'MT', NAD: '$', NGN: '₦', NIO: 'C$', NOK: 'kr', NPR: 'Rs', NZD: '$', OMR: 'OMR', PAB: 'B/.', PEN: 'S/', PGK: 'PGK', PHP: '₱', PKR: 'Rs', PLN: 'zł', PYG: '₲', QAR: 'QAR', RON: 'lei', RSD: 'RSD', RUB: '₽', RWF: 'RWF', SAR: 'SAR', SBD: '$', SCR: 'SCR', SDG: 'SDG', SEK: 'kr', SGD: '$', SHP: '£', SLE: 'SLE', SOS: 'SOS', SRD: '$', SSP: 'SSP', STN: 'STN', SYP: 'SYP', SZL: 'SZL', THB: '฿', TJS: 'TJS', TMT: 'TMT', TND: 'TND', TOP: 'TOP', TRY: '₺', TTD: '$', TWD: '$', TZS: 'TZS', UAH: '₴', UGX: 'UGX', USD: '$', UYU: '$', UZS: 'UZS', VES: 'VES', VND: '₫', VUV: 'VUV', WST: 'WST', XAF: 'XAF', XCD: '$', XOF: 'XOF', XPF: 'XPF', YER: 'YER', ZAR: 'R', ZMW: 'ZMW', ZWL: 'ZWL' };

const currencySymbol = (code) => CURRENCY_SYMBOLS[String(code || '').toUpperCase()] || String(code || '').toUpperCase();

const withSymbol = (symbol, digits) => {
    const needsSpace = symbol.length > 1 && /\p{L}/u.test(symbol);
    return needsSpace ? `${symbol} ${digits}` : `${symbol}${digits}`;
};

/** formatMoney(5249, 'PKR') → 'Rs 5,249.00' — two decimals, grouped. */
const formatMoney = (value, currencyCode) => {
    const num = Number(value || 0);
    const digits = num.toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    });
    return withSymbol(currencySymbol(currencyCode), digits);
};

/** The store's configured currency code (Settings → General). */
const getStoreCurrency = async () => {
    try {
        const settings = await Setting.findOne().sort({ createdAt: 1 }).select('general').lean();
        return settings?.general?.currency || 'PKR';
    } catch {
        return 'PKR';
    }
};

/** An amount formatted in the store's configured currency. */
const formatStoreMoney = async (value) => formatMoney(value, await getStoreCurrency());

module.exports = { formatMoney, formatStoreMoney, getStoreCurrency, currencySymbol };
