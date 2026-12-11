// SSRF guard for server-side fetches of caller-supplied URLs
// (product-import image checks).
//
// A literal-host check is not enough: a public hostname can resolve
// to a private address (DNS rebinding / split-horizon), and a public
// URL can redirect to a metadata endpoint. This guard therefore:
//   1. accepts only http/https, no embedded credentials;
//   2. resolves the hostname and refuses if ANY answer is private,
//      loopback, link-local (incl. cloud metadata 169.254.169.254),
//      CGNAT, multicast or otherwise reserved;
//   3. pins the connection to a validated address via a custom DNS
//      lookup, so the address checked is the address dialed (no
//      check-then-resolve-again race);
//   4. follows redirects manually, re-validating every hop.
const dns = require('dns');
const http = require('http');
const https = require('https');
const net = require('net');

const ipv4ToInt = (ip) => ip.split('.').reduce((acc, part) => acc * 256 + Number(part), 0);

const IPV4_BLOCKED = [
    ['0.0.0.0', 8], // "this host"
    ['10.0.0.0', 8], // private
    ['100.64.0.0', 10], // CGNAT shared address space
    ['127.0.0.0', 8], // loopback
    ['169.254.0.0', 16], // link-local / cloud metadata
    ['172.16.0.0', 12], // private
    ['192.0.0.0', 24], // IETF special registry
    ['192.0.2.0', 24], // TEST-NET-1
    ['192.88.99.0', 24], // 6to4 relay (deprecated)
    ['192.168.0.0', 16], // private
    ['198.18.0.0', 15], // benchmarking
    ['198.51.100.0', 24], // TEST-NET-2
    ['203.0.113.0', 24], // TEST-NET-3
    ['224.0.0.0', 4], // multicast
    ['240.0.0.0', 4], // reserved (incl. broadcast)
];

const isBlockedIpv4 = (ip) => {
    const value = ipv4ToInt(ip);
    return IPV4_BLOCKED.some(([base, bits]) => {
        const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
        return (value & mask) === (ipv4ToInt(base) & mask);
    });
};

const isBlockedIp = (ip) => {
    const family = net.isIP(ip);
    if (family === 4) return isBlockedIpv4(ip);
    if (family === 6) {
        const lower = ip.toLowerCase();
        // IPv4-mapped / compatible forms defer to the v4 rules.
        const mapped = lower.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
        if (mapped) return isBlockedIpv4(mapped[1]);
        if (lower === '::1' || lower === '::') return true;
        const first = parseInt(lower.split(':')[0] || '0', 16);
        if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
        if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
        if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
        if (lower.startsWith('2001:db8:') || lower === '2001:db8::') return true; // documentation
        if (lower.startsWith('64:ff9b:')) return true; // NAT64 translation
        return false;
    }
    return true; // not an IP at all — refuse
};

const BLOCKED_HOSTNAMES = new Set(['localhost']);
const isBlockedHostname = (host) => {
    const lower = String(host || '').toLowerCase().replace(/\.$/, '');
    return (
        BLOCKED_HOSTNAMES.has(lower) ||
        lower.endsWith('.local') ||
        lower.endsWith('.internal') ||
        lower.endsWith('.localhost')
    );
};

/** Parse + scheme/credential/hostname checks. Returns URL or null. */
const parsePublicHttpUrl = (raw) => {
    let parsed;
    try {
        parsed = new URL(raw);
    } catch {
        return null;
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;
    if (parsed.username || parsed.password) return null;
    const host = parsed.hostname.replace(/^\[|\]$/g, '');
    if (!host || isBlockedHostname(host)) return null;
    if (net.isIP(host) && isBlockedIp(host)) return null;
    return parsed;
};

/**
 * Resolve a URL's host and return one validated public address.
 * Throws on any blocked answer — a name that resolves to both a
 * public and a private address is refused outright.
 */
const resolvePublicAddress = async (parsed) => {
    const host = parsed.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host)) {
        if (isBlockedIp(host)) throw new Error('blocked address');
        return { address: host, family: net.isIP(host) };
    }
    const answers = await dns.promises.lookup(host, { all: true, verbatim: true });
    if (!answers.length) throw new Error('no address');
    for (const answer of answers) {
        if (isBlockedIp(answer.address)) throw new Error('blocked address');
    }
    return answers[0];
};

const requestOnce = (parsed, pinned, timeoutMs) => new Promise((resolve, reject) => {
    const transport = parsed.protocol === 'https:' ? https : http;
    const req = transport.request(
        {
            protocol: parsed.protocol,
            hostname: parsed.hostname.replace(/^\[|\]$/g, ''),
            port: parsed.port || undefined,
            path: `${parsed.pathname}${parsed.search}`,
            method: 'GET',
            timeout: timeoutMs,
            headers: { 'User-Agent': 'ecommerce-import-check', Accept: '*/*' },
            // Pin DNS to the validated address; TLS SNI / certificate
            // verification still use the real hostname.
            lookup: (hostname, options, callback) => {
                if (options && options.all) {
                    callback(null, [{ address: pinned.address, family: pinned.family }]);
                } else {
                    callback(null, pinned.address, pinned.family);
                }
            },
        },
        (res) => {
            res.resume();
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers }));
            res.on('error', reject);
        },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
});

/**
 * True when `rawUrl` is a public http(s) URL whose host answers with
 * a 2xx/3xx — following at most `maxRedirects` redirects, each hop
 * fully re-validated (a redirect to a private/metadata address
 * fails the check, it is never followed).
 */
const checkPublicUrl = async (rawUrl, { timeoutMs = 4000, maxRedirects = 3 } = {}) => {
    let current = rawUrl;
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
        const parsed = parsePublicHttpUrl(current);
        if (!parsed) return false;
        let pinned;
        try {
            // eslint-disable-next-line no-await-in-loop
            pinned = await resolvePublicAddress(parsed);
        } catch {
            return false;
        }
        let result;
        try {
            // eslint-disable-next-line no-await-in-loop
            result = await requestOnce(parsed, pinned, timeoutMs);
        } catch {
            return false;
        }
        if (result.status >= 300 && result.status < 400 && result.headers.location) {
            if (hop === maxRedirects) return false;
            try {
                current = new URL(result.headers.location, parsed).toString();
            } catch {
                return false;
            }
            continue;
        }
        return result.status >= 200 && result.status < 400;
    }
    return false;
};

module.exports = {
    isBlockedIp,
    isBlockedHostname,
    parsePublicHttpUrl,
    resolvePublicAddress,
    checkPublicUrl,
};
