# Draft-First Storyboards V1

## Workflow

New creative tasks capture `draftFirstVersion: 1`. They integrate the saved product
brief, fact-pack provenance, reference analysis, original user selling points,
backend instructions, delivery settings and variant strategies into one comprehensive
prompt. This replaces concept screening. One integration is shared by the whole task,
followed by one script request per requested variant. No automatic content audit or
whole-script repair is dispatched.

The comprehensive prompt is visible and editable in the workbench. Saving edits does
not request a model. Normal regeneration reuses a matching prompt. Explicit
reintegration increments a saved revision and creates a new confirmed creation plan.
The input fingerprint includes product/image/reference inputs, model/configuration,
backend instructions and settings. Changes invalidate the cache; stale edits are not
silently applied to changed source material.

## Boundaries

- Draft validation requires a renderable object/shot skeleton, not editorial approval.
- Unverified user statements stay attributed to the user, not independent verification.
- Missing coverage, contradictory information and duration-fit concerns are advice.
- Incomplete optional metadata is parked with its original JSON for inspection.
- Draft saves and human confirmations make no AI requests on the new path.
- Human confirmation hashes the saved script and relevant source/settings snapshots.
- Video planning/commit still checks authorization, source ownership, confirmation,
  supported durations, speech timing, executable plans and quote/budget/idempotency.
- Coverage descriptions, reference-style reviews and fact-evidence completeness are
  not prerequisites for approved-draft video execution.
- Genuine execution errors do not delete the draft or automatically pay to rewrite it.

## Persistence And Recovery

The existing creative request journal saves the paid response before validation,
including raw and schema-invalid output. Limits for the new policy are one `concept`
(integration) and one `script` request per variant, zero `audit` requests. Unknown
executions block automatic resubmission. Resume replays receipts and prompt/script
checkpoints rather than repeating successful requests. Complete confirmed scripts
used for video execution do not trigger prompt integration.

Saved historical task snapshots are not upgraded. Known legacy editorial/audit
failures can explicitly enter the new creation workflow, preserving their old tasks
and requests. This creates a new cost-confirmed task, not a free claim to have
recovered the identical historical draft.

`DRAFT_FIRST_ENABLED=false` disables the new default for subsequently created tasks;
already-created task versions remain unchanged. The existing
`REFERENCE_ADAPTATION_ENABLED=false` legacy compatibility switch also remains effective.

Independent user-requested AI critique is not added in this batch. Existing local
execution/readability hints and generated advisory notes remain nonblocking for
draft confirmation; there is no hidden automatic critique request.

## Verification

`tests/draft-first-plans.test.mts` covers call counts, cache invalidation, edited prompts,
schema-invalid drafts, unknown execution and reuse of complete scripts. The
`tests/fission-draft-first.integration.test.mts` fixture uses a disposable database,
in-memory storage and a local fake provider to exercise API, worker, persistence,
editing, confirmation, regeneration and video plan/commit without dispatching real
paid video jobs. The shared fixture pins historical tests to their old policy.
