# Anchored Prompt Submission Repair

## Incident

The running source-service log identified task
72ff511d-95df-424b-a176-a13ea601001f failing at original-shot-service.ts:104.
The compiler audit called JSON.parse on the entire video prompt. Production
prompts now contain a visual-anchor/environment prefix, compact JSON body and
mandatory suffix, so this failed before video dispatch with an unexpected token.
The generic GENERATION_OUTPUT_PERSIST_FAILED label obscured this local cause.

Read-only database inspection confirmed the task already used media timing v2
and had no retained shot checkpoints. No business task was retried or mutated.

## Repair

originalShotPromptBody reads either the legacy JSON-only format or the exact
server-generated anchored envelope. The JSON body is the final compact line
before the known suffix; braces, quotes and line breaks in the anchor/layout
cannot be mistaken for the body. Malformed snapshots stop before dispatch with
VIDEO_SHOT_PROMPT_INVALID and a message that does not expose prompt contents.

Compiler auditing reads the persisted request snapshot through this reader.
Submitted prompts, mandatory prefixes/suffixes, paid identities, request seconds,
quotes and timing limits remain unchanged. Creative and continuity requirements
are not weakened. Existing cached assets and provider job IDs are untouched.

## Verification

- 80 focused tests passed: production prompts, legacy execution isolation, director
  plans, native audio, visual anchors and actual media duration tolerance, including
  the real 180-second-target FFmpeg boundary test.
- The shot-service integration passed with the anchored prompt reaching a local
  mock API once, retaining the suffix and environment and reusing its saved asset
  on the next call without another POST.
- Both native storyboard integration cases and the paid-shot retry integration
  passed. The extended shot-duration fixture was corrected to include two action
  beats and selling-point coverage; it then passed independently.
- Server typecheck, server build and git diff --check passed.
- Running source-development service reports ready on API 4000 / web 5173 with
  the two changed server modules reloaded.

Tests use disposable databases and local/mock services, not paid model generation.
This does not activate a new immutable formal release or automatically retry the
failed business task. The earlier timing repair was not the source of this error.
