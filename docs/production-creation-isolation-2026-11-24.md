# Creation Isolation Production Release

Published on 2026-11-24 at 17:48 Asia/Shanghai.

- Release: creation-isolation-20261124-v1. Previous: native-timing-20261124-v1.
- Public origin unchanged: https://contributors-helped-uses-hosted.trycloudflare.com.
- API 4212, web 4182, supervisor 4202; generation workers enabled.
- Full backend/API/frontend builds; source fingerprint unchanged through publication.
- 153 focused web tests, 64 backend/mock tests, 19 runtime tests and workspace typechecks passed.
- Candidate and public authenticated read-only smoke: owner GET succeeds; enterprise peer and foreign-enterprise GETs return 404; all returned history rows verified against creator/workspace.
- Deployed desktop/mobile login and history checks passed. No paid model requests, new generation jobs or automatic task retries.

## Database

Production database: longdao_commerce. Migration runner completed; all 96 migrations already applied, latest 0096_persistent_enterprise_invitations.sql. No DDL change required.

Backfilled 14 inactive product batch item drafts with productBrief recovered only from their own generation_versions. Workspace and batch/task creator must match. Shared products.metadata was not copied or changed. Queued/running batches excluded. Other draft fields and historical task states unchanged. All 14 results verified against recorded snapshots. Unknown-owner legacy shared edits remain unassigned.

Backup: D:/work/智能带货平台/.local/backups/resource-center-3abf870c5a2c4e308790480a06c1ee1b

Schema dump restore verified 131 table counts; 888 active media objects audited; one media restore rehearsed. Backup is local commerce schema only, not an off-site/full-cluster backup. Previous API compatibility with restored database passed.

## Evidence And Rollback

Reports: .local/reports/creation-isolation-20261124-v1. Contains release gate, tests, backup/restore, pre-switch idle checks, applied data report, private pre-update draft snapshots, database verification and public verification. Pre-update snapshots contain private user data and must not be served publicly.

Previous sealed release/pointer retained. Rollback uses the prior manifest and gate with the established supervisor workflow. No schema downgrade required. The additive recovered task briefs are compatible with the previous schema; remove them only with an explicitly reviewed, compare-and-swap rollback using product-brief-before.json, never blind replacement of later user edits.

Limit: deployed smoke intentionally avoided new business writes and model generation. New-entry and save/continue mutation flows are covered by disposable-database integrations and the offline browser fixture, not a paid production run. The old fission-creative integration suite still assumes retired billing/shared-editor contracts and was excluded, as documented in docs/creation-entry-isolation.md.
