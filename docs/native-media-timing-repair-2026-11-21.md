# Native Media Timing Repair, 2026-11-21

## Incident

Task: 9417e9d3-d491-46cc-8fd9-6ab7af5734bb.
The latest inspected attempt had a saved first-shot video, but local duration validation rejected it. This is separate from the earlier pricing adapter failure. The persisted generic GENERATION_OUTPUT_PERSIST_FAILED hid ORIGINAL_NATIVE_DURATION_MISMATCH.

The requested duration was 8 seconds. Container duration was 8.096 seconds, decoded video duration was 8.041667 seconds (193 frames at 24 fps), and decoded stereo audio contained 389120 samples at 48 kHz (8.106667 seconds). The former 0.08-second guard rejected normal codec tail differences.

## Policy

Policy identifier: native-content-preserving-v1.

- Measure container duration, decoded video timestamps and frame count, decoded audio samples, and requested duration separately.
- Permit at most 0.25 seconds of source deviation and rendered extension per shot, 0.15 seconds of audio/video endpoint difference, and 0.5 seconds of cumulative extension per output variant.
- Reject absolute source start offsets greater than 0.05 seconds. Preserve valid relative track offsets with leading silence or cloned frames.
- Round output up to the 24 fps frame grid. Preserve every decoded 48 kHz stereo PCM sample; add silence or cloned tail frames only. Do not trim source PCM, stretch speech, or replace it with TTS.
- Shift later shots and subtitle offsets to actual output endpoints. Keep strict final frame, sample and audio integrity checks.
- Keep provider requests at their existing duration limits; local rendered segments may extend to 24.25 seconds. Total output remains limited to 180 seconds.
- Treat existing 5-second total outputs as exact-duration requests. If full native audio requires extension, return ORIGINAL_NATIVE_EXACT_DURATION_CONFLICT rather than silently clipping it. This limitation is intentional; it does not introduce a user-facing exact-duration selector.
- Reject missing audio, corrupt input, timestamp gaps, excessive offsets and mismatched transcript checks. Bounded timing repair is not a guarantee of semantic, visual or speech quality.

The native timing planner is separate from the legacy TTS planner. Requested storyboard durations, saved script snapshots, paid request identity hashes and provider fingerprints are not rewritten by local padding.

Final MP4 muxing uses a 48000 movie timescale. The default 1000 timescale rounded fractional-second edit-list durations and removed decoded tail samples; matching the audio sample rate avoids that error without weakening verification.

## Failure Handling And Recovery

Native errors retain their concrete code in task results instead of becoming a generic output persistence failure. Native timing metadata includes source measurements, output duration, cumulative adjustment, shot and variant where available, and the policy identifier. Diagnostic logs allowlist timing numbers and safe categories, not credentials or script text.

Relevant codes include ORIGINAL_NATIVE_DURATION_MISMATCH, ORIGINAL_NATIVE_AV_OUT_OF_SYNC, ORIGINAL_NATIVE_ADJUSTMENT_LIMIT, ORIGINAL_NATIVE_EXACT_DURATION_CONFLICT, ORIGINAL_NATIVE_TIMESTAMPS_INVALID, ORIGINAL_NATIVE_AUDIO_MISSING, ORIGINAL_NATIVE_AUDIO_INVALID, ORIGINAL_NATIVE_MEDIA_INVALID and ORIGINAL_NATIVE_RENDER_FAILED.

Recovery inspects all available cached native clips and their identities before permitting any fresh paid submission. A bad later cached clip stops the task before generating an earlier missing shot. Recovery preserves provider job IDs, saved assets and checkpoints; it never automatically regenerates paid clips to repair local assembly failures. Existing uncertain-submission safeguards remain in place.

## Verification

Completed against the current source:

- npm run test:original-native: 68 passed, no failures or skips.
- npm run test:original-native:integration: 26 passed, no failures or skips.
- node --test tests/recreation-verification.test.mjs: 14 passed.
- npm run typecheck:server and npm run build:server: passed. The final server build includes the latest source changes.
- Focused suites were added to scripts/verify-recreation.mjs; the full verify:recreation acceptance suite was not run.

Coverage includes threshold boundaries, 24/25/30 fps sources, exact-duration conflicts, cumulative budgets, source PCM preservation, two-shot timing shifts, malformed or missing tracks, cancellation, encoder failure, cache preflight and diagnostic redaction. Integration tests use disposable databases and mocked/local provider endpoints, not business database writes or paid generation.

A preexisting cancellation integration fixture lacked creator/membership/subscription access and stopped before media execution. The fixture now supplies those records so the intended cancellation phases are actually exercised.

## Saved Incident Clip Rehearsal

Read-only source object SHA256: 4886cb9f8a604ebeeded289686794166ce79110f60929413f22f7430d2a15e47.
Source decoded PCM SHA256: 8330b2732fd81558606affafd8bdfd2b058de795dfc596a478aa4e816c0feb37.

The actual saved first-shot bytes were processed locally through renderOriginalScenes. Output was 195 frames / 8.125 seconds. The original 389120 audio samples were preserved with 880 trailing silence samples, giving 390000 planned samples. Final AAC decoding yielded 390144 samples, including 144 encoder-padding samples within the existing strict bound. Final video assembly and audio integrity both verified.

ASR was a local fixture stub in this rehearsal to avoid an external transcription request. This proves the local timing/assembly path for this saved clip, not actual transcript correctness or completion of the full business task. Temporary output was cleaned up. No object upload, business task status mutation, paid generation request or task retry was performed.

## Runtime And Release Boundary

At final status inspection, source development was ready on API 4000 / Vite 5173 / control 4201 with workers enabled and the changed renderer loaded. The existing formal release seedance-pricing-20261121-v1 was ready and healthy on API 4212 / web 4182 / control 4202 with workers disabled.

This repair has not been packaged and activated as a new immutable formal release. Production task execution currently depends on source-development workers. Do not interpret this state as an independently deployable production worker release.

The service status command defaults to control port 4200, which is not the active formal service port. Inspect the current pointer and explicitly select its registered control port:

~~~powershell
Get-Content .local/production-active.json
npm run service:status -- --control-port=4202
npm run dev:status
~~~

Before rollout, build a new immutable release and run its artifact admission checks and targeted suites. Verify worker ownership to prevent duplicate consumers. Keep prior artifacts, the active pointer, provider IDs, source objects and checkpoints intact. Do not edit task status or delete cached clips as part of deployment. Any business retry must be explicitly initiated and may still require new paid generation for missing shots.

Rollback changes application artifacts only, not storyboard snapshots or cached media. The prior version still rejects this clip under the old duration policy; rolling back must not trigger automatic paid regeneration.

