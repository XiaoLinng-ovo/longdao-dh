# Seedance Pricing Repair, 2026-11-21

Published: 2026-11-21T09:05:20.801Z. Public smoke and desktop/mobile browser verification passed.

## Incident And Repair

Task: 9417e9d3-d491-46cc-8fd9-6ab7af5734bb. Its first shot failed during pricing, before a provider job was created. The strict gateway pricing decoder rejected generate_audio with HTTP 400. This was an adapter contract regression, not a rejected native-audio generation.

Pricing now sends exactly model, operation, resolution and duration_seconds. Audio remains enabled only in actual generation multipart. The corrected native regression mock rejects unexpected pricing fields instead of reproducing the faulty contract.

Saved confirmed storyboard snapshots and model-native audio remain unchanged. No independent TTS fallback was added. Quote version/echo/expiry checks, saved job recovery, idempotency and uncertain-submission protection are retained.

HTTP 400 pricing errors now use VIDEO_PRICING_REQUEST_INVALID and explain that repeating identical quotes does not fix invalid parameters. HTTP 401/403 advise checking credentials/permissions, 429 advises waiting, and transient failures advise retrying later. Only allowlisted error categories/reasons and safe request IDs are persisted; unknown upstream text is not echoed.

## Verification

- All-workspace TypeScript checks passed.
- Source protocol/native-audio regressions: 77 passed.
- Disposable database storyboard/checkpoint integration: 3 passed. The checkpoint suite passed again after adding a strict quote-400 failure scenario; this rerun is not an additional distinct suite.
- Exact immutable release: 52 tests passed, including strict quote fields, actual multipart generate_audio=true, saved storyboard edits, native audio integrity, quote failure/expiry, no duplicate paid POST and checkpoint cleanup. Upstreams mocked; integration fixtures use disposable databases, never the business database.
- Real quote through the exact compiled adapter using the affected enterprise configuration: HTTP 200, request ID 9d7f063e-1249-4523-b061-f391fc936974. Model seedance-2.0, image-to-video, 720p, 8 seconds. Pricing version and any returned expiry passed adapter validation. A sentinel stopped execution before generation fetch, with an independent network allowlist blocking non-pricing requests. Quotes: 1; generation requests: 0. Quote tokens/credentials were not logged.
- Affected task remained failed, cost_amount=null, shot rows=0 at read-only verification. No task reset or retry was performed. This does not assert the status of any internal reservation/refund ledger.
- Candidate and public login, forgot-password and join-enterprise pages passed at 1440 and 390px, with no page errors, failed requests, unexpected HTTP errors, development resources or horizontal overflow. Public mobile login screenshot inspected.
- Loopback/public health returned this release and database=connected. CORS checks passed. New/prior JS bytes matched SHA256. Secret/source/missing assets returned 404 and anonymous enterprise AI returned 401.
- No real paid generation was performed. Real visual obedience, native voice quality and cross-shot continuity remain unverified.

## Deployment

Origin: https://metallic-percent-bike-female.trycloudflare.com/

Release: seedance-pricing-20261121-v1
Release SHA256: 24c2b76abee5170210786fbc291b2661c4fc043988f6094fbdde9a39056bf7c3
Source SHA256: 1b6ed190cf2cd9f8ff7734de84816b4f566cad8953fb7aa4196613401c53fa69

813 source/configuration files fingerprinted before/after build and checked again after cutover. Existing unrelated workspace changes were preserved. Immutable package retained 265 prior hashed assets with collision checks. Previous native-storyboard-20261121-v1 retained for application rollback. Active pointer: .local/production-active.json.

Production: control 4202, API 4212, gateway 4182; workers=false; manager 44704, API 35784, gateway 29136 at verification. Source development: control 4201, API 4000, Vite 5173; workers=true; manager 33588, API 17912, ready after graceful source reload. No duplicate workers started. Candidate 4233/4232/4192 stopped. Tunnel unchanged.

No migration, seed, restore, media cleanup or live business write was performed. Release migration manifest matches the previous release. Independent production worker admission remains blocked; production jobs still depend on source-development workers. This is not a full storage/restore acceptance or permanent cloud deployment. Existing quick tunnel still depends on this computer and its network.

## Maintenance

Run from the repository root, preserving ports and worker ownership:

~~~powershell
node scripts/production-service.mjs status --control-port=4202
node scripts/dev.mjs status
node scripts/production-service.mjs start --manifest=.local/production-active.json --control-port=4202 --api-port=4212 --web-port=4182 --workers=false
~~~

A real retry must be explicitly initiated by the user. Do not manually change task status or automatically resubmit paid generation.

## Evidence

- .local/reports/seedance-pricing-20261121-v1-build.json
- .local/reports/seedance-pricing-20261121-v1-artifact-tests.json and .log
- .local/reports/seedance-pricing-20261121-v1-live-quote.json
- .local/reports/seedance-pricing-20261121-v1-deployment.json
- .local/reports/seedance-pricing-20261121-v1-smoke.json
- .local/reports/seedance-pricing-browser-candidate-20261121.json
- .local/reports/seedance-pricing-browser-public-20261121.json
- .local/reports/seedance-pricing-20261121-v1-worker-gate.json

