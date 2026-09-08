## Task 3: Implement workflow state, persistence, roles, and Mock API foundation

**Files:**
- Create: `apps/web/src/stores/workflow-store.tsx`
- Create: `apps/web/src/services/storage.ts`, `apps/web/src/services/api-client.ts`, `apps/web/src/services/mock-api.ts`
- Create: `apps/web/src/features/auth/roles.ts`, `apps/web/src/features/auth/permissions.ts`, `apps/web/src/features/auth/useRole.ts`
- Create: `apps/web/src/features/workspace/types.ts`, `apps/web/src/test/setup.ts`, `apps/web/src/test/test-utils.ts`
- Modify: `apps/web/src/app/App.tsx`, `apps/web/vite.config.ts`

**Interfaces:**
- `WORKFLOW_STORAGE_KEY = 'longdao.workflow.v1'`.
- `WorkflowState`: `{ version: 1; currentStep: WorkflowStep; selectedProductIds: string[]; selectedVideoIds: string[]; fission: FissionState; campaigns: CampaignState; analyticsProductId: string; filters: Record<string, string>; }`.
- `CampaignState`: `{ campaigns: CampaignSummary[]; activeId: string | null; }`.
- `CampaignSummary`: `{ id: string; productId: string; videoId: string; status: string; budget: number; }`.
- `loadWorkflowState(): WorkflowState | null` and `saveWorkflowState(state: WorkflowState): void`.
- `sanitizeWorkflowState(input: unknown): WorkflowState | null`.
- `MockApi`: `products.list(filters: ProductFilters): Promise<Product[]>`, `videos.list(filters: VideoFilters): Promise<VideoMaterial[]>`, `content.generate(input: FissionInput): Promise<FissionAsset[]>`, `campaigns.save(input: CampaignDraft): Promise<Campaign>`, `campaigns.launch(id: string): Promise<Campaign>`, `analytics.get(input: AnalyticsQuery): Promise<AnalyticsReport>`.

- [ ] **Step 1: Write persistence and permission tests**

Test valid state round-trips, unknown fields are discarded, malformed JSON returns `null` and removes the storage key, version `0` is rejected, and the role matrix allows/denies the exact actions from the design specification.

- [ ] **Step 2: Implement versioned storage**

Use a narrow parser with explicit defaults. Never persist Blob URLs, task progress, raw media, or server metrics. Wrap storage access in `try/catch` so disabled storage does not break the app.

- [ ] **Step 3: Implement the reducer-backed workflow store**

Expose `useWorkflowStore()` with typed actions: `setStep`, `setFilters`, `toggleProduct`, `toggleVideo`, `setFission`, `upsertCampaign`, `setAnalyticsProduct`, `resetWorkflow`. Persist only serializable state after each action.

- [ ] **Step 4: Implement role policy and guarded actions**

Represent permissions as `resource.action` strings. Provide `can(role, permission)` and `assertCan(role, permission)`; the latter returns a typed denial result for UI feedback and does not replace future server authorization.

- [ ] **Step 5: Implement Mock API adapters**

Move all product, video, campaign and analytics fixtures behind async service functions. Each service accepts an optional `{ latencyMs?: number; fail?: boolean; empty?: boolean }` test option so loading, error and empty states can be tested without editing page code.

- [ ] **Step 6: Verify foundation**

Run `npm run test:web -- --run src/test`, `npm run typecheck`, and `npm run build:web`.
