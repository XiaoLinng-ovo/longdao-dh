# Appeal Entry Production Release

- Released on 2026-11-24 (Asia/Shanghai).
- Active release: appeal-entry-20261124-v1.
- Previous release: reference-guidance-20261124-v1, retained for rollback.
- Removed the duplicate My Appeals link from the message-center page header. Kept the inbox link with workflow-leave protection.
- Backend files are byte-identical to the previous sealed release. Schema manifests are identical; no database migration was executed.
- Services use web/API/control ports 4182/4212/4202; workers enabled and health checks passed.
- Existing public tunnel address retained; three public readiness probes and six entry-linked asset hashes verified.
- Web regression: 47 tests passed. Initial concurrent run had one 5-second timeout; rerun passed without changing code or timeout. Initial evidence retained.
- Backend appeal/upload regression: 20 tests passed. Runtime/artifact tests and workspace typechecks passed.
- Candidate and production authenticated browser checks at widths 1440, 390 and 360 verified exactly one page-content appeal link, successful navigation, reload persistence, no horizontal overflow and no page errors.
- Authenticated smoke checks used short-lived sessions for an existing active user. Temporary sessions were removed; no appeal, notification-read or generation mutations were submitted.
- All 859 active ready storage objects checked. Database backup/isolated restore matched 131 tables. One media restore and previous-backend rollback compatibility rehearsal passed.
- Before switching, no running generation task and no queued/active/delayed generation, outbox, material, campaign or order job was present.
- No paid model calls. Existing business data was not modified by deployment smoke tests.
- Evidence: .local/reports/appeal-entry-20261124-v1/.
- Publication tool: .local/runtime/publish-appeal-entry-20261124.mjs.
- Authenticated browser check: .local/runtime/verify-appeal-entry-20261124.mjs.

The public entry remains a temporary Quick Tunnel backed by this machine. Restore coverage is local commerce-schema and one media object, not complete off-site disaster recovery.
