const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash, generateKeyPairSync, randomUUID, verify } = require('node:crypto');
const { enquiry, leadEvent, saveLead } = require('./lead-capture');

function form(overrides = {}) {
    return {
        Name: 'Capture test', 'Phone-Number': '+44 7700 900123',
        Adress: 'Test address', Email: 'capture@example.invalid',
        'Requested-service': 'End of tenancy', 'Day-of-service': 'Next Tuesday afternoon',
        Message: 'Please call before arriving.', website: '',
        submissionId: randomUUID(), submittedAt: new Date().toISOString(), ...overrides,
    };
}

test('retains every answer, including maximum-length notes and free-text dates', () => {
    const fields = form({ Name: 'N'.repeat(256), 'Phone-Number': '1'.repeat(256),
        Adress: 'A'.repeat(256), 'Requested-service': 'S'.repeat(256),
        'Day-of-service': 'D'.repeat(256), Message: 'M'.repeat(5000) });
    const event = leadEvent(enquiry(fields));
    for (const key of ['Name', 'Phone-Number', 'Adress', 'Email', 'Requested-service', 'Day-of-service', 'Message']) {
        assert.ok(event.lead.notes.includes(fields[key]), key);
    }
    assert.ok(event.lead.notes.length < 10000);
    assert.equal(event.lead.requestedJobDate, undefined);
    assert.equal(event.lead.source, 'unknown');
});

test('valid ISO dates populate the date field; other dates remain in the saved answers', () => {
    assert.equal(leadEvent(enquiry(form({ 'Day-of-service': '2026-10-20' }))).lead.requestedJobDate, '2026-10-20');
    assert.equal(leadEvent(enquiry(form({ 'Day-of-service': '2026-02-30' }))).lead.requestedJobDate, undefined);
});

test('rejects spam, missing fields, oversized answers and malformed submission identifiers', () => {
    for (const changes of [{ website: 'bot' }, { Email: '' }, { Name: [] }, { Message: 'x'.repeat(5001) },
        { submissionId: '../other' }, { submittedAt: 'not a date' }]) {
        assert.throws(() => enquiry(form(changes)));
    }
});

test('signs a stable event so a retry is acknowledged as a duplicate', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const env = { WEBM8_INGESTION_URL: 'https://example.invalid/api/ingest/v1/leads',
        WEBM8_INGESTION_KEY_ID: 'w8_test', WEBM8_INGESTION_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
    const submission = enquiry(form());
    let firstBody;
    const fetchImpl = async (url, options) => {
        assert.equal(url, env.WEBM8_INGESTION_URL);
        const headers = options.headers;
        const hash = createHash('sha256').update(options.body).digest('hex');
        const message = `WEBM8v1\n${headers['x-webm8-timestamp']}\n${headers['x-webm8-event-id']}\n${hash}`;
        assert.ok(verify(null, Buffer.from(message), publicKey, Buffer.from(headers['x-webm8-signature'], 'base64url')));
        const duplicate = Boolean(firstBody);
        if (firstBody) assert.equal(options.body, firstBody);
        firstBody = options.body;
        return { ok: true, json: async () => ({ success: true, data: { duplicate, leadId: 'saved' } }) };
    };
    assert.equal((await saveLead(submission, { env, fetchImpl })).duplicate, false);
    assert.equal((await saveLead(submission, { env, fetchImpl })).duplicate, true);
    await assert.rejects(saveLead(submission, { env: {} }));
    await assert.rejects(saveLead(submission, { env, fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }) }));
});

test('HTTP handler saves before email, reports storage failure and accepts saved leads despite email failure', async (t) => {
    const capture = require('./lead-capture');
    const nodemailer = require('nodemailer');
    let mode = 'accepted';
    const calls = [];
    t.mock.method(capture, 'saveLead', async () => {
        calls.push('save');
        if (mode === 'storage-failure') throw new Error('offline');
        return { duplicate: mode === 'duplicate', leadId: 'saved' };
    });
    t.mock.method(nodemailer, 'createTransport', () => ({ sendMail: async () => {
        calls.push('email');
        if (mode === 'email-failure') throw new Error('offline');
    } }));
    t.mock.method(console, 'error', () => {});
    const app = require('./server');
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    const submit = body => fetch(`http://127.0.0.1:${server.address().port}/submit-form`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    for (const scenario of ['accepted', 'storage-failure', 'email-failure', 'duplicate']) {
        mode = scenario;
        calls.length = 0;
        const response = await submit(form());
        assert.equal(response.status, scenario === 'storage-failure' ? 503 : 200);
        assert.equal((await response.json()).success, scenario !== 'storage-failure');
        assert.deepEqual(calls, ['storage-failure', 'duplicate'].includes(scenario) ? ['save'] : ['save', 'email']);
    }
    calls.length = 0;
    // Bots get a normal-looking success, but nothing is saved or emailed.
    assert.equal((await submit(form({ website: 'bot' }))).status, 200);
    assert.deepEqual(calls, []);
});
