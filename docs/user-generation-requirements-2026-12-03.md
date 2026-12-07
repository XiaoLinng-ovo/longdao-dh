# User Generation Requirements Repair

Date: 2026-12-03

## Cause

Required selling points were compared against product facts using exact normalized
string equality before creation and again at confirmation. Combined entries,
paraphrases and user scene requirements could therefore stop otherwise valid work.

## Changes

- Removed exact-match prerequisites from generation, create recovery and readiness.
- Added shared requirement context to base prompts, both concept-screening paths,
  storyboard creation and image-based final audit.
- Preserved raw requirement grouping, punctuation and wording for traceability.
- Kept user requirements separate from verified product facts. No product facts
  are inserted or confirmed automatically.
- General non-quantified, non-guaranteed claims use the existing warning policy.
  Unsupported concrete parameters, prices, certifications and guaranteed claims
  remain subject to the existing blocking audit policy. Actual omission, conflicts
  and user-prohibited claims are not silently accepted.
- Historical FISSION_REQUIRED_FACT_MISSING failures retain their original records
  and requirements; users can continue through create without deleting the input.
- Removed stale pending-verification labels from the requirement editor.

## Scope And Verification

Focused tests cover combined/separate requirements, paraphrases, English input,
decimal prices, requirement/evidence separation, both screening paths, warning and
rejection handling, checkpoints and historical-task recovery. UI tests verify
continuation without editing or confirming product facts.

The integration fixture uses an isolated database, mock model responses and real
local workers/media processing. Its legacy-response fixture explicitly disables
reference adaptation only within the test process and restores that setting.
Reference-adaptation prompt propagation is separately tested. Model semantic
coverage and final video quality still need evaluation with real production data.

Verified: server and web typechecks; 59 focused server tests; 44 UI tests;
4 integration tests including legacy requirement-failure recovery, storyboard
confirmation and failed-output resumption.

No production deployment, paid model call, automatic paid regeneration, historical
prompt rewrite or execution-snapshot migration is performed by this repair.
Pacing, anchors, continuity and video request duration rules are unchanged.

## Running Service Verification

At 2026-12-03 16:38 Asia/Shanghai, the active service was verified as the
source-development supervisor on control 4201, API 4000 and web 5173.
Its automatic reload completed at 16:20:10, after the server edits. No tracked
server source edits were newer than that reload. The live frontend module
contains the new continuation label and no pendingFacts membership check.

API health and readiness returned HTTP 200: database/schema, Redis, workers and
video archive ready, with no readiness blockers. TRANSCRIPTION_NOT_CONFIGURED is
a nonblocking warning and was not changed. The frontend proxy reached that API.
The live login page rendered in Chromium with no page errors. Server and web
builds passed; the web build reported a mixed-import chunk warning.

The current source service already auto-loaded the repair, so no duplicate
workers, forced restart, database migration or paid job retry was needed.
This verifies activation on the running source service, not a switch to an
immutable production release or verification of an external public endpoint.
