# Native Storyboard Production Update, 2026-11-21

Status: published at 2026-11-21T08:30:38.382Z; public smoke and browser verification passed after cutover.

## Running Release

- Origin unchanged: https://metallic-percent-bike-female.trycloudflare.com/
- Release: native-storyboard-20261121-v1.
- Frontend: build-native-storyboard-20261121-v1.
- Release SHA256: d744303fb96c7d93e6190c6ea71632dba5f40176aeba230c0bda938a9ea19628.
- Source SHA256: 3c9f60900653aadae13c37892cc6be53b89f8a01b29d1428c5fe3004447c9354, 813 source/configuration files.
- Immutable Web/API built from the workspace including existing uncommitted changes; none reverted. Source fingerprints matched before/after build and cutover.
- Production control 4202, API 4212, gateway 4182: manager 11416, API 30904, gateway 38632; ready and healthy after publication.
- Cloudflare tunnel retained; public address unchanged. Active pointer: .local/production-active.json.
- Production workers=false. Existing source-development supervisor 4201/API 4000/Vite 5173 remains ready, with workers=true and latest generation source loaded. No duplicate worker set started.
- Previous immutable enterprise-ai-20261121-v1 retained. Temporary candidate control 4233/API 4232/gateway 4192 stopped after successful public verification.

## Enabled Behavior

- Saved visible storyboard is the canonical generation input; changes invalidate confirmation. Save and reconfirm before starting a new production.
- Confirmed revision and immutable storyboard snapshot persist with the task and are reused on retry.
- Eligible workflowVersion=2 productions without legacy video tasks use saved-storyboard-native-v1. Supported Longdao Seedance 2.0/2.5 requests enable generate_audio; native mode preserves returned sound rather than replacing it with standalone TTS.
- Voiceover uses transcription for checking and subtitle timing only. Missing audio or mismatched narration blocks composition without automatically resubmitting paid generation.
- Transcription capability is configured with credentials; faster-whisper-large-v3-turbo gateway at loopback 8001 reported ready, transcription=true, busy=false. No credentials printed.
- Existing paid tasks and finished videos are not automatically regenerated or migrated. Visual obedience and cross-shot voice/music/transition consistency are not guaranteed; strict ASR normalization can reject spelling or recognition differences.

## Database Migration

- Applied pending 0091_reference_image_optimization_only.sql transactionally after backing up affected configuration preimages and constraint definitions.
- Removes obsolete reference_image_chat assignments; no model configurations, credentials, media or historical requests deleted.
- Affected preimages: enterprise_ai_bindings 1, platform_ai_capabilities 1, enterprise_ai_settings 0, enterprise_model_catalog 0.
- Backup: .local/backups/native-storyboard-20261121-v1-configuration-1795249748228/before-0091.json.
- Backup SHA256: 79002e74d88931492b6b90c8f5ab67a976f1170e6c8fb9e33ba273ec3608a3fd.
- Read-only migration inventory after cutover: 91 files, 91 applied, no pending migrations.
- This backup covers affected configuration only, not full database/media disaster recovery. Native storyboard/audio implementation itself required no migration.

## Verification

- All-workspace TypeScript typecheck passed.
- Runtime/artifact/supervisor/autostart/gateway tests: 18 passed.
- Exact immutable backend native-audio/storyboard tests with mocked upstream and disposable database: 12 passed.
- Image optimization integration: 9 passed, 1 browser test skipped.
- Candidate and public login, forgot-password and join-enterprise pages passed at desktop 1440 and mobile 390; no page errors, failed requests, unexpected HTTP errors, overflow or development resource references. Public login screenshots visually inspected.
- Loopback/public API health returned exact release and connected database; CORS preflight passed. New and previous JS asset SHA256 matched release bytes; 215 previous hashed assets preserved with collision checks.
- Anonymous enterprise AI access returned 401; /.env, /src/main.tsx and nonexistent JS returned 404.
- Earlier implementation validation is recorded separately in seedance-native-audio-storyboard-2026-11-21.md. This deployment did not run the entire repository suite or submit a real paid Seedance generation.

## Maintenance And Boundaries

Run from the repository root; preserve explicit ports and worker mode:

~~~powershell
node scripts/production-service.mjs status --control-port=4202
node scripts/production-service.mjs stop --control-port=4202
node scripts/production-service.mjs start --manifest=.local/production-active.json --control-port=4202 --api-port=4212 --web-port=4182 --workers=false
~~~

Stop is graceful and temporarily interrupts the public site. Do not start production workers until independent worker admission and ownership handoff are completed. Current production generation still depends on the source-development workers.

Full worker admission remains blocked in .local/reports/native-storyboard-20261121-v1-worker-gate.json. This is a verified Web/API publication, not independent production worker acceptance, a complete storage audit, media restore exercise or permanent cloud deployment. Quick Tunnel depends on this computer, network and processes; no new boot recovery was installed.

The cutover helper retained the previous application/pointer and a recovery path, but a schema-aware full rollback was not rehearsed. Do not restore an old database over new business writes or assume older application artifacts are automatically compatible with migration 0091.

No production login submission, paid generation, upload, email, payment or business test mutation was performed. Only the documented configuration cleanup migration changed live data.

## Evidence

- .local/reports/native-storyboard-20261121-v1-build.json
- .local/reports/native-storyboard-20261121-v1-deployment.json
- .local/reports/native-storyboard-20261121-v1-migration.json
- .local/reports/native-storyboard-20261121-v1-artifact-tests.json
- .local/reports/native-storyboard-20261121-v1-artifact-tests.log
- .local/reports/native-storyboard-20261121-v1-smoke.json
- .local/reports/native-storyboard-browser-candidate-20261121.json
- .local/reports/native-storyboard-browser-public-20261121.json

