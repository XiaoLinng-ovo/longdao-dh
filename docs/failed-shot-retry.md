# Failed-Shot Retry

## Behavior

- Saved shot: retain its asset and provider identity.
- Queued/running provider job: query the existing job, never create another.
- Completed provider job without a saved asset: download the existing result.
- Confirmed failed/cancelled job: after user confirmation, archive the old attempt and prepare a new attempt with a new idempotency key.
- Uncertain submission with no job ID: block repeat submission until reconciled.
- Prepared, never-submitted attempt: may be submitted once.

The confirmation shows retained, regenerated, unsubmitted, polled and downloaded shot counts. New submissions can incur compute charges; no refund is implied.

## Request And Attempt Identity

New submissions persist the actual prompt, exact duration, model, size, native audio policy, pinned configuration revision and private reference image before dispatch. Retries reuse those bytes; reference hash and configuration mismatches fail before submission. Successful predecessor assets and tail-frame dependencies remain unchanged.

Legacy tasks retain their original shot ID as the first idempotency key. Historical failed shots without per-request snapshots use their fixed task snapshot, with an explicit warning that byte-identical reconstruction is not guaranteed. Missing fixed task snapshots fail closed.

The prepared-to-submitting transition is atomic. Timeouts with ambiguous submission outcome are not automatically resubmitted. Attempt-specific writes cannot overwrite a newer current attempt. Old upstream IDs and sanitized errors remain available through the creator-only shot-attempts endpoint.

Batch and standalone confirmations are transactional and idempotent. A plan expires or is rejected when execution state changes. JSON object key order does not change plan identity.

## Database And Release

Migration: apps/server/migrations/postgres/0095_original_shot_attempts.sql.

It adds attempt history, current-attempt references and standalone confirmation records, and backfills existing checkpoints without deleting their provider IDs or assets. The readiness probe requires both new tables. Apply migrations before starting the new server build. Back up the production database first and use the existing release procedure; this change does not itself deploy or migrate production.

No automatic retry loop, automatic refund, credential replacement or upstream remediation is added. An inactive upstream credential can still cause the newly submitted attempt to fail until the compute platform fixes it.

## Verification

All provider calls are mocked. Integration tests use disposable databases and real FFmpeg decoding/assembly of generated local fixtures, not paid models.

- tests/original-shot-retry.test.mts: action classification, safe errors, same-key 8s+7s submissions.
- tests/original-shot-retry.integration.test.mts: second-shot failure, batch/standalone plan and commit, duplicate/concurrent confirmation, cross-user isolation, pinned reference corruption/config checks, request identity preservation and final assembly.
- Existing boundary, recovery, duration and tail-reference integration suites protect successful paid checkpoints.
- Browser fixture: run node tests/shot-retry-qa-server.mjs, then node tests/shot-retry.browser.mjs. The QA server blocks non-fixture API writes; the browser test also intercepts confirmation calls. It verifies 1440px, 390px and 360px dialogs, fee warning, confirmation, Escape and focus restoration.

