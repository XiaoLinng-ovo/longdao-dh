# Original Production Draft Timeout Repair

## Scope

Repair oversized model output instructions without weakening motion, interaction, product evidence or visual continuity. This change does not introduce streaming, unified narration, generated identity references or guarantees of cross-clip visual consistency.

## Model and Server Responsibilities

- `OriginalPlanDraft` / `OriginalProductionDraft` describe model-authored decisions. The final `CreativeBible`, `StoryTimeline` and `ContinuityContract` interfaces remain intact.
- Draft examples no longer invoke the final normalizer. Product snapshots, versioning, document references, asset authorization and review defaults are server-owned.
- Every timed beat still has action, visual, camera, opening state and ending state; people and interactions reference shared identities. Selling-point coverage still links actions to observable evidence.
- Sparse continuity overrides are expanded using compatible prior state and current bible/timeline defaults. New scenes do not inherit stale identities.
- Local video beat prompts now carry opening/ending states and interaction results, in addition to the unchanged anchor/layout prefix and mandatory suffix.
- Existing variants supply creative summaries for deduplication rather than repeating execution contexts and snapshots.

## Request Policy

- Server-generated original storyboard prompts carry `productionDraftVersion: 1`.
- These storyboard/batch-fission script requests have a 300-second deadline and zero internal HTTP retries. Explicitly configured lower deadlines remain respected.
- Journal-controlled script requests receive this same policy; audit, screening, reference analysis and legacy calls keep their existing policies.
- Known structural failures still use the existing maximum of two repair attempts. Timeout/network/unknown execution does not trigger structural resubmission.
- Failure metadata now persists with storyboard tasks, including attempts, response phase, deadline, available header/attempt timing, request ID and usage observation. Secret values are not logged.
- A timeout does not establish whether the supplier executed or charged the request. No automatic paid fallback is added.

## Prompt Regression Fixture

Same 15-second cup fixture, before and after this repair:

| Measurement | Before | After |
| --- | ---: | ---: |
| System + user prompt characters | 16037 | 10262 |
| Required-output example characters | 9382 | 3953 |
| Timed beats in repaired draft | - | 6 |

The regression budget allows at most 65 percent of the former total prompt size and 45 percent of the former example size. Creative decisions and field limits are retained rather than removing motion/continuity rules to achieve a smaller number. These fixture sizes are not predictions of actual model latency or production request size.

## Verification

`tests/original-production-draft.test.mts` covers prompt size, field ownership, timeline coverage, sparse-contract expansion, final video state/interaction injection, JSON save/read compatibility, existing-version summaries, dedicated stage policies and one-POST behavior for request/body timeouts. Existing production, fast-cut, adaptation, staging, reference-policy and provider HTTP tests remain applicable.

Local API readiness is checked after source reload. No historical tasks are rewritten/retried, and no real paid model generation is part of this repair verification. Real script latency and creative quality still require an explicitly authorized canary.
