# Actual Media Duration Tolerance V2

## Scope

New batch video tasks pin mediaTimingPolicyVersion=2. Missing versions remain
legacy v1. Historical failed duration tasks upgrade only during a confirmed retry,
not while planning or while a task is running. Direct task submissions without an
explicit policy version continue to use v1.

Provider request durations, quotes, paid shot identities and provider fingerprints
are unchanged. This is a local media adaptation policy, not a billing guarantee.
CreativeBible, StoryTimeline, visual anchors, continuity contracts and fast action
requirements are unchanged.

## Bounds

- Upstream numeric seconds metadata may differ by at most 0.25 seconds under v2.
  Missing metadata does not erase previously observed evidence. Malformed metadata
  or a different duration tier remains blocking and preserves the provider job ID.
- Downloaded native media is measured independently using decoded video timestamps,
  frame counts and 48 kHz PCM samples. Metadata is not proof of actual duration.
- Source deviation and rendered extension remain bounded to 0.25 seconds per shot.
  The audio/video endpoint difference remains bounded to 0.15 seconds.
- V2 total extension is min(3, max(1, targetSeconds * 0.05)) seconds, including
  upward quantization to the 24 fps frame clock. V1 retains its 0.5 second budget.
- Target requests remain limited to 180 seconds. Only a validated v2 receipt
  permits local audio assembly, frame verification, final screening and volume
  repair beyond 180 seconds, within the same total budget.
- Explicit strict mode still rejects extension. Corrupt files, missing audio,
  timestamp gaps, identity mismatches and unsupported request durations remain
  blocking. No trimming, speech speed changes or replacement TTS are introduced.

## Recovery And Delivery

Preserve downloaded source clips and paid identities before native timing review.
An excessive native duration returns ORIGINAL_NATIVE_DURATION_REVIEW_REQUIRED.
This state is not eligible for blind automatic paid retry. Existing previews and
downloads remain available; recovery validates all cached shots before new work.

Receipts distinguish targetSeconds, outputSeconds (frame clock) and measuredSeconds
(container). Final results display target and measured duration and identify bounded
adaptation as an advisory, not an assertion of visual or speech correctness.

## Verification And Runtime

Tests use local FFmpeg media, mocked provider HTTP and disposable integration
databases. They cover reported metadata, resume evidence, cumulative drift, strict
mode, source PCM hashes, cached-shot recovery and historical retry confirmation.
The long-output regression renders a 180-second target with bounded tails through
audio assembly, decoded frame verification and final screening. Legacy bounds are
tested independently and remain enforced without a valid v2 receipt.

Browser fixtures cover 1440, 390 and 360 pixel widths, target versus actual labels,
review-required status, media loading and overflow, with no paid business API calls.
Server/web type checks and builds are part of the verification.

Final results: focused backend run 136 passed, zero failed, one DB-dependent test
skipped; that audio-repair suite was rerun with its disposable database and both
tests passed. Storyboard/recovery integration: 23 passed. Frontend: 80 passed,
with the final stage-status change rerun separately (16 passed). Both browser
harnesses passed all three viewport widths. Server/web builds and type checks,
and git diff --check passed. The web build retains an unrelated mixed static/dynamic
import warning for MessageCenter.tsx.

The source-development service auto-reloads changed source on API 4000 / web 5173.
This change does not activate a new immutable production release, mutate business
task status, or initiate retries. No real provider generation or supplier billing
reconciliation was performed as part of this repair.
