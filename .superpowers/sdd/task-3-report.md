# Task 3 Report: Workflow Foundation

## Scope

Implemented the Phase A, frontend-only workflow foundation without modifying `demo/index.html` or the active legacy `apps/web/src/App.tsx` UI.

## RED Evidence

Before production implementation, added `apps/web/src/test/workflow-foundation.test.ts` for versioned persistence, unknown-field removal, malformed-storage cleanup, incompatible versions, role policy decisions, and Mock API empty/error/content-generation behavior.

Command:

```text
npm run test:web -- --run src/test/workflow-foundation.test.ts
```

Result: failed during Vitest import analysis because `../services/storage`, `../features/auth/permissions`, and `../services/mock-api` did not yet exist. This was the expected missing-foundation RED state.

## GREEN Evidence

After the minimal modules were implemented, the same focused command passed: 1 test file, 14 tests.

Requested verification:

```text
npm run test:web -- --run src/test
# 1 file, 14 tests passed

npm run typecheck
# all workspaces passed

npm run build:web
# Vite production build passed

npm run test:web -- --run
# 2 files, 18 tests passed
```

`git diff --check` also completed without whitespace errors.

## Files Changed

- `apps/web/src/features/workspace/types.ts`
- `apps/web/src/features/auth/roles.ts`
- `apps/web/src/features/auth/permissions.ts`
- `apps/web/src/features/auth/useRole.tsx`
- `apps/web/src/services/storage.ts`
- `apps/web/src/services/api-client.ts`
- `apps/web/src/services/mock-api.ts`
- `apps/web/src/stores/workflow-store.tsx`
- `apps/web/src/app/App.tsx`
- `apps/web/src/test/test-utils.tsx`
- `apps/web/src/test/workflow-foundation.test.ts`
- `.superpowers/sdd/task-3-report.md`

## Implementation Notes

- Storage uses `longdao.workflow.v1`, accepts only version `1`, sanitizes every persisted field, strips unknown data including temporary preview URLs, and removes malformed or incompatible local storage state.
- Reducer-backed workflow state exposes every requested typed action and persists through the storage boundary after state changes.
- Permissions are explicit `resource.action` strings. `assertCan` returns a discriminated UI result and does not imply server authorization.
- All Phase A fixtures are private to `services/mock-api.ts`. `api-client.ts` exports the swappable Mock API boundary. Each operation accepts latency, failure, and empty-state options without any backend runtime dependency.
- `app/App.tsx` only supplies provider composition for later router extraction. The existing root entry continues to render the legacy monolith unchanged.

## Self-Review

- Confirmed no `Blob` preview URL, task-progress field, raw media, or server-metric field survives persistence sanitization.
- Confirmed storage exceptions are contained so unavailable local storage cannot break rendering.
- Confirmed stored `running` task statuses normalize to `idle` on reload to avoid persisting transient work.
- Confirmed Mock fixtures are not exported from page-facing feature modules.
- Confirmed legacy application tests still pass, preserving current observable UI behavior.

## Follow-up Concern

The legacy monolithic `apps/web/src/App.tsx` still owns its original local state and fixture arrays. This is intentional for this task's behavior-preservation boundary; subsequent page extraction tasks need to adopt `useWorkflowStore()` and `apiClient` before those arrays can be removed.
