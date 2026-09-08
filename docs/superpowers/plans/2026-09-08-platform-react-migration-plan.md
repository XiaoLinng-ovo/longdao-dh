# React 无损迁移与 Mock API Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将 `demo/index.html` 的全部可观察功能迁移到模块化 React Web，同时保留 Demo 作为不可变回归基准，并让页面通过可替换的 Mock API 工作。

**Architecture:** Phase A 采用 React + TypeScript + Vite 的模块化单体前端。AppShell、路由、工作流状态和持久化位于应用层；每个业务域拥有独立 feature；页面只负责编排，服务层提供 Mock API。后端 NestJS/MySQL/Redis/Worker 仅在本计划中定义契约，不在 Phase A 实现。

**Tech Stack:** React 19, TypeScript, Vite, React Router, ECharts, Vitest, Testing Library, Playwright, CSS design tokens, localStorage versioned workflow state.

## Global Constraints

- `demo/index.html` 和其配套行为不得修改、删除或覆盖。
- Phase A 只实现 Mock API；不引入 NestJS、MySQL、Redis、BullMQ、MinIO 或真实平台 SDK。
- Node.js 使用项目约束 `>=22.12.0`。
- 页面必须延续 Demo 的深色侧栏、白色顶栏、`#FE2C55` 主色、`#25F4EE` 辅色和浅灰背景。
- 所有业务数据通过 `services` 接口获取，页面组件不得直接导入 Mock 数组。
- 所有跨页面工作流状态使用 `longdao.workflow.v1` 版本化存储，并执行白名单校验和坏数据清理。
- 迁移提交必须更新 Demo 功能矩阵或对应测试证据。
- React 迁移完成前，Demo 始终是产品功能回归基准。

## File Map

### Existing files to modify

- `apps/web/package.json`: 增加路由、图表和测试依赖。
- `apps/web/src/main.tsx`: 挂载测试友好的应用入口。
- `apps/web/src/App.tsx`: 只保留 App 组合入口。
- `apps/web/src/styles.css`: 替换欢迎页样式为设计令牌和全局基础样式。
- `packages/contracts/index.ts`: 增加前端 Mock 与未来 API 共用的领域类型。
- `package.json`: 增加 `test:web`、`test:e2e` 和对应 workspace 脚本。

### New application files

```text
apps/web/src/
├─ app/App.tsx
├─ app/router.tsx
├─ layouts/AppShell/AppShell.tsx
├─ layouts/AppShell/navigation.ts
├─ components/{Card,StatCard,DataTable,ChartPanel,Modal,Toast,StatusTag}.tsx
├─ features/auth/{roles.ts,permissions.ts,useRole.ts}
├─ features/workspace/types.ts
├─ features/products/{types.ts,product-service.ts,product-state.ts}
├─ features/videos/{types.ts,video-service.ts,video-state.ts}
├─ features/content/{types.ts,content-service.ts,content-state.ts}
├─ features/campaigns/{types.ts,campaign-service.ts,campaign-state.ts}
├─ features/analytics/{types.ts,analytics-service.ts}
├─ services/{api-client.ts,mock-api.ts,storage.ts,export-service.ts}
├─ stores/workflow-store.tsx
├─ types/chart-models.ts
├─ pages/{dashboard,operations,finance,product-selection,video-materials,content-fission,adflow,analytics,settings}/
├─ styles/{tokens.css,shell.css,components.css,pages.css}
└─ test/{setup.ts,test-utils.ts}
```

## Task 1: Lock the migration inventory and frontend toolchain

**Files:**
- Create: `docs/references/demo-feature-matrix.md`
- Create: `docs/references/github-capability-matrix.md`
- Modify: `apps/web/package.json`
- Modify: `package.json`
- Modify: `packages/contracts/index.ts`

**Interfaces:**
- `DemoFeatureMatrixRow`: `{ demoReference: string; reactOwner: string; observableBehavior: string; testId: string; status: 'pending' | 'implemented' | 'verified' }`.
- `WorkflowStep`: `'product' | 'video' | 'fission' | 'adflow' | 'analysis'`.
- `Role`: `'brand_operator' | 'creator' | 'agency_operator' | 'platform_admin'`.

- [ ] **Step 1: Extract and record the complete Demo inventory**

Create `docs/references/demo-feature-matrix.md` from the reviewed function and event inventory. Include every row from the design matrix plus the finance, operations, category tree, persisted state, preview fallback, export feedback, role switching, and simulated API failure behaviors. Each row must include a stable test id such as `product.category.clear` or `campaign.pause`.

- [ ] **Step 2: Add the GitHub reference register without unverified dependencies**

Create `docs/references/github-capability-matrix.md` with columns `Repository`, `URL`, `License`, `Verified at`, `Capability`, `Mapped module`, `Adaptation`, `Decision`. Add a note that no external repository code is copied or installed until its license and source are reviewed.

- [ ] **Step 3: Add Phase A dependencies and scripts**

Add `react-router-dom` and `echarts` to `apps/web.dependencies`; add `vitest`, `jsdom`, `@testing-library/react`, `@testing-library/jest-dom`, and `@playwright/test` to `apps/web.devDependencies`. Add these scripts:

```json
{
  "test:web": "npm run test --workspace @longdao/web",
  "test:e2e": "npm run test:e2e --workspace @longdao/web"
}
```

The web workspace scripts must expose `test`, `test:watch`, `test:e2e`, and keep existing `typecheck` and `build` commands.

- [ ] **Step 4: Define shared contract primitives**

Replace the placeholder `packages/contracts/index.ts` with exported primitive types and no runtime dependencies:

```ts
export type Role = 'brand_operator' | 'creator' | 'agency_operator' | 'platform_admin';
export type WorkflowStep = 'product' | 'video' | 'fission' | 'adflow' | 'analysis';
export type AsyncTaskStatus = 'idle' | 'running' | 'succeeded' | 'failed';

export interface WorkspaceContext { id: string; name: string; role: Role; }
export interface ProductRef { id: string; name: string; category: string; }
export interface VideoRef { id: string; title: string; productId: string; creatorName: string; }
export interface CampaignRef { id: string; productId: string; videoId: string; status: string; }
```

- [ ] **Step 5: Run baseline checks**

Run `npm run typecheck`, `npm run build:web`, and `npm run test:web -- --run`. Expected result: the existing welcome page still builds while the new contract and test dependencies compile.

## Task 2: Build the application shell, routing, and design system

**Files:**
- Create: `apps/web/src/app/router.tsx`, `apps/web/src/app/App.tsx`
- Create: `apps/web/src/layouts/AppShell/AppShell.tsx`, `apps/web/src/layouts/AppShell/navigation.ts`
- Create: `apps/web/src/styles/tokens.css`, `apps/web/src/styles/shell.css`, `apps/web/src/styles/components.css`, `apps/web/src/styles/pages.css`
- Modify: `apps/web/src/main.tsx`, `apps/web/src/App.tsx`, `apps/web/src/styles.css`

**Interfaces:**
- `NavigationItem`: `{ path: string; label: string; group: 'workflow' | 'overview'; step?: WorkflowStep; roles: Role[] }`.
- `AppShellProps`: `{ children: React.ReactNode }`.
- `createRouter()`: returns routes for `/dashboard`, `/product-selection`, `/video-materials`, `/content-fission`, `/adflow`, `/analytics`, `/operations`, `/finance`, `/settings`, and a recoverable `*` route.

- [ ] **Step 1: Write shell and route tests**

Add tests asserting all required paths render a page heading, navigation contains five workflow items, finance is hidden for `brand_operator` when the permission policy denies it, and the unknown route renders a back-to-dashboard action.

- [ ] **Step 2: Implement the route tree**

Create route elements with lazy-ready page boundaries. Until later tasks replace them, each page may render a named loading-safe placeholder component, but the route names and navigation paths must be stable.

- [ ] **Step 3: Implement AppShell visual structure**

Build the Demo-compatible 240px dark sidebar, white topbar, breadcrumb, role selector, notification button, and workflow bar. Use semantic buttons and links; no inline `onclick` handlers. Navigation active state must derive from the router location.

- [ ] **Step 4: Port design tokens and responsive rules**

Move colors, spacing, radii, shadows, typography and desktop-first breakpoints into CSS files. Keep the shell usable between 1024px and 1440px; at narrow widths collapse the sidebar while preserving labels through accessible titles.

- [ ] **Step 5: Verify shell**

Run `npm run typecheck`, `npm run build:web`, and the shell test file. Expected result: all routes build and the shell matches the Demo color hierarchy without business data.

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

## Task 4: Add shared components and the dashboard/operations/finance pages

**Files:**
- Create: `apps/web/src/components/Card.tsx`, `StatCard.tsx`, `DataTable.tsx`, `ChartPanel.tsx`, `StatusTag.tsx`, `Modal.tsx`, `Toast.tsx`
- Create: `apps/web/src/types/chart-models.ts`
- Create: `apps/web/src/pages/dashboard/DashboardPage.tsx`
- Create: `apps/web/src/pages/operations/OperationsPage.tsx`
- Create: `apps/web/src/pages/finance/FinancePage.tsx`
- Modify: `apps/web/src/app/router.tsx`, `apps/web/src/layouts/AppShell/AppShell.tsx`

**Interfaces:**
- `TrendSeries`: `{ label: string; points: Array<{ label: string; value: number }>; color: string }`.
- `FunnelStage`: `{ label: string; value: number; color: string }`.
- `ChannelContribution`: `{ label: string; value: number; color: string }`.
- `ChartPanelProps`: `{ title: string; loading?: boolean; error?: string; children: React.ReactNode }`.

- [ ] **Step 1: Write dashboard data-model tests**

Test GMV/订单 trend mapping, funnel percentage calculation, channel sorting, and empty/error rendering states. Test that dashboard links navigate to product, video, adflow, and analytics routes.

- [ ] **Step 2: Implement shared components**

Build card, statistic card, table, status tag, modal, toast and chart panel primitives with stable dimensions, keyboard focus styles and no nested page cards.

- [ ] **Step 3: Implement ECharts adapter**

Create a small chart renderer that consumes `TrendSeries`, `FunnelStage`, and `ChannelContribution`. Keep options in the adapter; pages pass platform-neutral data. Preserve Demo chart titles, legends, tooltips, time ranges and click-to-navigate behavior.

- [ ] **Step 4: Implement DashboardPage**

Render GMV, spend, ROI, product opportunities, trend chart, funnel, channel contribution, tasks, recommended products, hot videos and campaign monitoring from Mock API data.

- [ ] **Step 5: Implement OperationsPage and FinancePage**

Port Demo workflow progress and administrator finance/经营 summaries. Apply role guards and show a clear 403-style state instead of rendering restricted data.

- [ ] **Step 6: Verify pages**

Run the component tests, typecheck and build. Capture a desktop screenshot at 1440×900 for visual comparison with the Demo reference.

## Task 5: Migrate product selection and project state

**Files:**
- Create: `apps/web/src/pages/product-selection/ProductSelectionPage.tsx`
- Create: `apps/web/src/features/products/types.ts`, `product-service.ts`, `product-state.ts`
- Modify: `apps/web/src/stores/workflow-store.tsx`, `apps/web/src/app/router.tsx`
- Update: `docs/references/demo-feature-matrix.md`

**Interfaces:**
- `ProductFilters`: `{ categoryPath: string[]; leaderboard: string; period: string; keyword: string }`.
- `Product`: `{ id: string; name: string; category: string; subcategory: string; leafCategory: string; gmv: number; growth: number; conversionRate: number; sales: number }`.
- `ProductService.list(filters): Promise<Product[]>`.

- [ ] **Step 1: Write product reducer and service tests**

Cover category path selection/clear, keyword filtering, metric formatting, select one/many, select all current leaderboard, zero-selection confirmation, and persistence after reload.

- [ ] **Step 2: Implement product state and service**

Move the Demo product-pool and category behavior into typed pure functions and the Mock API. Keep category path and selected leaf separate so clearing the leaf restores the parent path.

- [ ] **Step 3: Implement ProductSelectionPage**

Render the category tree, filters, loading/error/empty states, product cards/table, selected count, select-all action, confirm action, and reselect action. Confirmation writes selected product ids and advances to `/video-materials`.

- [ ] **Step 4: Verify product flow**

Run product tests and a Playwright scenario for category selection → product selection → confirm → video route. Mark all product rows in the feature matrix `implemented` only after the scenario passes.

## Task 6: Migrate video materials and preview behavior

**Files:**
- Create: `apps/web/src/pages/video-materials/VideoMaterialsPage.tsx`
- Create: `apps/web/src/features/videos/types.ts`, `video-service.ts`, `video-state.ts`
- Modify: `apps/web/src/components/Modal.tsx`, `apps/web/src/stores/workflow-store.tsx`
- Update: `docs/references/demo-feature-matrix.md`

**Interfaces:**
- `VideoFilters`: `{ keyword: string; platform: string; sort: 'rank' | 'views' | 'conversion'; favoriteOnly: boolean }`.
- `VideoMaterial`: `{ id: string; productId: string; title: string; creatorName: string; platform: string; views: number; conversionRate: number; durationSeconds: number; coverUrl?: string; sourceUrl?: string }`.
- `VideoService.preview(video): Promise<{ sourceUrl: string; fallback: boolean }>`.

- [ ] **Step 1: Write video and preview tests**

Cover filtering, sorting, selecting, favorite toggling, mismatched product rejection, preview open/close, missing media fallback, and no-result state.

- [ ] **Step 2: Implement video Mock API and state**

Return typed materials for each selected product. Preserve source metadata and fallback behavior without persisting temporary media URLs.

- [ ] **Step 3: Implement VideoMaterialsPage**

Render filters, result cards, creator metadata, play controls, selection states, preview modal and confirm/change-video actions. Confirmation advances to `/content-fission`.

- [ ] **Step 4: Verify video flow**

Run tests and a browser scenario for preview open/close and select → confirm. Update the matrix with evidence.

## Task 7: Migrate content analysis, storyboard, fission, and export

**Files:**
- Create: `apps/web/src/pages/content-fission/ContentFissionPage.tsx`
- Create: `apps/web/src/features/content/types.ts`, `content-service.ts`, `content-state.ts`
- Create: `apps/web/src/services/export-service.ts`
- Modify: `apps/web/src/stores/workflow-store.tsx`, `apps/web/src/components/Modal.tsx`
- Update: `docs/references/demo-feature-matrix.md`

**Interfaces:**
- `FissionState`: `{ activeProductId: string; activeVideoId: string; frameIndex: number; storyboardStatus: AsyncTaskStatus; generatedVideoStatus: AsyncTaskStatus; generatedVideoVersion: number; count: number; advancedOpen: boolean; analysisByFrame: Record<string, AnalysisFields>; results: FissionAsset[]; approved: boolean }`.
- `AnalysisFields`: `{ hook: string; audience: string; direction: string; reason: string }`.
- `FissionInput`: `{ productId: string; videoId: string; count: number; analysis: AnalysisFields }`.
- `FissionAsset`: `{ id: string; productId: string; videoId: string; version: number; title: string; previewUrl?: string }`.
- `ContentService`: `analyzeFrame`, `saveAnalysis`, `generateStoryboard`, `generateVideo`, `generateFission`, `approveResults`.
- `ExportService.exportFissionAssets(assets): Promise<{ filename: string; count: number }>`.

- [ ] **Step 1: Write content state and task tests**

Cover frame selection, edit/save/cancel, script generation prerequisites, generated video version increment, count min/max, advanced toggle, failed task state, fission prerequisite, approval prerequisite, export and push-to-adflow actions.

- [ ] **Step 2: Implement typed content state and delayed Mock tasks**

Every task returns `running` then `succeeded` or `failed`; no task uses a blocking sleep in the render path. Store only stable task result metadata in workflow persistence.

- [ ] **Step 3: Implement ContentFissionPage**

Port frame list, analysis editor, storyboard panel, upload simulation, generated video status, count controls, advanced options, generated result cards, preview, approve, export and push controls.

- [ ] **Step 4: Verify content flow**

Run unit tests and browser tests for analysis edit/cancel, storyboard, generated version, count boundary, approval and push to adflow. Mark the content rows complete only after all controls are interactive.

## Task 8: Migrate campaign planning and adflow state transitions

**Files:**
- Create: `apps/web/src/pages/adflow/AdflowPage.tsx`
- Create: `apps/web/src/features/campaigns/types.ts`, `campaign-service.ts`, `campaign-state.ts`
- Modify: `apps/web/src/stores/workflow-store.tsx`
- Update: `docs/references/demo-feature-matrix.md`

**Interfaces:**
- `CampaignDraft`: `{ accountId: string; productId: string; videoId: string; dailyBudget: number; start: string; end: string; targetRoi: number }`.
- `Campaign`: `CampaignDraft & { id: string; status: 'draft' | 'ready' | 'running' | 'paused' | 'roi_alert' | 'ended'; spend: number; views: number; conversion: number; roi: number }`.
- `CampaignService`: `saveDraft`, `launch`, `pause`, `resume`, `updateBudget`, `getAudienceProfile`.

- [ ] **Step 1: Write campaign validation and transition tests**

Cover product/video consistency, minimum budget 100, date order, ROI target validation, draft save/edit, launch, pause, resume, invalid transition, budget allocation and ROI alert rendering.

- [ ] **Step 2: Implement campaign state and Mock API**

Use typed transition functions that reject invalid transitions and return an action error. Keep campaign summaries serializable for local persistence.

- [ ] **Step 3: Implement AdflowPage**

Render editor, account/product/video selectors, budget allocation, audience profile, rule switches, campaign summary, plan table and launch/pause/resume actions. Preserve the Demo’s toast feedback and push context.

- [ ] **Step 4: Verify adflow flow**

Run tests and browser scenarios for save draft, mismatch validation, launch, pause and resume. Update the matrix.

## Task 9: Migrate analytics, settings, roles, and export feedback

**Files:**
- Create: `apps/web/src/pages/analytics/AnalyticsPage.tsx`
- Create: `apps/web/src/pages/settings/SettingsPage.tsx`
- Create: `apps/web/src/features/analytics/types.ts`, `analytics-service.ts`
- Modify: `apps/web/src/layouts/AppShell/AppShell.tsx`, `apps/web/src/features/auth/permissions.ts`
- Update: `docs/references/demo-feature-matrix.md`

**Interfaces:**
- `AnalyticsQuery`: `{ productId: string; period: string }`.
- `MetricsSummary`: `{ gmv: number; orders: number; spend: number; roi: number; refundRate: number }`.
- `Suggestion`: `{ id: string; title: string; description: string; severity: 'info' | 'warning' | 'critical'; applied: boolean }`.
- `AnalyticsReport`: `{ summary: MetricsSummary; contentFunnel: FunnelStage[]; trafficFunnel: FunnelStage[]; roiTrend: TrendSeries[]; channelContribution: ChannelContribution[]; suggestions: Suggestion[] }`.
- `AnalyticsService.getReport(query): Promise<AnalyticsReport>` and `applySuggestion(id): Promise<void>`.

- [ ] **Step 1: Write analytics and role tests**

Cover product switching, period changes, chart model updates, suggestion application, report export, role-specific navigation and denied finance/action states.

- [ ] **Step 2: Implement AnalyticsPage**

Render metric summary, product selector, trend/funnel/channel charts, detail table, suggestions, apply actions and export feedback. Use the same platform-neutral chart models as the dashboard.

- [ ] **Step 3: Implement SettingsPage and role switching**

Render workspace, members, roles and platform-account settings as functional Mock API forms. Role switching updates policy and navigation while preserving workflow data.

- [ ] **Step 4: Verify analytics and settings**

Run tests and browser scenarios for product/period changes, suggestion apply, export feedback, role switching and restricted pages.

## Task 10: End-to-end regression, visual review, and completion gate

**Files:**
- Create: `apps/web/playwright.config.ts`
- Create: `apps/web/e2e/workflow.spec.ts`, `permissions.spec.ts`, `recovery.spec.ts`
- Create: `apps/web/src/test/feature-matrix.test.ts`
- Modify: `docs/references/demo-feature-matrix.md`
- Modify: `README.md`

**Interfaces:**
- E2E tests use stable `data-testid` attributes matching the matrix ids.
- `feature-matrix.test.ts` fails when a matrix row is missing a test id, owner, or `verified` status.

- [ ] **Step 1: Add stable test ids and matrix enforcement**

Add `data-testid` values to all migrated controls and assert every matrix row has a corresponding selector or explicit manual-regression marker for media/browser-only behavior.

- [ ] **Step 2: Implement the full happy-path E2E test**

The Playwright scenario must select a category, select a product, confirm, select a video, confirm, generate storyboard/video/fission results, approve, push to adflow, save and launch a campaign, pause/resume it, then open analytics and apply a suggestion.

- [ ] **Step 3: Implement recovery and permission E2E tests**

Reload at each workflow step and verify persisted state; inject malformed `longdao.workflow.v1` and verify cleanup; test all four roles against the permission matrix.

- [ ] **Step 4: Run complete Phase A verification**

Run:

```powershell
npm run typecheck
npm run build:web
npm run test:web -- --run
npm run test:e2e --workspace @longdao/web
git diff --check
```

Expected result: all commands pass, `demo/index.html` has no diff, all matrix rows are `verified`, and the production build succeeds.

- [ ] **Step 5: Update migration documentation and commit**

Update `README.md` with the React Web start command, Mock API limitation, Demo regression command, and Phase A scope. Commit the complete Phase A migration only after the verification commands pass.

## Self-Review Checklist

- [ ] Every requirement in the design specification maps to a task above.
- [ ] No task depends on an undefined type, route, service, or test id.
- [ ] No Phase B-D infrastructure is accidentally required by Phase A.
- [ ] Every Demo capability has a matrix row and a verification path.
- [ ] The full workflow is testable without real external platform credentials.
- [ ] `demo/index.html` remains unchanged throughout implementation.
