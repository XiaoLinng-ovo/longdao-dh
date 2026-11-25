# Native Speech Repair Deployment: 2026-11-21

## Active Runtime

- Release: native-ready-20261121-v2.
- Artifact digest: 970c033bf827e500540a100b61fc97faf289836b1c4235e5ff9519c7d5c9eb43.
- Formal web: http://127.0.0.1:4182; API: 4212; control: 4202.
- Public origin: https://atmosphere-anything-craft-chapel.trycloudflare.com.
- Formal workers enabled; source-development API/Vite stopped to avoid competing consumers.
- Active release pointer and public origin file updated atomically. Previous pointers saved with the evidence.
- Speech gateway restarted with startup inference warmup disabled. Existing local weights loaded; no ASR/TTS inference was invoked.

## Repairs

1. Applied additive migration 0093 after a verified commerce-schema backup and restore rehearsal. The previously missing native_speech_reviews table is now present.
2. Recognition receipts bind the actual platform configuration source ID, revision and binding update time, rather than a static capability label.
3. Added schema-aware health and full application readiness: database structure, Redis, generation worker, loaded ASR/OCR capabilities, recognition policy and gateway code revision.
4. Worker-enabled formal startup requires successful readiness for the expected release. Runtime monitoring also checks readiness.
5. Restored formal worker ownership and replaced the unreachable public tunnel. Stopped only the superseded formal tunnel; unrelated tunnels were untouched.
6. Fixed the upload-retry test fixture to include a valid enterprise subscription. Production billing checks were not bypassed.
7. Full storage audit found five missing media objects from migration 0009's demo seed. Confirmed exact IDs, bucket and keys; saved original rows and changed only their availability to rejected/invalid with a reason. No records or objects were deleted and no substitute media was created.
8. Added reusable built-web browser smoke and isolated release restore evidence scripts; readiness integration is now part of the native regression command.

## Verified Evidence

Evidence directory: .local/reports/native-ready-20261121-v2/.

- Web: 142 files, 1234 tests passed on the full limited-concurrency repeat. Initial high-concurrency run had one 5-second timeout; both results are retained.
- All workspace typechecks passed.
- Native regression: 62 tests passed before release.
- Release server repeat: 46 tests passed, including real worker mock faults, readiness, scoped review, upload retry and supervisor recovery.
- Native recovery integration: 35 tests passed.
- Native media tests: 89 tests passed.
- Gateway Python mock: 4 tests passed.
- Native review browser: real dialog, synthetic media, all API calls intercepted; 1440/390/360 widths passed.
- Compiled candidate, final local and public pages: 1440/390/360 widths passed, no page errors or horizontal overflow, health 200 and unauthenticated task access 401.
- Storage: 790/790 active ready objects present with matching declared sizes after quarantining the five confirmed missing seeds. HEAD/size checks are not full content checksums for every object.
- Database restore: 121 commerce tables, matching counts, exported consistent snapshot, disposable database removed.
- Media restore: one existing file backed up locally, restored under an isolated object key, read back and SHA-256 verified, temporary object removed. Original object unchanged.
- Rollback rehearsal: previous API loaded against a disposable restore of the current additive schema, health 200 and protected task route 401. No schema downgrade and no business-data rollback performed.
- Artifact-bound gate passed with no blockers; evidence files are hashed.
- Formal /api/ready: schema, Redis, workers and speech all ready; no blockers. Public monitor healthy.
- The two named failed tasks remain failed with unchanged updated_at; no retry was submitted. No waiting/active/delayed generation jobs were present before or after deployment. Two historical database-only queued records remain untouched.

## Recovery And Limits

- Previous release: seedance-pricing-20261121-v1. See previous-active.json, previous-public-origin.json and database-restore.json in the evidence directory.
- Keep migration 0093 when reverting application code. It only adds a table/index; rollback testing does not authorize destructive schema downgrade. The default rollback planner may still require explicit schema review.
- Commerce-schema backups exclude PostgreSQL roles/extensions and the complete object-store byte set. The media rehearsal covers one file, not disaster recovery of the entire store.
- No real Seedance generation, paid provider request, ASR recognition or TTS synthesis was executed. Mock success does not certify actual provider speech accuracy or output quality.
- Public access currently uses a temporary Cloudflare quick tunnel. Its URL and connection are not a durable production-domain guarantee; monitor failures are surfaced rather than silently treated as healthy.
- This work did not install a Windows boot service or logon recovery task. Current API/web children are supervised; full-machine reboot recovery remains a separate operational setup.
