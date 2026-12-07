# Required Benefit Emphasis

Date: 2026-12-03

## Problem

A script requested to emphasize warmth only mentioned a fleece-lined, thickened
garment. Related product features were treated as benefit coverage, while the
audible message remained focused on appearance.

## Repair

- Shared generation instructions now distinguish features from audience benefits.
  The requirement must land in actual voiceover, subtitles or a clearly meaningful
  visual. Selling-point metadata, titles and production tips alone do not count.
- The same policy reaches concept selection, original planning and final audit.
  Synonyms and target-language equivalents remain valid; no keyword gate added.
- Audit requests include an advisory per-requirement report: coverage, emphasis,
  reason and exact evidence attributed to a shot and visible script field.
- The server verifies report indexing and quotes against actual shot text.
  Missing or malformed advisory reports produce a nonblocking verification hint,
  not INVALID, and cannot trigger an uncontrolled regeneration loop.
- Grounded weak-emphasis findings use the existing script-generation retry budget
  (two retries total shared with other repair work). No extra concept-selection
  loop or video-generation request is introduced.
- A factual/technical pass is retained if later quality attempts remain weak or
  fail structural validation. Remaining weakness is displayed as a warning.
  Audit unavailability and unknown submissions are not converted into success.
- Ordinary evidence reminders are distinct from weak expression and do not cause
  automatic rewriting. Unsupported factual claims retain their existing rules.

## Preservation

No historical confirmed script, paid prompt, duration, quotation, creative pacing
rule, visual anchor or continuity snapshot is rewritten. No migration or automatic
business-task retry is performed. Future script creation uses the new policy;
existing confirmed scripts require user editing or explicit new creation.
Script refinement may use up to two additional LLM calls within the already
configured retry ceiling; this is not a promise of zero model cost.

## Verification

Server typecheck/build and diff whitespace checks passed. 71 focused tests passed,
including screenshot-like wording, warmth synonyms, translated text, subtitles,
combined requirements, invalid quotations, warning-only fallback, bounded repair,
pending checkpoints, saved versions, unavailable audit, reference adaptation,
native prompts, continuity anchors and real local FFmpeg assembly. Tests use
fixtures rather than real paid generation; model judgment and video quality
remain subject to production sampling.

The request-journal and batch-render integration suites passed all 15 tests in
isolated databases, including paid-response replay and mock output failure
recovery. No actual provider calls were made for verification.

## Running Service

At 2026-12-03 17:24 Asia/Shanghai the source supervisor was restarting gracefully.
The old API remained healthy while one batch-fission business task was still
running. Readiness reported the archive worker offline during draining. The
supervisor will load the latest source after worker drain; activation has not
been confirmed. No worker was force-killed and no business task was modified.
