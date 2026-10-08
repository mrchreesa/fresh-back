# Fresh and Clean enquiry API

`POST /submit-form` validates the existing website form and saves a signed lead into the Fresh and Clean WebM8 workspace before confirming success. The existing email notification follows the save. Email failure does not discard the stored enquiry; storage failure returns 503 so the form retains its answers for retry. Raw form contents are not logged.

Configure these server-only Vercel environment variables:

- `WEBM8_INGESTION_URL`: `https://webm8-platform.vercel.app/api/ingest/v1/leads`
- `WEBM8_INGESTION_KEY_ID`: the Fresh and Clean website integration key ID
- `WEBM8_INGESTION_PRIVATE_KEY`: its Ed25519 private PEM key

Keep the existing mail settings. Never put the signing key in browser code. The integration determines the workspace; form callers cannot choose one.

The client sends a stable `submissionId` and `submittedAt` when retrying unchanged answers. WebM8 deduplicates these atomically. Old cached clients can still submit without them, but cannot deduplicate retries. A changed answer or a new enquiry gets a new ID. A duplicate does not send a second email.

Names and contact details appear in the lead register. Every original answer, including address, free-text preferred date and the full 5,000-character message, is preserved in the lead's notes (the platform supports 10,000 characters). The typed date field is filled only for valid ISO dates. Acquisition source remains unknown unless independently measured; a website form alone does not prove the visitor came from an ad.

View saved records in WebM8 → Fresh and Clean → Leads. This applies to new submissions; previous email-only enquiries are not backfilled. Optional anonymous analytics remain separate and contain no form answers. No polling is added.

Run `npm test`. The tests use mocked storage/email and do not deliver enquiries.
