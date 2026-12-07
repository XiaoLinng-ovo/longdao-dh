# Remote Browser Input Repair (2026-12-03)

## Cause

- The screenshot UI sent only a start/end drag after pointer-up; movement was not streamed.
- The driver performed login probes and screenshots before every queued command.
- The existing 250 ms command limit was unsuitable for continuous movement.
- Image containment and mobile scrolling could distort coordinates or shift the image on refresh.
- Driver interaction errors were not surfaced in the session view.

## Changes

- Added ordered down/move/up/cancel commands, coalescing only unsent consecutive moves.
- Corrected object-fit coordinate conversion and clamped captured movement at image boundaries.
- Added cancellation on capture loss, window blur and dialog unmount, plus a driver idle-release timeout.
- Kept ownership checks, session state checks and ordinary command limits; movement has a separate limit and release is never rate-limited.
- Prioritized queued input over login probes and screenshots; shortened open-dialog polling without suppressing it during pointer input.
- Surfaced safe interaction errors without recording screenshots, cookies or private browser endpoints.
- Preserved legacy click/drag clients and left video generation behavior unchanged.

## Verification

- Server and web type checks.
- Web login panel and pointer helper: 8 tests.
- Browser manager and video archive: 12 tests.
- Production UI browser harness at 1440 px and 390 px: live movement, scaled coordinates and close cancellation.
- Production Python pointer implementation against a local Chrome range input: movement before release, final position and cancellation.

Tests use local fixtures, not third-party verification challenges. Verification remains manually operated by the user; no solving or bypass is implemented.

## Runtime

The local source-development supervisor reloaded the API after the server edit. Existing browser child processes load Python code only at launch. Refresh the web page and create a new login session if an older session remains open. Do not terminate an active collection lease to replace it.

## Follow-up: Input Re-grab Failure (2026-12-04)

The full UI/client/HTTP/manager/Python-loop/Chrome path reproduced a failure
that the separate component and driver tests missed: a quick release and
re-grab hit the ordinary 250 ms command cooldown, returned
`BUYIN_LOGIN_RATE_LIMIT`, and caused the relay to cancel the drag. A rejected
intermediate move could cancel a held gesture in the same way. Successful
status polling also cleared operation errors, and the screenshot could push
the error and footer outside the visible dialog.

- Pointer starts now use a separate, bounded 20-starts-per-second budget.
- Excess intermediate moves are dropped without rejecting the gesture;
  release remains unthrottled and carries the final coordinates.
- Ordinary commands retain their 250 ms cooldown and session checks.
- Screenshot polling no longer clears operation failures. A successful new
  pointer gesture or explicit action clears them.
- The dialog shrinks its image area to keep the footer and errors visible;
  contained-image coordinate mapping and mobile scrolling remain intact.

Regression commands (with the local source frontend running on port 5173):

```powershell
node --import tsx --test tests/buyin-browser-login.test.mts
npm run test --workspace @longdao/web -- --run src/pages/product-selection/remote-pointer.test.ts src/pages/product-selection/BuyinBrowserLoginPanel.test.tsx
node --import tsx tests/remote-browser-input.integration.mts
node tests/buyin-remote-pointer.browser.mjs
```

The full-chain test runs the production Python main loop against a loopback
HTML range input in an isolated temporary profile. It verifies rapid re-grab,
movement before release, frame updates while held, final position and footer
visibility. It does not navigate to or operate a verification challenge.

## Follow-up: Stale Press and Missing Execution Feedback (2026-12-04)

The user still observed no movement and `BUYIN_LOGIN_POINTER_ACTIVE` after
the throttle fix. That report remains distinct from passing local fixtures.
The server previously treated writing to stdin as successful execution and
could keep a press active after losing the release. Frames also depended on
the input queue becoming idle and screenshot capture blocked input handling.

- Production pointer commands now carry private request IDs. HTTP success
  waits for the matching Python execution acknowledgment, not just stdin.
- Execution rejection returns a visible input failure. A four-second missing
  acknowledgment retires the driver instead of silently accepting more input.
- A new press releases an abandoned press before starting again. All release
  commands reach the driver, even if the server thinks input is already up.
- Screenshots run in an independent, bounded background task; continuous input
  no longer prevents fresh frames, and a slow screenshot does not block input.
- The full-chain fixture now uses the production stdio driver and temporary
  profile cleanup. It also checks multiple frames during continuous movement.
- Added protocol regressions for unrelated acknowledgments, execution failure,
  silent-driver timeout and recovery after a missing release.

Verification: eight server tests, acknowledged full-chain local Chrome range
test and server typecheck passed. Typecheck required `GOMAXPROCS=2` after the
default parallel compiler exhausted system memory. The development supervisor
reloaded the API and reported ready. The user's actual verification page still
requires manual re-testing in a newly opened login session; no challenge was
solved or automated as part of these tests.

## Confirmed Route Validation Corruption (2026-12-04)

The next user report showed immediate execution failure on every press. A
regression through the actual registered Fastify route reproduced the defect:
`{id,type:'pointer',phase:'down',x,y}` passed validation but reached preHandler
as `{id,type:'pointer'}`. Fastify's default removal of additional properties
mutated the payload while Ajv tried the other oneOf branches. The refresh
branch deleted phase and coordinates after the pointer branch matched. The
Python driver correctly rejected the resulting incomplete command.

Replaced branch-level additionalProperties removal with propertyNames allowlists.
Validation now preserves complete valid commands and rejects unknown fields,
invalid phases, missing coordinates and out-of-bounds coordinates. This change
is scoped to login command routes; global validation and authentication remain
unchanged. Earlier full-chain tests bypassed route validation and therefore did
not cover this failure. The fixture now uses the actual registered Fastify
schema before the manager, production stdio and local Chrome range input.

Verification: the new route regression failed before the fix with phase/x/y
missing, then passed after the fix. Nine backend tests, the route-inclusive
full-chain test and server typecheck passed. No third-party challenge was
operated; the user's verification screen still requires manual confirmation.

## Login Navigation Resilience (2026-12-04)

The user reported verification succeeded but the browser session then closed.
The original error was overwritten on process exit, so the exact cause cannot
be established from the old logs. The Douyin login probe had unhandled Playwright
navigation/context errors. It now retries those errors while the page remains
open, without discarding the browser or its verification progress. Closed pages
still fail, and cookie, host and challenge checks remain required. Verification
success alone is never treated as an authenticated account.

The API preserves safe driver failure reasons on exit; the dialog includes a
reconnect action for failed/disconnected sessions. The loopback integration
fixture now exercises the Douyin probe path rather than the Buyin probe path.
Five probe tests cover transient body/cookie/video errors, recovery, closed
pages, absent cookies and challenge checks. Backend and frontend focused suites
each passed ten tests; the route-inclusive full-chain fixture passed. Actual
Douyin login still requires the user's manual action and has not been confirmed.

The configured entry is the official Douyin homepage, not a custom CAPTCHA or
a dedicated login popup. A separate normal browser tab does not share this
isolated backend profile. No CAPTCHA bypass, cookie export or automatic account
login was added.

## Login Entry and Complete Lifecycle Regression (2026-12-04)

The Douyin loop now opens a visible exact-match login button/link on the
configured official homepage when unauthenticated, rather than merely showing
the homepage. It waits while verification text is present, leaves visible login
forms alone, and never confirms an account or operates a verification challenge.
Attempts are bounded and retried after transient navigation errors. Redirects
get a ten-second grace period before an unsupported-host failure; input remains
blocked on unsupported hosts throughout.

Pointer acknowledgment timeouts no longer close the entire browser and discard
verification progress. Timed-out input is cancelled, and pointer commands carry
private execution deadlines so delayed presses cannot execute after timeout.
The existing session expiry and ownership/lease checks remain unchanged.

The full route-inclusive browser regression now follows a local multi-redirect
homepage into a login page, asserts the account is still waiting without an
authentication cookie, performs fixture account confirmation through the remote
UI, and checks the same session reaches ready and can be leased by the collector.
The login lifecycle passed three consecutive clean runs. A real local Chrome
test additionally covers hidden/visible login entries, existing login forms,
verification text and host restriction. This validates local lifecycle behavior,
not the current third-party DOM or an actual Douyin account login.
