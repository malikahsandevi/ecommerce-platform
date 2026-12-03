// Courier auto-booking — the booking half of the courier adapter
// framework (utils/courierSync is the tracking half).
//
// ONE interface: bookShipment(courier, shipment) POSTs the shipment
// to {apiBaseUrl}/booking with the profile's own credential (the
// same auth the tracking call uses: the API key as X-API-Key +
// Bearer, or username + password as Basic) and resolves to the
// tracking/consignment number THE COURIER issued, or to a
// plain-language failure ({ ok: false, message }) a staff member can
// act on. The shipment body is the Trax-shaped set every courier
// booking desk asks for — consignee, pickup (from the courier
// profile's own pickup fields), COD amount, pieces, weight, items —
// so a real merchant key drops into the profile with no code change.
//
// HONESTY RULES (the same as tracking — a system sold to a real
// customer):
//   - A courier with NO API address or NO credential is never
//     called and never guessed about — the answer says plainly that
//     booking needs that courier's API credentials in
//     Settings → Shipping.
//   - A response with no recognizable tracking-number field is a
//     FAILURE, never an invented number.
//   - Network / HTTP failures answer with a clean message; nothing
//     here throws into a request. Booking is an automation layered
//     on top of order confirmation — it can never fail the order.

const { hasApiCredentials } = require('./courierSync');

/** Pulls the courier-issued tracking/consignment number out of a
 *  booking response body, looking at the field names real booking
 *  APIs use. Returns '' when the body carries none — the caller
 *  treats that as a failed booking, never as a number to invent. */
const extractTrackingNumber = (body) => {
    if (!body || typeof body !== 'object') return '';
    const candidates = [
        body.trackingNumber,
        body.tracking_number,
        body.consignmentNumber,
        body.consignmentNo,
        body.consignment,
        body.awbNumber,
        body.awb,
        body.cn,
        body.tracking,
        body.data?.trackingNumber,
        body.data?.tracking_number,
        body.data?.consignmentNumber,
        body.data?.consignmentNo,
        body.data?.consignment,
        body.data?.awbNumber,
        body.data?.awb,
        body.data?.cn,
        body.result?.trackingNumber,
        body.result?.consignmentNumber,
        body.result?.awbNumber,
        body.shipment?.trackingNumber,
        body.shipment?.consignmentNumber,
    ];
    for (const candidate of candidates) {
        if (typeof candidate === 'string' && candidate.trim() !== '') return candidate.trim();
        if (typeof candidate === 'number' && Number.isFinite(candidate)) return String(candidate);
    }
    return '';
};

/** A short refusal reason out of a courier's error body, when it
 *  carries one — capped, so an activity-log line stays readable. */
const extractErrorDetail = (body) => {
    if (!body || typeof body !== 'object') return '';
    const raw = body.message || body.error || body.data?.message || body.result?.message || '';
    const text = typeof raw === 'string' ? raw.trim() : '';
    return text.length > 200 ? `${text.slice(0, 200)}…` : text;
};

/**
 * Books ONE shipment with the courier.
 * `shipment` = { orderNumber, consignee: { name, phone, email,
 * address, city, state, zipCode, country }, pickup: { name, phone,
 * address, city }, codAmount, amount, paymentMethod, pieces,
 * weight, items: [{ name, quantity, price }] }.
 * Returns { ok: true, trackingNumber } or
 * { ok: false, code: 'NO_COURIER' | 'NO_CREDENTIALS' | 'BOOKING_FAILED', message }.
 */
const bookShipment = async (courier, shipment) => {
    if (!courier) {
        return {
            ok: false,
            code: 'NO_COURIER',
            message: 'No courier is assigned to this order yet.',
        };
    }
    if (!hasApiCredentials(courier)) {
        return {
            ok: false,
            code: 'NO_CREDENTIALS',
            message: `Auto-booking for ${courier.name} needs that courier's API credentials.`,
        };
    }
    const base = String(courier.apiBaseUrl).trim().replace(/\/+$/, '');
    const url = `${base}/booking`;
    const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
    const key = String(courier.apiKey || '').trim();
    if (key) {
        headers['X-API-Key'] = key;
        headers.Authorization = `Bearer ${key}`;
    } else {
        const basic = Buffer.from(
            `${String(courier.apiUsername).trim()}:${String(courier.apiPassword)}`,
        ).toString('base64');
        headers.Authorization = `Basic ${basic}`;
    }
    try {
        const response = await fetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(shipment || {}),
            signal: AbortSignal.timeout(10000),
        });
        const body = await response.json().catch(() => null);
        if (!response.ok) {
            const detail = extractErrorDetail(body);
            return {
                ok: false,
                code: 'BOOKING_FAILED',
                message: `${courier.name} refused the booking${detail ? `: ${detail}` : ''}`,
            };
        }
        const trackingNumber = extractTrackingNumber(body);
        if (!trackingNumber) {
            return {
                ok: false,
                code: 'BOOKING_FAILED',
                message: `${courier.name} accepted the request but returned no tracking number.`,
            };
        }
        return { ok: true, trackingNumber };
    } catch {
        return {
            ok: false,
            code: 'BOOKING_FAILED',
            message: `Could not reach ${courier.name} for booking.`,
        };
    }
};

module.exports = { bookShipment, extractTrackingNumber };
