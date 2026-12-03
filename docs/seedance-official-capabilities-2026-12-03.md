# Seedance capabilities and local generation safeguards

Date: 2026-12-03

## Source and boundaries

Official creation API documentation checked during this change:
https://docs.volcengine.com/docs/ark/create-video-generation-task-api?lang=zh

- Seedance 2.0 explicit generation duration: integer seconds from 4 through 15.
- Seedance 2.5 explicit generation duration: integer seconds from 4 through 30.
- The official Chinese/English prompt length guidance is a recommendation, not a 12000-character rejection rule.
- Official returned duration is a whole-second approximation, floor(total frames / 24). The documentation gives 133 frames / 24 = approximately 5.54 seconds with returned duration 5.
- Automatic duration (-1), direct Ark multimodal inputs, other aspect ratios and resolutions are separate capabilities. They are not added to the existing multipart gateway merely by relaxing a validator.

The current application uses the previously verified Longdao gateway protocol, not the direct Ark JSON protocol. Its operation, resolution, pricing, PNG reference preparation and idempotency contract remain unchanged. In particular, the existing 720p landscape/portrait and single-PNG transport checks are gateway/integration boundaries, NOT claims about all official Seedance capabilities. Expanding these requires verifying the actual gateway contract and delivery renderer together.

## Changes

1. Model recognition and official duration ranges are centralized in seedance-capabilities.ts, including normalized case, namespace and dated Doubao names. Submitted model names are not silently rewritten.
2. Storyboard proposal, director plan, generation-clip projection, endpoint extraction, decoding and audio assembly no longer impose the obsolete 12-second clip ceiling. Actual submissions still validate the selected model's exact duration.
3. Proposals prefer fewer requests, with balanced lengths among equal request counts. A 15-second Seedance 2.0 story can be one request with five internal 3-second beats. A proposal does not overwrite an already confirmed storyboard.
4. The local 12000-character rejection is removed. The exact prompt and its hash remain preserved; no silent truncation is introduced.
5. Optional shot/script guidance is sanitized instead of invalidating the core plan. Invalid non-execution suggestions may be omitted; valid text is preserved.
6. New native Seedance tasks freeze mediaTimingPolicyVersion=3. Existing v1/v2 tasks do not change merely because the code reloads. A confirmed retry for a qualifying old native duration failure can upgrade to v3 without changing the paid request or confirmed script.
7. Legacy frozen generation plans with the old 12-second capabilities intersection remain resumable only when every other field and the original SHA-256 match. Altered clips, model, seconds or request counts remain rejected.

## Media v3

Requested/billed seconds stay unchanged. Provider-reported whole-second duration and decoded media duration are distinct evidence.

- Reported duration can be missing or lie within [requested, requested + 1); malformed or tier-changing evidence remains a review failure, not a new paid POST.
- Decoded video/audio may retain a fractional-second tail under one second. The existing AV endpoint guard is retained; minor audio codec endpoint shortfall is not treated as a new request tier.
- Final frame rounding can contribute up to one second per confirmed generation clip. The aggregate allowance is derived from the confirmed clip count, rather than an unrelated 0.5-second / 3-second / percentage ceiling.
- The versioned receipt carries clipCount and is validated through audio, assembly, screening and the user-facing duration display. Exact timing, when explicitly selected, is still enforced.
- Hashes, paid checkpoint identities, original PCM, cancellation/access checks, storage preflight and no-automatic-paid-resubmission behavior remain intact.

## Remaining local boundaries

The application's 180-second assembled-story budget and its corresponding 45-clip native budget remain local supported-workflow/resource boundaries. They are not official single-request limits. This change does not promise unlimited-duration rendering, all official resolutions, every input mode, guaranteed character/voice identity, or guaranteed acceptance by upstream content moderation.

Confirmed product facts, complete timeline coverage and the user's fast-action/continuity creative requirements remain meaningful checks. They must not be described as Seedance API rules. Script editing versus authoritative timeline synchronization is a separate issue identified in the preceding audit; this capability change does not claim to solve it.

## Verification

The dedicated seedance-official-policy suite covers full 15/30-second plans, many internal beats, aliases, old confirmations, malformed optional guidance, long prompts and one paid POST, fractional frame timing, strict-mode protection, and real FFmpeg 30-second media through boundary extraction, PCM preservation, assembly and screening.

Existing tests also retain explicit 2/3-second generation support for other compatible models. Such durations are never submitted to Seedance. Database integration tests use disposable databases and mocked providers; no real paid generation or automatic business-task retry is authorized by these checks.

Completed verification: 271 generation/media unit tests, 29 isolated integration tests, 37 targeted web tests and 85 gateway/billing/retry/verification tests passed. Both server and web TypeScript checks passed. These are local technical checks, not a paid-model quality or production deployment acceptance.
