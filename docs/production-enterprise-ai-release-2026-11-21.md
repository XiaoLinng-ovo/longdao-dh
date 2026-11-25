# Enterprise AI Production Update, 2026-11-21

Status: latest workspace web/API published and verified at 2026-11-21T05:54:05.743Z.

## Running Release

- Origin unchanged: https://metallic-percent-bike-female.trycloudflare.com/
- Release: enterprise-ai-20261121-v1.
- Frontend: build-enterprise-ai-20261121-v1.
- Release SHA256: 9afb56c80d734aae05f32b70605b770b10cd870e2b8fbcfd267abe1d72b388db.
- Source SHA256: dc1921f23443e5c5983f9a574207df8c3253b401876074907df66fcc1659a21b, 795 source/configuration files.
- Immutable backend and same-origin frontend were built from the current workspace, including uncommitted work. No workspace changes were reverted.
- Control 4202, API 4212, gateway 4182. Manager 29128, API 44008, gateway 15972 were ready and healthy after publication.
- Existing Cloudflare tunnel 49044 retained. No tunnel replacement or public address change.
- Production workers remain disabled. Source-development API 4000 and Vite 5173 remain running; existing development workers retain ownership.
- Active pointer: .local/production-active.json. Previous pointer retained at .local/reports/enterprise-ai-20261121-v1-previous-pointer.json.
- Previous immutable release workspace-20261121-current-r3 retained. Temporary candidate control 4233/API 4232/gateway 4192 stopped after verification.

## Scope And Verification

- Includes named encrypted enterprise AI configurations, fixed API origin, independent six-purpose bindings, upstream model discovery/manual aliases, retryable validation and historical paid-shot credential checkpoints.
- Full workspace typecheck passed.
- Frontend suite: 137 files, 1202 tests passed. Initial default parallel execution exhausted local memory; the final complete suite used node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-file-parallelism from apps/web. Existing React act warnings did not fail the suite.
- Enterprise configuration/migration/tenancy isolated integration suite: 29 tests passed.
- Gateway/artifact/service/runtime/autostart suite: 18 tests passed.
- Read-only live migration inventory: 90/90 applied, no pending migrations. This deployment applied no migration, seed or database restore.
- Exact immutable frontend and backend handlers exercised in a disposable database with mocked upstream: named creation, discovery, filtering, manual models, master enable, independent binding, key-preserving rename, validation failure/retry, edit/binding dialogs. Desktop 1440 and mobile 390/360 passed; no real paid model calls or live account writes.
- Candidate and public browser: login, forgot-password and join-enterprise passed at 1440/390. No page errors, failed requests, unexpected HTTP errors, overflow or development-script references.
- Public and loopback /api/health returned the exact release and connected database. Public CORS preflight passed.
- New and previous JS entry assets returned 200 and byte SHA256 matched the immutable package. 139 previous assets preserved without overwriting mismatched hashes.
- Anonymous enterprise AI access returned 401. /.env, /src/main.tsx and nonexistent JS returned 404.
- Source fingerprints matched before/after build and before/after cutover. No frontend-only publication or mutable source backend was used for production.

## Maintenance

Run in the repository root. Preserve explicit ports and worker mode; the active pointer does not supply CLI defaults:

~~~powershell
node scripts/production-service.mjs status --control-port=4202
node scripts/production-service.mjs stop --control-port=4202
node scripts/production-service.mjs start --manifest=.local/production-active.json --control-port=4202 --api-port=4212 --web-port=4182 --workers=false
~~~

Stop is graceful and affects only owned services. It temporarily interrupts the public site. Never start a second worker set or remove the workers=false flag without independently completing worker admission and handing off the lease.

## Boundaries

Full production/worker admission remains blocked, honestly recorded in .local/reports/enterprise-ai-20261121-v1-worker-gate.json. This publication is a verified web/API update, not completion of the full storage audit, media restore exercise or independent production worker acceptance.

The old release was verified and the cutover helper includes a recovery path, but a schema-aware full rollback was not rehearsed. The previous artifact predates migrations 0089/0090, which were already applied before this deployment; never restore an old database over new business writes as an automatic application rollback.

No new database/media disaster-recovery backup was made during this deployment because no schema or data migration was needed. No production login submission, paid generation, upload, email sending, payment or business synchronization was performed for smoke acceptance. Quick Tunnel still depends on this computer, network and processes; no boot recovery or permanent cloud hosting was installed.

## Local Evidence

- .local/reports/enterprise-ai-20261121-v1-build.json
- .local/reports/enterprise-ai-20261121-v1-deployment.json
- .local/reports/enterprise-ai-20261121-v1-smoke.json
- .local/reports/enterprise-ai-browser-candidate-20261121.json
- .local/reports/enterprise-ai-browser-public-20261121.json
- .local/reports/enterprise-ai-artifact-browser/report.json and screenshots
