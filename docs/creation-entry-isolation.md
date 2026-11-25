# Creation Entry and History Isolation

## Entry Contract

- `POST /api/v1/fission-batches` creates a new record for a new request key. It never searches by material selection to restore an old record.
- The unique `(workspace_id, created_by, request_key)` constraint and transaction lock deduplicate retries of the same entry, including concurrent requests. A reused key with different inputs returns `IDEMPOTENCY_CONFLICT`.
- `GET /api/v1/fission-batches/:id` opens the explicit history record. Opening, refreshing or navigating away does not submit or cancel generation.
- Legacy request fields remain accepted for transport compatibility but are ignored. Unowned browser drafts are never imported into a batch.
- Source aliases are resolved within the current workspace before validation. A selection fingerprint is metadata, not a creation identity.

## Browser State

Authenticated drafts use a versioned key scoped to user and workspace. Unscoped v1 drafts are removed without migration. Identity transitions remount the workflow provider, clear query caches and discard old in-memory callbacks.

An entry request key is stored in session storage using user, workspace, router history entry, selected sources and recreation session. Returning from a fresh selection uses a new history entry; retrying the same entry retains its request key. Once created, the URL is replaced by the explicit batch URL.

Session storage is best-effort. If browser storage is disabled, the in-memory key still deduplicates retries during that mount, but a reload before receiving a creation response can create an additional empty record. It does not submit paid generation.

## Session Binding

Fission clients capture the expected user and workspace at mount. Requests include `X-Expected-User-ID` and `X-Expected-Workspace-ID`. The server compares these with the authenticated session before business writes; these headers never grant permission.

Cookie-authenticated fission writes without both headers return `SESSION_CONTEXT_REQUIRED`. A mismatch returns `SESSION_CONTEXT_CHANGED`. This intentionally requires stale pre-upgrade browser pages to refresh.

Request identity revisions reject late responses, even if a user switches away and back. Old fission clients reject before submitting. Login/logout broadcasts an opaque cross-tab event; other tabs revalidate the session. Window focus also revalidates identity for cookies changed outside this application.

## Ownership and Sharing

Batch, task and private intermediate-output ownership remain enforced server-side. Enterprise-shared input materials and explicitly archived final videos follow the existing resource sharing policy; sharing an input never grants access to its creator's batches, drafts or execution checkpoints.

## Task-Owned Product Briefs (2026-11-24)

The catalog's historical `products.metadata.fissionProductBrief` was enterprise-wide. Account-scoped browser state and independent batch IDs alone did not isolate that form.

- New product batches initialize `fission_batch_items.draft.productBrief` from catalog name/main-image metadata only. Old appearance, facts, restrictions, selected uploads and approval revisions are excluded.
- The editor uses `GET/PUT /api/v1/fission-batches/:id/items/:itemId/product-brief`. The server verifies workspace, creator and item membership. Administrators do not bypass personal ownership.
- Saves require an explicit `expectedRevision`, serialize under the batch lock, reject active generation, validate image access, increment the item revision and clear storyboard confirmation. Shared products are never updated.
- Planning, confirmation, worker input and durable video snapshots all read the same task-owned brief. Explicit history copies retain their own brief; ordinary new entries do not copy it.
- Existing tasks without a task brief may recover a brief only from their own generation versions, verified against the batch creator. If no attributable evidence exists, the form starts with catalog defaults and requires confirmation again. Unknown shared edits cannot safely be assigned to an account.
- Legacy product GET returns catalog defaults without private edits. Legacy product PUT and image-selection PUT return `BATCH_CONTROL_REQUIRED`; stale pages must refresh. Main-image viewing and optimization remain available.
- Private brief requests carry the expected session identity and discard late responses after an account/company switch.

Verification uses disposable databases, serial test execution and offline/browser mocks. Do not run migration-heavy integration files in parallel on the same workstation as production PostgreSQL.

### Release Boundary

No schema migration or historical ownership rewrite is required. The existing request-key unique constraint already supports multiple records with identical selections. Do not clear, retry or reassign historical tasks during rollout.

Run integration tests against disposable databases, not production. Test creation and history navigation without paid providers, then build and deploy separately after approval.

## Verification Results (2026-11-24)

- Web: 153 tests passed across nine focused files, including editor routing/revision, delayed identity response rejection, new entry identity and history resume.
- Server/offline rendering: 31 tests passed across creation history, privacy, task-owned brief, multi-source batches, native storyboard and native mock rendering. The expanded product brief test was run again successfully with durable product-input snapshot assertions.
- Browser fixture: desktop 1440px and mobile 390px passed; each created three independent entries, restored an explicit history record, rejected another account's history and made zero paid calls. Evidence: `artifacts/creation-isolation/report.json`.
- Server and web type checks passed. Web production build passed, with the existing MessageCenter static/dynamic import warning.
- The older `fission-creative.integration.test.mts` assumes retired per-task billing (20 credits rather than current zero platform charge) and the retired shared product editor. It is not included in the pass totals and still needs migration to the current subscription/creation contract; its original unrelated assertions were preserved.
- An initial parallel test attempt exhausted workstation memory and briefly interrupted local PostgreSQL/API availability. All selected suites were rerun serially; final production supervisor status was ready/healthy on the unchanged `native-timing-20261124-v1` release.
- No production database migration, model submission or deployment was performed by this change.
