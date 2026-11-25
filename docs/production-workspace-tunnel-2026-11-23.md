# Production Publication, 2026-11-23

Status: published and publicly verified. Times below use Asia/Shanghai.

## Entry And Release

- Public URL: https://freelance-yourself-documentary-assists.trycloudflare.com/
- Release: workspace-20261123-v2.
- Build: build-workspace-20261123-v2.
- Published: 2026-11-23 14:24:59; final public verification: 14:29:12.
- Release SHA256: 90a6ab6836446eacc4f68aa5094a73da2818151fd8b846f213c433c12a871a35.
- Source SHA256: 9fc140ccb4de9e1cd6b2118d1bca7a136e1de92b1d7fb44d5ee2e6fa111bc285.
- 855 source/configuration fingerprints match before/after build and after publication. Includes uncommitted workspace changes and the latest BillingPage changes; no business source edits or reversions made.
- Active pointer: .local/production-active.json. Prior release appeals-20261123-v1 retained.
- Production control/API/web ports: 4202/4212/4182; workers=true.
- Manager/API/web PIDs: 43776/44360/22684. Tunnel PID: 43732.

## Tunnel Configuration

- Production static gateway, same-origin API proxy, HTTP/2 Cloudflare transport, explicit IPv4 edge connection, automatic binary updates disabled.
- Existing application code splitting, Brotli/Gzip negotiation and immutable hashed-asset cache retained. Public Gzip and cache headers verified.
- 53 previous hashed assets retained for already-open browser compatibility, with collision checks.
- Prior tunnel not stopped; unrelated historical tunnels/processes were not changed. New runtime origin registration selects the new URL.
- This is a temporary Quick Tunnel, not a permanent hosted deployment or fixed-domain guarantee. It depends on this machine, network and running processes. No boot service installed.

## Verification

- All workspace typechecks passed.
- Frontend full rerun: 144 files, 1256 tests passed. Initial run had one 5-second search test timeout under parallel build load; initial report retained. Rerun used unchanged tests and configuration.
- Runtime/artifact/service/autostart/gateway tests: 19 passed.
- Candidate and public browser: 1440, 390 and 360 widths passed, no page errors or horizontal overflow. Anonymous generation API correctly returns 401.
- Public readiness: three HTTP 200 responses with expected release, ready=true. Host-observed request times 1160/225/231 ms, not a regional latency guarantee.
- Current and retained BillingPage/index JS hashes match sealed artifacts. Secret/source/nonexistent asset paths return 404.
- Database preflight: 94 expected/applied migrations; none pending or unknown. No migration performed.
- Current eligible resource audit: 20/20 objects present (HEAD/size only).
- 261 runtime JS modules match prior release exactly. Only two unreferenced compiled residue files omitted: server/modules/video-trial.js and server/workers/generation.recovered.js. Schema contract identical.
- Same-day server, permissions, upload retry, failure feedback, schema restore, media restore and rollback evidence reused transparently after runtime/schema comparison. Not rerun as new disaster-recovery proof. Gate passed and bound to this artifact.
- No real login submission, paid generation, payment, email, refund or test business mutation performed by this publication.

## Shutdown Recovery

- Graceful stop timed out on one established browser connection in the old static gateway; old supervisor cached its failed shutdown promise before API drain was initiated.
- Verified five queues had no active/waiting/delayed work and API had no compute child processes. Then stopped only verified old manager/gateway/API PIDs 48216/49016/7820 and started the accepted release. Other applications, browser and database processes were not stopped.
- This deployment did not change the supervisor shutdown implementation; the long-connection shutdown behavior remains a maintenance issue.

## Evidence

- .local/reports/workspace-20261123-v2/build.json
- .local/reports/workspace-20261123-v2/runtime-parity.json
- .local/reports/workspace-20261123-v2/acceptance.json
- .local/reports/workspace-20261123-v2/gate.json
- .local/reports/workspace-20261123-v2/deployment.json
- .local/reports/workspace-20261123-v2/tunnel.json
- .local/reports/workspace-20261123-v2/public-verification.json
- .local/reports/workspace-20261123-v2/public-browser/deployed-browser.json
