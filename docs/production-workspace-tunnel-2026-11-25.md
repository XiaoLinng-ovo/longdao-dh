# Workspace Publication And Optimized Tunnel

Date: 2026-11-25. Displayed times use Asia/Shanghai.

## Active Release

- Public entry: https://petersburg-beats-savings-necessary.trycloudflare.com/
- Release: `workspace-20261125-v2`.
- Frontend: `build-workspace-20261125-v2`.
- Published at 09:14:18; public verification passed at 09:15:34.
- Source SHA256: `b682b16e850959fde99f2780475ee493a29516d9c10ea1238c4d19635b7b1dcd`.
- Release SHA256: `176e49c2a8c4ddbf29d802db9baac2640a633c9aafb3e35f9b1aa320020a7b25`.
- All 877 inventoried source/configuration fingerprints matched before and after build and after publication, including uncommitted workspace files. Environment files were hashed, not copied into artifacts.
- Server, API and frontend were rebuilt. Compiled backend JavaScript matched the previous sealed release; the workspace already contained the running business code at the start of this request.
- No database migration was required: all 96 expected migrations were applied and the schema contract matched the previous release.
- Previous release `creation-isolation-20261124-v1` remains unchanged for rollback.
- Control/API/web ports: 4202/4212/4182. Manager/API/web PIDs: 50392/24308/37552. Workers enabled. Service health was healthy with no issues after the new tunnel became reachable.

## Optimized Public Entry

- Tunnel PID 50436 targets `http://127.0.0.1:4182`.
- Explicit HTTP/2 transport, IPv4 edge connection and disabled binary auto-update; tunnel connection registration verified.
- Retained production static assets, same-origin streaming API proxy, Brotli/Gzip negotiation, immutable hashed-asset caching and route-level lazy loading.
- Five entry-linked public JS/CSS resources matched sealed artifact hashes, with Gzip and immutable cache headers verified.
- Retained 124 previous asset files for already-open browser compatibility.
- Dynamic-origin CORS preflight passed. Old tunnel PID 36636 was verified by executable and target, then stopped after the replacement passed public checks. Other tunnel processes were not changed.

## Validation

- All workspace typechecks and server/API/web builds passed.
- Frontend full suite: 148 files, 1279 tests passed.
- Backend key regression suite: 181 tests passed using isolated databases and mocked paid-provider requests.
- Artifact/runtime/service/autostart/gateway suite: 19 tests passed.
- Corrected only a test fixture in `apps/web/src/app/routes.fission.test.tsx`: the route now receives its required MemoryRouter context. No business rule was changed. The first candidate was not published; final v2 was rebuilt and all suites rerun.
- Initial v1 runtime fixture allocated duplicate temporary ports and was rejected with `PORTS_MUST_BE_DISTINCT`; the unchanged suite passed on retry. Initial reports remain under `.local/reports/workspace-20261125-v1/`.
- Candidate and public browser checks passed at widths 1440, 390 and 360, with no page errors or horizontal overflow. Agent-browser additionally confirmed public login controls and no page errors.
- Three public readiness probes passed with no blockers or warnings. Anonymous generation-task access returned 401.
- All 888 active ready storage objects passed availability checks. Database backup and isolated restore matched counts for 131 tables. One existing media object was backed up, restored to a temporary key and byte-verified; originals were not overwritten.
- Previous API booted on a restored current-schema database with workers disabled. Temporary restore databases and objects were cleaned up by the rehearsal.
- No running generation task and no active/waiting/delayed generation, outbox, material, campaign or order queue jobs were present immediately before promotion.
- No paid model invocation or production business-task creation was performed for deployment verification. Browser checks were unauthenticated; business boundaries were tested in isolated integration tests.

## Performance Samples

Three independent browser contexts on this machine/network, each followed by a cached reload:

| Mode | Login Visible | Requests | Transferred |
| --- | --- | --- | --- |
| Cold | 1.723-2.108 seconds | 9 | about 131 KB |
| Warm | 1.089-1.112 seconds | 9 | about 2 KB |

These are local-network samples, not independent-region measurements, an improvement comparison or a latency guarantee. No development source modules or video catalogue were requested by the login page.

## Evidence And Operation

- Reports: `.local/reports/workspace-20261125-v2/`.
- Publication tool: `.local/runtime/publish-workspace-20261125-v2.mjs`, using the existing publication workflow with an explicit release ID.
- Source/artifact parity: `node .local/runtime/publish-workspace-20261125-v2.mjs verify-source`.
- Sanitized status: `node scripts/production-service.mjs status --control-port=4202`.
- Tunnel log: `.local/runtime/optimized-tunnel-workspace-20261125-v2.err.log`.
- This is still a temporary Quick Tunnel dependent on this computer, its network and running processes. No fixed domain, remote hosting, scheduled reconnect or boot service was installed. Local restore rehearsals are not a full off-site disaster-recovery solution.
