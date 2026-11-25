# Creation isolation regression plan (2026-11-25)

## Boundaries and implementation

- Catalog selection and product main images are workspace-scoped, reusable input data.
- Personal facts, constraints, reference-image selection, storyboard edits and task progress belong to an owner and a specific creation item.
- Starting from selection creates a new batch; resuming requires an explicit owned history ID. Matching selections never recover another draft.
- Retire only PUT product and PUT product/images shared-brief writes. POST main-image/reference remains authenticated and workspace-scoped; retain source-version, MIME, size and decoding validation.
- Reference-image requests carry expected user/workspace headers. Results arriving after any identity revision (including switch away and back) are discarded.
- Applying an optimized image changes the current local draft only. Explicit confirmation saves it to the item brief, with revision conflict protection. Other items and new creations remain unchanged.
- Shared catalog metadata must not invalidate personal confirmations. Editing an item invalidates that item's confirmation only.
- Keep successful video checkpoints and provider IDs. Retry failed segments according to provider outcome; uncertain submissions must not be blindly recreated.
- Subscription confirmations and upstream compute charges are separate. Zero local platform credits do not imply no upstream charge. Repeated recovery must not duplicate local confirmation.
- Never infer an owner for historical shared drafts. Only recover a task's own persisted snapshots.

## Additional defects found during implementation

- Storyboard persistence still compared the task-owned brief to shared product metadata. Use the same task brief inside the output transaction and share-lock its item and catalog rows.
- Commit already locks the policy row before rechecking access. Preserve that established lock order and verify the concurrent revocation race; no duplicate lock is needed in the shared planning helper.
- Retry planning re-rejected a historical single empty marker despite a definite HTTP submission rejection. Accept only that established legacy case; unknown outcome, multiple markers and existing configuration evidence remain blocked.
- Native recovery imposed strict duration on every five-second plan, unlike first rendering. Pass the explicit timing setting into both paths. Preserve-native remains the default; explicit strict mode still rejects incompatible padding.

## Test matrix

| Layer | Cases | Required outcome |
| --- | --- | --- |
| Route contract | GET image, POST prepare, retired PUTs | Legitimate input preparation succeeds; shared personal saves rejected |
| Images | expired source version, MIME/body failure, cache reuse, unauthorized user | Structured error, no corrupt cache or cross-workspace assets |
| Identity | user switch, enterprise switch, logout, switch back, cancellation | No stale image can be applied to the new context |
| Persistence | optimized image application vs explicit confirmation | Only explicit save changes the current task |
| Isolation | coworker/admin/foreign workspace, identical selection, history resume | Private draft stays private; history resume preserves the owner's edits |
| Concurrency | stale brief revision, permission revocation during commit | Conflict/forbidden response, atomic rollback |
| Billing | missing/expired/suspended subscription, download retry | No bypass; original confirmation reused, no local duplicate charge |
| Generation | native saved script, partial failure, provider terminal failure, unknown submission | Saved edits used; successful shots reused; uncertain paid calls not duplicated |
| Browser | desktop 1440, mobile 390/360, real API and mocked model | Actual image pixels render, continued edit/version selection/save work, no page errors or modal overflow |

## Execution and monitoring

Use disposable databases with all migrations; never seed or migrate the business database. Use mock upstreams and in-memory object storage for image/video integration tests. No paid provider calls. Run heavyweight tests serially (Node concurrency 1; Vitest maxWorkers 1, fileParallelism false) to avoid resource exhaustion.

For every stage record pass/fail and inspect its output before proceeding. On failure locate the failed boundary, fix the implementation or stale fixture, then rerun the stage. Browser verification includes screenshots and loaded image dimensions, not HTTP status alone. Keep artifacts under artifacts/ and read-only health-check the running service after completion.

## Release gate

Run route/privacy/brief integration tests, identity/component tests, current native generation/retry/fault suites, browser image workflow and server/web typechecks. A completed mock run validates local contracts, not real provider quality or production deployment. Production promotion and database changes require a separate explicit deployment request; this regression patch needs no schema migration.

## Verified results

Primary monitored run: artifacts/creation-regression/2026-11-25T02-04-53-344Z/report.json. All eight stages passed with no skipped tests.

- Web identity, editor and routing: 106 passed.
- Product cache, task brief, privacy, session and permission APIs: 32 passed.
- Full worker rendering, saved scripts, second-shot retry and recovery: 28 passed.
- Native audio worker fault injection: 22 passed, including optional ASR/OCR failure and explicit cancellation.
- Image workflow integration with real browser and mock model: 10 passed. Desktop 1440 and mobile 390/360 rendered actual pixels and completed iterative edit, version selection and task-only save with zero page errors.
- Account isolation browser: desktop/mobile passed, three independent entries per viewport, explicit history resume and zero paid calls.
- Server and web typechecks passed.
- Final guard rerun: 44 passed (includes repeated permission/recovery tests plus native timing tests). Verified explicit strict mode rejects incompatible padding while subsequent preserve-native recovery still works. Log: final-guards.log.
- Final read-only service check at 2026-11-25 10:13 China time: health/ready HTTP 200, database/schema/Redis/workers ready, no readiness blockers or warnings. Running release: workspace-20261125-v2. Health evidence: service-health.json.

The health audit also observed ten existing disposable test databases. They were not attributed to this run and were left untouched; no broad cleanup was performed.

No production deployment, production migration or paid model request was performed. Real voice quality/emotion and upstream availability are outside mock verification. The source fixes still require a separate release.

Repeat the serial suite with: node scripts/test-creation-regression.mjs. The runner retains per-stage logs, start/end status, and 30-second monitoring updates, and stops at the first failed stage.


