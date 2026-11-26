# Task Diagnostics Optimization

Implemented on 2026-11-26. This change does not authorize paid generation.

## Product Boundaries

- Retired the standalone review/cost page and its sidebar entry. Legacy links redirect administrators to `/platform-admin/tasks` and other users to `/generation-tasks`.
- Retired `/api/v1/analytics/ai-cost` with HTTP 410 for platform administrators. Other authenticated roles cannot access it.
- Removed fixed mock costs and token-based invented prices from the AI adapters. Historical task costs remain unchanged; token usage is not a supplier invoice.
- User task listings show product/video names, Chinese statuses and mapped failure summaries. Complete task IDs remain copyable. Task-type filtering now applies to both count and result queries.
- Existing appeal, speech review and confirmed retry plans remain in use. Uncertain video submissions and continuation mismatches cannot be retried directly from the task list.

## Administrator Diagnostics

- Platform-only APIs support cross-workspace inspection without requiring an active workspace. Ordinary task APIs retain creator-only privacy.
- Filters include execution/handling status, workspace, creator, assignee, task type, error code, provider stage, model and update-time range.
- Details explicitly select metadata, safe token counters, checkpoints, validated continuation fingerprints, events and existing appeal links. URLs and credential-like text are redacted.
- Handling records are separate from generation execution. Assignees must be platform administrators; notes are audited, versioned and idempotent.
- Execution revisions bind a handling conclusion to the inspected task snapshot. Later task updates return the current diagnosis to pending; history remains available. Stale submissions return HTTP 409.
- Diagnostic writes cannot enqueue work, retry paid clips, delete checkpoints or modify the business task.
- Detail history and execution events are bounded to the latest 100 records.

## Database And Preview

- Added migration `0098_generation_diagnostics.sql`; applied locally without deleting historical generation rows or costs.
- The workspace's pre-existing account-lifecycle code required migration `0097_account_lifecycle.sql` before authenticated preview. Its schema was applied; no lifecycle cleanup jobs were run by this task.
- `scripts/task-diagnostics-preview.mts` starts HTTP only. It intentionally starts no generation workers, downloads or account-lifecycle sweeps.
- Preview: `http://127.0.0.1:5173`; API: `http://127.0.0.1:4000`.

## Verification

- Focused frontend regression: 120 tests passed across navigation, role routing, user task center, administrator diagnostics, platform controls and API mapping.
- Backend regression: 36 tests passed across diagnostic permissions/data isolation, appeal compatibility and AI adapter contracts, using disposable databases and mocked provider responses.
- Playwright flow passed at 1440px, 390px and 360px: redirects, filters, details, single save, conflict retention, empty/error states, role denial and guarded user retry. No page overflow or uncaught page errors were detected.
- Frontend and server typechecks passed. On this host, `GOMAXPROCS=2` avoids the native TypeScript compiler exhausting system memory.
- Browser fixtures intercept APIs; they do not validate live supplier behavior or trigger paid calls. This is a local source preview, not a production deployment or full-repository test certification.
