# Creation Navigation Resume Fix

## Observed Evidence

- Read-only inspection confirmed creation 1ef109bc-3329-4bff-9d27-309383816b21 retains its own saved product brief, uploaded reference image, successful transcript task and successful storyboard task.
- Its current state is storyboard-confirmation, with a valid confirmation token and no video generation task submitted.
- Newer same-product records have empty initial briefs and no stage tasks. They are distinct creations, not evidence that the original was overwritten.

## Cause And Change

The sidebar and explicit video-selection continuation shared the bare /content-fission route. Returning through navigation could create a new batch from residual selected IDs. Server-mode bare navigation now opens creation history unless the navigation carries an explicit newCreation intent. Both ready-source confirmation and download completion supply that intent. Permanent batch links continue loading the original batch without depending on current selection. Demo and recreation-preparation behavior remain unchanged.

No business rows, historical tasks or database schema were modified. The source patch is not deployed by this task.

## Verification

- Workspace, route, download and creation-history tests: 69 passed in the first focused run.
- Final route, download, recreation and intent tests: 31 passed (overlapping coverage, not an additional independent total).
- Real FissionRoute browser harness: desktop 1440 and mobile 390 passed. Returning via bare navigation does not increase create count; explicit history navigation restores the saved draft; fresh selection creates a distinct batch; another account cannot read the first account draft.
- Browser evidence: artifacts/creation-isolation/report.json; zero paid calls and zero page errors.
- Web TypeScript noEmit check passed.

Authenticated browser behavior uses mocked API records, not production account impersonation. Production task state was read directly in read-only transactions.
