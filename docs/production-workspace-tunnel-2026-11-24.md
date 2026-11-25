# Workspace Publication And Optimized Tunnel

Date: 2026-11-24. All displayed times use Asia/Shanghai.

## Active Release

- Public entry: https://contributors-helped-uses-hosted.trycloudflare.com/
- Release: `workspace-20261124-v2`.
- Frontend build: `build-workspace-20261124-v2`.
- Published at 09:41:01; public verification completed at 09:42:20.
- Source SHA256: `2477272ddda2f5f2a49e5efc30ffa5a22a6632f5e985ea1728392779a4d18b6d`.
- Release SHA256: `14673544d3b563801bfeda97bafac49eaf102b980726664daf05e1e7095b4ec8`.
- 862 source/configuration fingerprints matched before/after build and after publication. Uncommitted workspace changes were included. Environment files were hashed, never copied into artifacts.
- Fully compiled current backend and rebuilt frontend; no selective backend overlay. The compiled backend JavaScript matched the previous sealed release exactly.
- Active pointer: `.local/production-active.json`. Previous release `failed-shot-retry-20261124-v1` retained unchanged for recovery.
- Control/API/web ports: 4202/4212/4182. Manager/API/web PIDs: 32384/15060/41724. Workers enabled.
- No database migration: all 95 migrations already applied and the artifact schema contract was unchanged.

## Public Entry

- Tunnel PID: 49836. Target: `http://127.0.0.1:4182`.
- Explicit HTTP/2 transport, IPv4 edge connection, automatic binary updates disabled; registered connection verified.
- Production static build, same-origin streaming API proxy, Brotli/Gzip negotiation and immutable hashed-asset caching retained.
- Six entry-linked public JS/CSS responses matched sealed artifact hashes; compression and immutable cache headers verified.
- 53 previous assets retained for already-open browser compatibility. No development source modules or video catalogue requested by the login page.
- New-origin CORS preflight passed. Old tunnel PID 17220 was identified by process name and loopback target, then stopped only after the replacement passed public verification. Its previous URL is retired. Other tunnel processes were not stopped.

## Validation

- All workspace typechecks passed; server, API and web builds passed.
- Frontend: 145 files, 1261 tests passed in the final full run. Initial parallel-load run had four failures; the same frontend tests passed without source or timeout changes after reducing concurrency. Initial report retained.
- Backend key regression suite: 158 tests passed in the final full run. One obsolete enterprise-tenancy test was corrected to require creator-private access even for enterprise administrators. No business access rule was relaxed. Initial report retained.
- Runtime/artifact/service/autostart/gateway: 19 tests passed.
- Candidate and public browser checks passed at widths 1440, 390 and 360; no page errors or horizontal overflow. Additional agent-browser checks confirmed login controls and no runtime errors.
- Public health and readiness passed; three readiness probes reported schema, Redis, workers and speech healthy, without blockers or warnings. Anonymous task access returned 401.
- All 809 active ready storage objects passed checks. Database backup/isolated restore matched 131 table counts; one existing media file was restored to a temporary object and verified. Temporary restore databases/objects were cleaned up; original business objects were not overwritten.
- Previous API booted on a restored current-schema database with workers disabled, verifying additive-schema rollback compatibility.
- No running generation task, and generation/outbox/material/campaign/order queues were empty immediately before promotion. No paid model calls or production business-task creation were performed as deployment smoke tests.

## Performance Samples

Three independent browser contexts on the current machine/network, each followed by a cached reload:

| Mode | Login Visible | Requests | Transferred |
| --- | --- | --- | --- |
| Cold | 1.576-2.282 seconds | 10 | about 131 KB |
| Warm | 1.072-1.093 seconds | 10 | about 2 KB |

These are same-machine/network samples, not geographically independent checks, a before/after improvement claim, or an availability/latency guarantee.

## Evidence And Operation

- Reports: `.local/reports/workspace-20261124-v2/`.
- Local publication script: `.local/runtime/publish-workspace-20261124.mjs`.
- Verify source/artifact parity: `node .local/runtime/publish-workspace-20261124.mjs verify-source`.
- Sanitized service status: `node scripts/production-service.mjs status --control-port=4202`.
- Cloudflare logs: `.local/runtime/optimized-tunnel-workspace-20261124-v2.err.log`.
- This remains a temporary Quick Tunnel backed by this local computer, network and running processes. No fixed domain, cloud-hosted compute, scheduled auto-reconnect or boot service was installed.
- Browser checks were unauthenticated. Authenticated business behavior was covered by isolated-database integration tests, not real user writes on the public site. The restore rehearsal is local commerce-schema and single-media coverage, not complete off-site disaster recovery.
