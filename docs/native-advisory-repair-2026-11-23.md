# Native Video Advisory Checks Repair

## Scope

This change implements the core execution repair, not the entire proposed appeals/billing system.
No paid video generation or production task retry is performed during verification.
Source changes are not automatically activated in the existing compiled formal release.

## Behavior

- Native ASR mismatch and uncertainty produce per-shot warnings, not task failure.
- ASR configuration/service/response errors and optional speech quota/queue exhaustion degrade to saved-caption timing.
- Optional ASR and OCR requests have a 60-second deadline each in the native worker path.
- Speech readiness failures are reported as optional warnings; schema, Redis and worker readiness remain required.
- OCR findings, missing OCR and typed OCR service errors are advisory.
- Saved subtitles (or saved narration when no subtitle exists) are authoritative for both legacy v1 and v2 tasks.
- ASR timing is reused only when reliable; otherwise a saved caption spans the shot. Recognition never rewrites saved text.
- Native PCM preservation and frame/sample integrity validation remain unchanged.
- Provider rejection, ambiguous submission, media corruption, cancellation, access and database failures remain fatal.
- Existing paid-shot identities, execution fingerprints and policies are unchanged. Old disputed receipts do not require approval to continue.
- Final asset metadata stores nativeCheckWarnings and distinguishes warning from passed validation.
- Result UI shows nonblocking warnings. Task list exposes a saved-shot preview entry.
- Original previews use the authenticated /api/v1/assets/:id/content route, including Range support, instead of private storage URLs.
- Restoring a failed task remains an explicit action but does not require a human ASR approval.

## Verification

- Server and web TypeScript checks.
- Renderer regression with real local FFmpeg, mocked ASR/OCR and zero model network calls.
- Full worker fault injection in a disposable database: persistence, saved-shot recovery, captions, final mux and warnings.
- Legacy disputed-receipt reuse completes without new video submissions.
- Provider rejection, ambiguous submission and cancellation remain covered as negative cases.
- Scoped review and authenticated preview integration, including Range and cross-workspace rejection.
- Frontend component tests for warnings, partial preview and explicit recovery without approval.
- Desktop/mobile browser fixture at 1440, 390 and 360 pixels, including playable local fixture media and no API calls.

The browser fixture and sine-wave video tests do not validate Seedance visual quality or natural speech quality.
The existing real Chinese mismatch is also retained as a saved-caption unit regression.

## Recorded Results

- Frontend focused regression: 47 passed.
- Full native worker fault injection plus review integration: 31 passed (before the additional Range test).
- Final review/receipt/recovery integration rerun: 31 passed, including authenticated Range playback and cancelled-task preflight.
- Renderer/workflow/evidence regression: 43 passed.
- Additional media/timing/caption/cancellation regression: 51 passed.
- Existing real first-shot file plus recorded ASR response: 1 passed, not skipped; final media rendered locally without network.
- Readiness/configuration regression: 3 passed.
- Desktop/mobile result fixture: 1440, 390 and 360 pixels passed, including screenshot inspection.
- Server/web type checks passed. Temporary browser-test Vite server was stopped; the formal service was not replaced.

These are separate test-group counts with overlapping coverage, not a combined unique-test total.

## Remaining Work

- Appeals schema, user submission/detail pages and administrator case processing.
- Persistent bell notifications/message center and delivery outbox.
- Compute-platform charge lookup/refund protocol, accounting reconciliation and compensation permissions.
- A standalone re-recognition action for completed tasks (the existing failed-task action only invalidates a receipt before explicit resume).
- Detailed per-shot cost confirmation and downstream dependency impact before user-requested regeneration.
- Formal-release build/deployment and an explicitly authorized controlled real-model acceptance run.

Do not label those remaining items as implemented or advertise automatic refunds.
