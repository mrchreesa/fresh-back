const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { spamProtection, spamScore, looksLikeGibberish, isValidUkPhone, isDottedGmail, submittedTooFast,
    _recentSubmissions } = require('./spam-protection');

const real = {
    Name: 'Jane McDonald', 'Phone-Number': '07591 802824', Email: 'jane.doe@gmail.com',
    Adress: '12 High St, London', 'Requested-service': 'End of tenancy clean',
    'Day-of-service': '2026-12-12', Message: '', website: ''
};
// Copied from a real spam submission.
const spam = {
    Name: 'blqpwhpZTQmnFCnYFAPCX', 'Phone-Number': '6558972296', Email: 'uq.o.t.o.dib.a.5.8.9@gmail.com',
    Adress: 'emLLwIyciYkKsmPpwZsiC', 'Requested-service': 'CSGBHCCliCJESwpXEHFNK',
    'Day-of-service': 'YkVRRlorpzsgBvNwhuvMce', Message: 'iIdlUUnRVYaXdeefWvJBK', website: ''
};

async function post(body, { secret, verify = async () => true } = {}) {
    if (secret) process.env.TURNSTILE_SECRET_KEY = secret; else delete process.env.TURNSTILE_SECRET_KEY;
    const app = express();
    app.use(express.json());
    let reachedHandler = false;
    app.post('/submit-form', spamProtection({ verify }), (req, res) => {
        reachedHandler = true;
        res.json({ success: true });
    });
    const server = app.listen(0);
    try {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/submit-form`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
        });
        return { status: response.status, reachedHandler };
    } finally {
        server.close();
        delete process.env.TURNSTILE_SECRET_KEY;
    }
}

beforeEach(() => _recentSubmissions.clear());

test('detects random-string fields without flagging real names', () => {
    assert.equal(looksLikeGibberish('blqpwhpZTQmnFCnYFAPCX'), true);
    for (const ok of ['McDonald', 'iPhone', 'Jane McDonald', 'DeepClean', '12 High St', '']) {
        assert.equal(looksLikeGibberish(ok), false, ok);
    }
});

test('accepts UK phone formats and rejects others', () => {
    for (const ok of ['07591802824', '07591 802824', '+44 7591 802824', '0044 7591 802824', '020 7946 0958']) {
        assert.equal(isValidUkPhone(ok), true, ok);
    }
    for (const bad of ['6558972296', '+1 555 123 4567', '123', '']) assert.equal(isValidUkPhone(bad), false, bad);
});

test('flags heavily dotted Gmail addresses only', () => {
    assert.equal(isDottedGmail('uq.o.t.o.dib.a.5.8.9@gmail.com'), true);
    assert.equal(isDottedGmail('jane.doe@gmail.com'), false);
    assert.equal(isDottedGmail('a.b.c.d@company.co.uk'), false);
});

test('scores the real spam high and a real enquiry low, even with a foreign phone', () => {
    assert.ok(spamScore(spam) >= 3);
    assert.equal(spamScore(real), 0);
    assert.ok(spamScore({ ...real, 'Phone-Number': '+1 555 123 4567' }) < 3);
});

test('flags forms submitted within 3 seconds of page load; ignores a missing timestamp', () => {
    const now = Date.now();
    assert.equal(submittedTooFast(now - 1000, now), true);
    assert.equal(submittedTooFast(now - 20000, now), false);
    assert.equal(submittedTooFast(undefined, now), false);
});

test('real enquiries reach lead storage; spam gets a fake success and does not', async () => {
    const old = Date.now() - 20000;
    assert.deepEqual(await post({ ...real, _ts: old }), { status: 200, reachedHandler: true });
    assert.deepEqual(await post({ ...spam, _ts: old }), { status: 200, reachedHandler: false });
    assert.deepEqual(await post({ ...real, website: 'x' }), { status: 200, reachedHandler: false });
    assert.deepEqual(await post({ ...real, _ts: Date.now() }), { status: 200, reachedHandler: false });
});

test('with a Turnstile secret set, a failed check is a visible error and a pass continues', async () => {
    const body = { ...real, _ts: Date.now() - 20000, 'cf-turnstile-response': 'token' };
    assert.deepEqual(await post(body, { secret: 's', verify: async () => false }), { status: 400, reachedHandler: false });
    assert.deepEqual(await post(body, { secret: 's', verify: async () => true }), { status: 200, reachedHandler: true });
});

test('rate limits a single IP after 5 submissions', async () => {
    const body = { ...real, _ts: Date.now() - 20000 };
    for (let i = 0; i < 5; i++) assert.equal((await post(body)).status, 200);
    assert.equal((await post(body)).status, 429);
});

test('uses the Vercel-set client IP, not a spoofable X-Forwarded-For', () => {
    const { clientIp } = require('./spam-protection');
    assert.equal(clientIp({ headers: { 'x-real-ip': '1.2.3.4', 'x-forwarded-for': '9.9.9.9' }, socket: {} }), '1.2.3.4');
    assert.equal(clientIp({ headers: { 'x-forwarded-for': '9.9.9.9' }, socket: { remoteAddress: '5.6.7.8' } }), '5.6.7.8');
});

test('flooding with many IPs does not reset an existing IP\'s count', () => {
    const { isRateLimited } = require('./spam-protection');
    const now = Date.now();
    for (let i = 0; i < 5; i++) isRateLimited('attacker', now);
    for (let i = 0; i < 6000; i++) isRateLimited(`fake-${i}`, now);
    assert.equal(isRateLimited('attacker', now), true);
});
