const { createHash, randomUUID, sign } = require('node:crypto');

class FormError extends Error {}

function enquiry(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new FormError('Invalid form');
    if (body.website) throw new FormError('Spam detected');
    const fields = {};
    for (const key of ['Name', 'Phone-Number', 'Adress', 'Email', 'Requested-service', 'Day-of-service', 'Message']) {
        const value = body[key] ?? '';
        if (typeof value !== 'string' || value.length > (key === 'Message' ? 5000 : 256)) {
            throw new FormError(`${key} is too long or invalid`);
        }
        fields[key] = value.trim();
        if (key !== 'Message' && !fields[key]) throw new FormError(`${key} is required`);
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.Email)) throw new FormError('Email is invalid');
    const id = body.submissionId ?? randomUUID();
    if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
        throw new FormError('Submission ID is invalid');
    }
    const submittedAt = body.submittedAt ?? new Date().toISOString();
    const time = typeof submittedAt === 'string' ? Date.parse(submittedAt) : NaN;
    if (!Number.isFinite(time) || time > Date.now() + 300000 || time < Date.now() - 30 * 86400000) {
        throw new FormError('Submission time is invalid');
    }
    return { fields, id, submittedAt: new Date(time).toISOString() };
}

function leadEvent(submission) {
    const { fields, id, submittedAt } = submission;
    const requested = fields['Day-of-service'];
    const isoDate = /^\d{4}-\d{2}-\d{2}$/.test(requested) &&
        !Number.isNaN(Date.parse(requested)) && new Date(requested).toISOString().slice(0, 10) === requested;
    return {
        type: 'lead.created',
        occurredAt: submittedAt,
        lead: {
            externalLeadId: id,
            name: fields.Name,
            email: fields.Email,
            phone: fields['Phone-Number'],
            source: 'unknown',
            sourceDetail: 'Fresh and Clean website enquiry',
            serviceRequested: fields['Requested-service'],
            ...(isoDate ? { requestedJobDate: requested } : {}),
            // Keep every answer in full, including free-text dates and fields longer
            // than the lead register's compact summary columns.
            notes: [
                `Full name: ${fields.Name}`,
                `Phone: ${fields['Phone-Number']}`,
                `Email: ${fields.Email}`,
                `Address: ${fields.Adress}`,
                `Requested service: ${fields['Requested-service']}`,
                `Preferred date: ${requested}`,
                `Message: ${fields.Message || 'None provided'}`,
            ].join('\n'),
        },
    };
}

async function saveLead(submission, { env = process.env, fetchImpl = fetch } = {}) {
    const endpoint = env.WEBM8_INGESTION_URL;
    const keyId = env.WEBM8_INGESTION_KEY_ID;
    const privateKey = env.WEBM8_INGESTION_PRIVATE_KEY?.replace(/\\n/g, '\n');
    if (!endpoint || !keyId || !privateKey) throw new Error('Lead storage is not configured');
    const body = JSON.stringify(leadEvent(submission));
    const eventId = `lead.created:${submission.id}`;
    const timestamp = String(Math.floor(Date.now() / 1000));
    const hash = createHash('sha256').update(body).digest('hex');
    const signature = sign(null, Buffer.from(`WEBM8v1\n${timestamp}\n${eventId}\n${hash}`), privateKey).toString('base64url');
    const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-webm8-key-id': keyId,
            'x-webm8-event-id': eventId,
            'x-webm8-timestamp': timestamp,
            'x-webm8-signature': signature,
        },
        body,
        signal: AbortSignal.timeout(10000),
        redirect: 'error',
    });
    const result = await response.json();
    if (!response.ok || result.success !== true || typeof result.data?.duplicate !== 'boolean' || typeof result.data?.leadId !== 'string') {
        throw new Error(`Lead storage rejected the submission (${response.status})`);
    }
    return result.data;
}

module.exports = { FormError, enquiry, leadEvent, saveLead };
