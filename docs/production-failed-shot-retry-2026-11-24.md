# Failed-Shot Retry Production Release

Date: 2026-11-24 (Asia/Shanghai).

## Active Service

- Release: failed-shot-retry-20261124-v1.
- Artifact digest: 9e4d478b81cfa1e2ac0d4f74fee6c3a6b5ac2923026ec338276516f90579c4e2.
- Web gateway: http://127.0.0.1:4182; API: 4212; control: 4202.
- Workers enabled; readiness passed; supervisor health healthy with no issues.
- Active pointer: .local/production-active.json. Previous sealed release retained: creation-privacy-20261123-v4.
- Only eight relevant backend modules were overlaid on the previous sealed server. Frontend rebuilt from current workspace.

## Database

- Applied 0095_original_shot_attempts.sql to the active longdao_commerce database through the existing migration runner.
- Seventeen historical shot checkpoints now have seventeen initial attempt records. No current-attempt links missing.
- Existing provider job IDs and asset references verified unchanged. Business generation tasks and their statuses/timestamps verified unchanged after promotion.
- Pre-migration schema backup: .local/backups/resource-center-522cc19b09574bc5bd2e73868aa2dabd/commerce.dump, 5,483,939 bytes. Restored into an isolated temporary database; 129 table counts matched.
- Post-migration backup/restore verified 131 tables. This is a local commerce-schema backup, not off-site disaster recovery; roles/extensions and full media backup are outside its scope.
- Previous API booted against a restored current schema with workers disabled. Rollback compatibility checked without downgrading the production schema.

## Verification

- 108 backend tests, 61 frontend tests, and all workspace typechecks passed for this release.
- Full storage audit checked 805 active ready objects. One media object was backed up and restored to a separate key, verified, then removed.
- Candidate and production browser checks passed at 1440px, 390px and 360px; no page errors.
- Candidate and production authenticated attempts-history API returned 200 for the creator and 404 for another user. Temporary smoke-test sessions were removed.
- Production readiness passed three consecutive probes; GenerationTasksPage bundle hash matched the sealed artifact. Temporary candidate service stopped.
- No paid model calls, video retries, automatic refunds or business-task creation performed during deployment.
- Evidence and gate: .local/reports/failed-shot-retry-20261124-v1/.

## Public Tunnel

The preexisting tunnel repeatedly returned Unauthorized: Tunnel not found before deployment. A new HTTP/2 IPv4 quick tunnel was verified against this release:

https://arena-niagara-democratic-index.trycloudflare.com

The previous failed tunnel process (43732) was stopped only after the replacement was verified. New tunnel process: 17220. The published-origin pointer was updated. Quick Tunnel still depends on the local computer and network; this is not permanent cloud hosting.

