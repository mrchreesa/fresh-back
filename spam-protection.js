// Spam protection for the enquiry form. Runs before an enquiry is saved to WebM8.

const MIN_FILL_TIME_MS = 3000;          // humans can't fill the form faster than this
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAX = 5;               // submissions per IP per window
const SPAM_SCORE_THRESHOLD = 3;

// Best-effort, per-instance rate limit (serverless instances don't share memory).
const recentSubmissions = new Map();
function isRateLimited(ip, now = Date.now()) {
    const hits = (recentSubmissions.get(ip) || []).filter(t => now - t < RATE_LIMIT_WINDOW_MS);
    hits.push(now);
    recentSubmissions.set(ip, hits);
    if (recentSubmissions.size > 5000) recentSubmissions.clear();
    return hits.length > RATE_LIMIT_MAX;
}

// Random strings like "blqpwhpZTQmnFCnYFAPCX": one long letters-only token
// that flips from lower to upper case several times.
function looksLikeGibberish(value) {
    const s = String(value || '').trim();
    if (s.length < 8 || /\s/.test(s) || !/^[A-Za-z]+$/.test(s)) return false;
    return (s.match(/[a-z][A-Z]/g) || []).length >= 3;
}

function isValidUkPhone(value) {
    const digits = String(value || '').replace(/[\s\-().]/g, '');
    return /^(?:\+44|0044|0)\d{9,10}$/.test(digits);
}

// "u.q.o.t.o.dib.a.5.8.9@gmail.com" - Gmail ignores dots, bots abuse that.
function isDottedGmail(value) {
    const [local, domain] = String(value || '').toLowerCase().split('@');
    if (!local || !/^(gmail|googlemail)\.com$/.test(domain || '')) return false;
    return (local.match(/\./g) || []).length >= 3;
}

function spamScore(body) {
    let score = 0;
    for (const field of ['Name', 'Adress', 'Requested-service', 'Day-of-service', 'Message']) {
        if (looksLikeGibberish(body[field])) score++;
    }
    if (!isValidUkPhone(body['Phone-Number'])) score++;
    if (isDottedGmail(body.Email)) score++;
    return score;
}

function submittedTooFast(renderedAt, now = Date.now()) {
    if (renderedAt === undefined || renderedAt === null || renderedAt === '') return false;
    const elapsed = now - Number(renderedAt);
    return Number.isFinite(elapsed) && elapsed < MIN_FILL_TIME_MS;
}

async function verifyTurnstile(token, ip, { secret = process.env.TURNSTILE_SECRET_KEY, fetchImpl = fetch } = {}) {
    if (!token || typeof token !== 'string') return false;
    try {
        const response = await fetchImpl('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ secret, response: token, remoteip: ip || '' }),
            signal: AbortSignal.timeout(10000)
        });
        const result = await response.json();
        return result.success === true;
    } catch (error) {
        console.error('Turnstile verification error:', error.message);
        return false;
    }
}

// Express middleware. Spam gets a normal-looking success (so bots don't adapt)
// and never reaches lead storage or email. A Turnstile failure returns a visible
// error instead, so a real person is never silently dropped.
function spamProtection({ verify = verifyTurnstile } = {}) {
    return async (req, res, next) => {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const drop = reason => {
            console.warn(`Spam dropped (${reason}) from ${req.ip}`);
            return res.status(200).json({ success: true, message: 'Enquiry saved successfully' });
        };

        if (body.website) return drop('honeypot');
        if (submittedTooFast(body._ts)) return drop('filled in too fast');

        if (isRateLimited(req.ip)) {
            return res.status(429).json({ success: false, message: 'Too many submissions, please try again later.' });
        }

        // Enforced once TURNSTILE_SECRET_KEY is set on the server.
        if (process.env.TURNSTILE_SECRET_KEY) {
            const verified = await verify(body['cf-turnstile-response'], req.ip);
            if (!verified) {
                console.warn(`Turnstile failed from ${req.ip}`);
                return res.status(400).json({ success: false, message: 'Verification failed, please try again.' });
            }
        }

        const score = spamScore(body);
        if (score >= SPAM_SCORE_THRESHOLD) return drop(`content score ${score}`);

        next();
    };
}

module.exports = {
    spamProtection,
    spamScore,
    looksLikeGibberish,
    isValidUkPhone,
    isDottedGmail,
    submittedTooFast,
    verifyTurnstile,
    isRateLimited,
    _recentSubmissions: recentSubmissions
};
