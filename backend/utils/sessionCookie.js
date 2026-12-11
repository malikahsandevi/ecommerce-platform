// httpOnly session cookie: the session token ALSO travels as an
// httpOnly cookie (invisible to page JavaScript, so an XSS bug
// cannot steal it), while the Bearer header keeps working for
// existing clients. protect() accepts either. Cross-site by design
// (storefront/admin and backend are different Vercel domains), so
// SameSite=None + Secure in production; plain HTTP local dev gets
// SameSite=Lax without Secure so it still works on localhost.
const COOKIE_NAME = 'session';
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

const cookieOptions = (req) => {
    const secure =
        req.secure || req.headers['x-forwarded-proto'] === 'https';
    return {
        httpOnly: true,
        secure,
        sameSite: secure ? 'none' : 'lax',
        path: '/',
        maxAge: MAX_AGE_MS,
    };
};

const setSessionCookie = (req, res, token) => {
    if (!token) return;
    res.cookie(COOKIE_NAME, token, cookieOptions(req));
};

const clearSessionCookie = (req, res) => {
    const { maxAge, ...options } = cookieOptions(req);
    res.clearCookie(COOKIE_NAME, options);
};

const tokenFromRequest = (req) => {
    const header = req.headers.authorization || '';
    if (header.startsWith('Bearer ')) return header.slice(7);
    const cookieHeader = req.headers.cookie || '';
    for (const part of cookieHeader.split(';')) {
        const [name, ...rest] = part.trim().split('=');
        if (name === COOKIE_NAME && rest.length > 0) {
            return decodeURIComponent(rest.join('='));
        }
    }
    return null;
};

module.exports = {
    COOKIE_NAME,
    setSessionCookie,
    clearSessionCookie,
    tokenFromRequest,
};
