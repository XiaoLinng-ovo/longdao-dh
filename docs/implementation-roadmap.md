# 智能带货平台实现规划

版本：v1
日期：2026-09-09
目标：先完成可用的业务功能闭环，再补可靠性和运营效率，最后优化细节。

## 一、执行原则

1. **按业务闭环交付，不按技术组件交付。** 每个阶段都要能从登录进入一个真实可操作的流程，不能只完成空模块或数据库表。
2. **先功能，后优化。** 当前优先级是功能正确、状态可恢复、权限不越界；视觉精修、性能优化和复杂自动化放到闭环稳定之后。
3. **服务端是最终状态源。** React 继续保留现有 UI 和交互，服务端逐步替换 Mock API；页面不能直接拼接业务规则或直接写浏览器存储。
4. **先模块化单体。** 所有正式业务先放在一个 NestJS/Fastify 服务中，模块之间通过 service、command 和 repository 协作，暂不拆微服务。
5. **借鉴成熟项目的边界和基础设施。** 复用经过验证的库和工程模式，业务模型、权限规则、指标口径和平台 Adapter 由本项目定义。
6. **每次操作留痕。** 前端维护日志用于开发定位，正式服务端审计日志记录登录、授权、审核、预算、投流和跨租户访问。

## 二、目标架构

```text
React/Vite
  -> API Client Adapter (Mock | Server)
  -> NestJS + Fastify 模块化单体
       -> auth / organizations / rbac
       -> catalog / video-materials / content-generation
       -> campaigns / analytics / finance / assets / audit
       -> PostgreSQL + Redis + BullMQ + MinIO/S3
```

仓库迁移安排：

- `apps/web`：保留现有 React 页面、路由和视觉结构，只替换 service 实现。
- `apps/api`：继续维护现有 Hono/D1 认证兼容层，作为迁移期间的过渡入口，不新增正式业务能力。
- `apps/server`：新增正式 NestJS/Fastify 服务，完成认证兼容和业务 API 后成为唯一正式写入口。
- `packages/contracts`：前后端共享 DTO、错误结构、分页、状态和命令类型。
- `apps/worker`：第一阶段可与 server 同进程，进入可靠性阶段后独立运行 BullMQ Worker。

## 三、阶段总览

| 阶段 | 重点 | 结果 | 是否可内部试用 |
| --- | --- | --- | --- |
| P0 | React 功能闭环和契约冻结 | Mock 环境跑通完整链路 | 否，演示/验收 |
| P1 | 正式后端、数据库、租户和权限 | 单体服务承载真实业务数据 | 是，受控内测 |
| P2 | 异步任务、资产和平台接入 | AI/素材/投流具备生产可靠性 | 是，试运营 |
| P3 | 监控、安全、性能和运营效率 | 可持续运营和扩展 | 是，正式生产 |

阶段不能跳过验收直接进入下一阶段。页面美化不作为 P0/P1 的阻塞条件，但数据错误、状态丢失和权限越权必须阻塞发布。

## 四、P0：先完成可验收的功能闭环

### P0-A：冻结前后端契约

先在 `packages/contracts` 建立以下类型：

- `ApiResponse<T>`、`ApiError`、`PageInfo`、`PaginatedResult<T>`。
- `WorkspaceContext`、`Membership`、`RoleBinding`、`BrandAccessGrant`。
- `Product`、`ProductMetric`、`SelectionSnapshot`。
- `VideoMaterial`、`GenerationTask`、`GenerationVersion`、`Campaign`、`AnalyticsReport`。
- `TaskStatus`：`queued | running | succeeded | failed | cancelled`。
- `CampaignStatus`：`draft | pending_review | approved | active | paused | completed | failed | rejected`。
- 命令类型：`submitForReview`、`approve`、`reject`、`launch`、`pause`、`resume`、`complete`。

验收：Mock API 和页面都只依赖这些类型；错误、分页和状态值不再由页面自行定义。

### P0-B：完成现有 React 主链路

按用户操作顺序完成：

1. 登录/角色进入平台。
2. 数据选品：行业类目、多级筛选、榜单、商品选择和清空。
3. 短视频素材：按平台、达人、时长和关键词筛选，预览、收藏和选择。
4. 内容裂变：单帧分析、分镜生成、视频生成、批量生成、人工审核。
5. 智能投流：计划草稿、预算校验、保存、提交、启动、暂停和恢复。
6. 营销分析/财务：汇总指标、漏斗、ROI、渠道贡献、建议和基础导出。

当前 UI 不重写。只允许补充缺失交互、加载态、空态、错误态和状态提示；所有页面操作继续写入 `operation-log`，并保持现有 `data-testid`。

### P0-C：Mock Repository 和状态恢复

- Mock API 提供 `list/get/create/update/command` 形式的方法，不让页面直接操作数组。
- 工作流、任务、计划和审核结果使用版本化存储恢复；页面不直接调用 `localStorage`。
- 预置两个 Workspace、两个品牌、两组商品和一条失败任务，先在 Mock 环境验证隔离逻辑。
- 用 Mock Provider 模拟生成任务，页面只依赖任务 ID 和状态查询，不依赖 `setTimeout` 细节。

### P0-D：测试门槛

- Vitest：筛选、空态、错误态、表单校验、状态命令和权限矩阵。
- Playwright：登录 -> 选品 -> 素材 -> 裂变 -> 审核 -> 投流 -> 分析完整链路。
- 夹具必须包含两个 Workspace，并验证品牌运营不能读取另一个 Workspace。
- `demo/index.html` 做视觉回归基准，不修改、不删除。

P0 完成标准：主链路可从头走完，刷新后提交状态可恢复，错误可以重试或返回，所有现有 Web 测试和 E2E 通过。

## 五、P1：正式后端和真实数据

### P1-A：先做身份、Workspace 和权限

在 `apps/server` 先实现：

- HttpOnly Session Cookie、登录、退出、当前用户和 Workspace 切换。
- `organizations`、`workspaces`、`memberships`、`roles`、`role_bindings`、`brands`、`brand_access_grants`。
- 后端 Guard、Service、Repository 三层租户校验。
- `brand_operator`、`creator`、`reviewer`、`agency_operator`、`platform_admin` 五类角色。
- 受控跨 Workspace 操作必须带原因、资源范围和审计记录。

先完成权限再写业务模块，避免商品和投流表建成后返工补 `workspace_id`。

### P1-B：PostgreSQL 业务基线

第一批 migration：

```text
users, organizations, workspaces, memberships, roles, role_bindings
brands, workspace_brands, brand_access_grants
categories, channels, products, product_metrics, selection_snapshots
video_materials, creators, assets, material_metrics
workflows, workflow_steps, generation_tasks, generation_versions
ad_accounts, campaigns, campaign_metrics, budgets
orders, attribution_records, audit_logs
```

数据库约束：UUID 主键、外部平台 ID 唯一约束、UTC 时间、Decimal/最小货币单位、软删除、不可变审计日志、租户组合索引和分页查询。结构化业务字段使用 PostgreSQL 类型，扩展参数使用 `jsonb`；图片和视频只存 MinIO/S3，数据库保存 `assets` 元数据。

### P1-C：先上线四个最小业务 API

按这个顺序实现：

1. `GET /api/v1/products`：类目、榜单、周期、GMV、关键词、分页。
2. `GET /api/v1/video-materials`：素材筛选和分页。
3. `POST /api/v1/workflows`、`POST/GET /api/v1/generation-tasks`：任务创建和查询。
4. `POST /api/v1/campaigns/:id/{submit,approve,reject,launch,pause,resume}`。
5. `GET /api/v1/analytics/overview` 和财务汇总。

所有写接口使用 `Idempotency-Key`，返回 `requestId`，错误统一为 `code/message/details`。前端通过环境变量切换 `MockApiAdapter` 和 `ServerApiAdapter`，页面组件不改业务流程。

### P1-D：前端接入真实 API

- 引入 TanStack Query 管列表、任务和分析数据的缓存、失效和重试。
- Zustand 只承载当前用户、Workspace、工作流草稿和界面交互状态。
- 真实状态由服务端返回；按钮根据能力和状态决定是否可用。
- React Hook Form + Zod 只用于投流计划、平台授权等字段复杂的表单。

P1 完成标准：两个真实 Workspace 的数据隔离通过测试；商品、素材、任务、投流和分析不再依赖 Mock；服务重启和浏览器刷新后业务状态不丢失。

## 六、P2：可靠异步、资产和平台接入

### P2-A：BullMQ + Outbox

- 业务事务写入业务表和 `outbox_events`。
- Outbox publisher 创建 BullMQ Job，Job 使用幂等键。
- Worker 支持重试上限、指数退避、超时、取消、进度、失败原因和人工重试。
- `generation_tasks`、素材扫描、转码、指标同步和投流同步统一使用任务状态。

先迁移内容裂变任务，再迁移素材扫描和投流同步；每次只迁移一个任务类型并保留 Mock Provider 回归实现。

### P2-B：MinIO/S3 资产服务

- 文件元数据、所属 Workspace、来源、版本、版权状态和访问权限入库。
- 服务端签发上传 URL 和短时访问 URL。
- 大文件分片上传、转码状态、失败重试、生命周期清理。
- 禁止把视频二进制写入 MySQL，禁止在前端拼接永久公开 URL。

### P2-C：官方平台 Adapter 和 AI Provider

统一接口：

```text
authorize / refreshAuthorization / syncProducts / syncMaterials
createCampaign / pauseCampaign / resumeCampaign / getCampaignStatus / syncMetrics
```

优先接入只读商品和指标同步，再开放投流写操作。AI Provider 保存 provider、model、promptVersion、输入版本、参数、成本、输出资产和审核记录。没有官方授权时使用人工导入和 Mock Adapter，不把爬虫作为正式依赖。

P2 完成标准：失败任务可以恢复和重试，资产权限可验证，平台同步失败不会污染业务状态，真实 AI 和 Mock Provider 可替换。

## 七、P3：上线和运营优化

功能稳定后再处理：

- Nginx HTTPS、Docker Compose、环境隔离、密钥管理、备份恢复演练。
- 结构化日志、requestId、错误监控、队列积压告警、健康检查和审计查询。
- 查询索引、缓存、虚拟列表、图片/视频懒加载和大列表性能。
- 保存筛选视图、批量操作、通知、报告导出、定时同步和运营自动化。
- 无障碍、响应式、视觉细节、文案和交互动效。
- 依赖漏洞扫描、许可证清单、密钥轮换和限流。

只有当真实数据量、任务规模或团队边界证明需要时，才评估拆微服务、Temporal、ComfyUI 或独立 BI 系统。

## 八、GitHub 项目借鉴清单

| 项目 | 用法 | 借鉴边界 |
| --- | --- | --- |
| [nestjs/nest](https://github.com/nestjs/nest) | 正式 API 模块、Guard、Pipe、Interceptor 和测试结构 | 借鉴框架能力，不复制业务模块 |
| [ant-design/ant-design-pro](https://github.com/ant-design/ant-design-pro) | 后台布局、菜单、权限路由和表格信息密度 | 保留龙道现有品牌 UI，不替换整套页面 |
| [refine-dev/refine](https://github.com/refinedev/refine) | resource/provider、列表筛选、详情页边界 | 只借鉴资源边界，不强制引入完整框架 |
| [TanStack/query](https://github.com/TanStack/query) | 服务端数据缓存、失效、轮询和请求状态 | 只管理服务端数据，不取代工作流状态 |
| [TanStack/table](https://github.com/TanStack/table) | 商品、素材、投流、财务高密度表格 | 当前卡片列表不必提前引入 |
| [medusajs/medusa](https://github.com/medusajs/medusa) | 商品目录、营销活动和模块化 service 边界 | 不引入商城购物车、支付和结算 |
| [saleor/saleor](https://github.com/saleor/saleor) | 组织、渠道、团队和资源授权建模 | 不采用完整 GraphQL 和电商后台 |
| [taskforcesh/bullmq](https://github.com/taskforcesh/bullmq) | Job、重试、延迟、进度和 Worker | P2 才引入，不能让 HTTP 等待生成完成 |
| [minio/minio](https://github.com/minio/minio) | 对象存储和临时访问 URL | 按采用版本重新核验许可证和安全配置 |
| [apache/superset](https://github.com/apache/superset) | 指标、维度、时间筛选和聚合模型 | 不开放任意 SQL，不嵌入主系统 |
| [dify-ai/dify](https://github.com/langgenius/dify) | Prompt 版本、模型编排、人工审核节点 | 不让 Dify 成为核心业务状态源 |

采用前必须记录仓库地址、固定版本、许可证、复制代码范围和替代方案；AGPL/GPL 项目只参考文档和交互，是否部署或分发要单独评估。

## 九、每个功能切片的交付模板

每个模块都按以下顺序完成：

1. 写领域类型、状态和命令。
2. 写 Mock Repository 和页面测试。
3. 写 React 页面交互和错误/空/加载态。
4. 写服务端 DTO、权限 Guard、Repository 和 migration。
5. 用 API adapter 接入真实服务。
6. 补 Playwright 主流程和越权测试。
7. 写操作日志/审计日志和维护记录。
8. 通过类型检查、构建、单测、E2E 后再进入下一个切片。

## 十、第一批实际任务

按执行顺序，第一轮只做这些：

1. 冻结 `packages/contracts` 的 API、错误、分页、任务和投流状态类型。
2. 把 `apps/web/src/services/api-client.ts` 改成 `MockApiAdapter` 接口，页面只依赖接口。
3. 把商品、视频、裂变、投流页面的领域状态统一为英文枚举 + 展示层中文映射。
4. 建立 `apps/server` NestJS/Fastify 最小服务，先实现 health、auth、workspace、products 只读接口。
5. 建立 PostgreSQL Workspace、Membership、Brand、Product 和 Asset migration；MySQL/D1 仅保留认证迁移参考。
6. 前端接入 server 的 products 只读接口，保留 Mock 环境开关。
7. 用两个 Workspace 跑通商品隔离、登录和工作流入口，再开始素材模块。

这七项完成后，项目就从“页面 Demo”进入“有正式后端边界的产品开发阶段”；之后按素材、内容、投流、分析的顺序继续推进。

---

# 当前执行计划（2026-09-14 更新）

> 说明：本节是对上方原实现规划的当前执行细化，不代表推翻原规划。目标是先快速完成核心项目，再逐步调整细节。

## 当前优先目标

- 把 React Demo 推进为可验收的核心项目。
- 后端先用模块化单体，快速补正式 API、PostgreSQL、RBAC、审计。
- 前端逐步切到正式 API，同时保留 Mock 模式。
- 能使用 NestJS、PostgreSQL、Redis、BullMQ、MinIO/S3、TanStack Query、Playwright 等成熟技术，就直接使用。

## 当前并行轨道

| 轨道 | 目标 |
| --- | --- |
| A | 前端工程化与页面服务化 |
| B | 正式后端 API 与数据库 |
| C | 异步任务、资产与文件 |
| D | 测试、验收与文档 |

详细任务以 `docs/development-task-board.md` 为准。

## 当前技术建议

| 模块 | 建议技术 | 借鉴项目 |
| --- | --- | --- |
| 前端数据请求 | TanStack Query | Refine Provider 思路 |
| 前端全局状态 | Zustand | 当前工作流状态替换目标 |
| 复杂表单 | React Hook Form + Zod | Refine 表单边界 |
| 表格 | TanStack Table | Ant Design Pro 后台表格 |
| 后端 API | NestJS + Fastify | NestJS 官方最佳实践 |
| 数据库 | PostgreSQL | 正式业务数据库 |
| RBAC | PostgreSQL 表 + Guard/Service | Saleor 权限建模 |
| Catalog/Campaign | 后端模块 | Medusa 模块边界 |
| 任务队列 | Redis + BullMQ | BullMQ 官方方案 |
| 对象存储 | MinIO/S3 | MinIO/S3 官方方案 |
| E2E | Playwright | Playwright 官方方案 |

## 当前第一批开发建议

1. 后端模块化结构和 API 契约
2. 租户、RBAC、审计
3. 前端请求状态和 Workspace 隔离
4. Playwright E2E 基础
5. 核心业务表和 API
6. 资产与异步任务

## 快速开发原则

- 先用现成方案，不自建基础设施。
- 不为了结构而建空模块。
- 每个任务完成必须有验证结果。
- 所有核心业务数据最终落到 PostgreSQL。

## 2026-09-14 第二轮并行进展

- 已新增并应用数据库迁移：
  - `0010_rbac_audit.sql`
  - `0011_workflows.sql`
  - `0012_campaign_finance.sql`
  - `0013_catalog_creators.sql`
  - `0014_orders_attribution.sql`
  - `0015_outbox_events.sql`
- 后端已新增正式 API 模块：
  - RBAC / 审计：
    - 角色、角色绑定、审计日志接口。
  - 审核中心：
    - 素材、活动、生成任务待审计数。
  - 工作流：
    - 工作流与步骤生命周期接口。
  - 目录扩展：
    - 类目、渠道、达人、选品快照、素材指标。
  - 投流财务：
    - 广告账户预留模型、预算、活动指标。
  - 订单归因：
    - 订单、归因记录接口。
- 前端已新增数据接入层：
  - `apps/web/src/services/data/http-client.ts`
  - 平台数据客户端与 Provider。
  - 数据驱动 Dashboard 页面，保留旧 Dashboard。
- 测试与验证：
  - 全仓 typecheck 通过。
  - Web 单体测试：13 个文件、51 个测试通过。
  - Playwright smoke E2E：1 个测试通过。
## 2026-09-14 第二轮并行开发进展

- 前端数据工程化：
  - TanStack Query: 已接入 QueryClientProvider。
  - Zustand 全局状态。
  - React Hook Form + Zod SchemaForm。
  - TanStack Table 客户端分页/排序。
- 后端异步：
  - Redis client 与 BullMQ Queue/Worker。
  - Outbox enqueue + replay API。
  - System queue status API。
- 验证：
  - 全仓 typecheck 通过。
  - Web 单测 18 files / 72 tests 通过。
  - Playwright E2E 1 test 通过。

## 2026-09-14 第三轮并行开发完成

- C1 对象存储资源生命周期。
- B2 API contract / error structure 强化。
- D2 核心链路 E2E。
- D4 开源借鉴记录。


## 2026-09-14 第四轮并行开发完成

- 后端本地开发数据：
  - 新增 `apps/server/src/migrations/seed-local.ts`。
  - 新增 `seed:local` 脚本。
  - 种子可幂等生成 workspace、admin、products、assets、campaign、generation task、outbox。
- 前端 server-mode auth：
  - 增加 `AuthSessionProvider` 的 `ServerAuth` 注入点。
  - 新增 `server-api.test.ts` 和 `auth-session.server.test.tsx`。
  - `VITE_API_MODE` 行为不改变，但测试可绕过 env。
- 后端真实生成 Worker：
  - 新增 `apps/server/src/workers/generation.ts`。
  - `register.ts` 将 generation 队列交给真实消费逻辑。
  - Worker 基于 PostgreSQL + BullMQ 更新生成任务状态。
- 验证：
  - 全仓 typecheck 通过。
  - Web 单测 20 files / 81 tests 通过。
  - Playwright E2E 2 tests 通过。
  - `seed:local` 两次幂等执行通过。


## 2026-09-14 第五轮并行开发完成

- 生成任务 API 支持可选 `async` 创建模式：
  - `POST /api/v1/generation-tasks` 在 `async: true` 且 Redis 已配置时，事务内入队 `generation` 队列。
  - Redis 不可用或入队失败时返回 `503 ASYNC_UNAVAILABLE` 并回滚任务创建。
  - 默认 `async: false`，原有同步行为保持不变。
- Server-mode 开发说明补齐：
  - `apps/web/.env.server.example`。
  - `docs/server-mode-development.md`，包含后端启动、前端 env、登录凭据、Mock/Server 区别、验证命令和常见问题。
- 验证：
  - 全仓 typecheck 通过。
  - Web 单测 20 files / 81 tests 通过。
  - Playwright E2E 2 tests 通过。

## 2026-09-14 第六轮并行开发完成

- 第三方平台 Adapter 与连接管理：
  - 新增 `apps/server/migrations/postgres/0016_platform_connections.sql`，包含 `source_platforms` 与 `platform_connections`。
  - 新增 `apps/server/src/infrastructure/platform-adapters/types.ts`、`index.ts`、`mock-adapters.ts`。
  - 新增 `apps/server/src/modules/platform-connections.ts`，提供连接列表、创建、授权、刷新、撤销、同步、状态查询 API。
- 验证：
  - 全仓 typecheck 通过。
  - Web 单测 20 files / 81 tests 通过。
  - Playwright E2E 2 tests 通过。
  - `0016_platform_connections.sql` 迁移成功应用。

## 2026-09-14 第七轮并行开发完成

- 前端第三方平台连接管理：
  - 新增 `/platform-connections` 页面和测试。
  - PlatformDataClient 与 server-api 增加平台连接列表、创建、授权、刷新、撤销、同步、状态查询。
- 后端 AI Provider 抽象：
  - 新增 `infrastructure/ai-providers`，支持注册和获取 Provider。
  - 增加 `0017_generation_provider_context.sql`，生成任务可记录 provider、model、prompt_version、provider_request_id、provider_result、成本。
  - 生成任务创建支持可选 provider/model/promptVersion，Worker 使用 Provider 执行 mock 生成任务。
- 对象存储上传鉴权：
  - `POST /api/v1/assets/upload-url` 改为使用服务端登录 Workspace，不再接受客户端 workspaceId/header。
- 验证：
  - 全仓 typecheck 通过。
  - Web 单测 21 files / 86 tests 通过。
  - Playwright E2E 2 tests 通过。
  - Server typecheck 通过。

## 2026-09-14 第八轮并行开发完成

- 服务端 Workspace 切换：
  - 新增 `POST /api/v1/workspaces/:id/select`。
  - `session.workspace_id` 在校验成员关系后更新，后续请求使用新的当前 Workspace。
- 写操作幂等键：
  - 新增 `apps/server/migrations/postgres/0018_idempotency_keys.sql`。
  - 新增 `apps/server/src/infrastructure/idempotency.ts`。
  - `/api/v1` POST/PUT/PATCH/DELETE 支持 `Idempotency-Key`，重复请求回放响应，同 Key 不同 payload 返回冲突。
- 验证：
  - 全仓 typecheck 通过。
  - Web 单测 21 files / 86 tests 通过。
  - Playwright E2E 2 tests 通过。
  - `0018_idempotency_keys.sql` 迁移成功应用。


## 2026-09-14 第九轮并行开发完成

- 后端 OpenAPI 契约发现：
  - 新增 `apps/server/src/modules/openapi.ts`。
  - 在 `apps/server/src/app.ts` 注册并放行 `GET /api/v1/openapi.json`。
  - 返回基于 Fastify `printRoutes()` 动态路由与静态 Core Schema 合并的 OpenAPI 3.1 文档。
  - Core Schema 覆盖 `/api/v1/products`、`/api/v1/campaigns`、`/api/v1/platform-connections`、`/api/v1/workspaces/{id}/select`、`/api/v1/assets/upload-url`。
  - 标注 `tags`、`securitySchemes`（`ld_session` cookie、Bearer token、`X-Workspace-Id`），以及 `Idempotency-Key` 请求头。
- 前端 server-mode 默认看板服务化：
  - `apps/web/src/app/router.tsx` 根据 `useAuthSession().mode` 在 server 模式将 `/` 与 `/dashboard` 落地到 `DataBoundDashboard`。
  - 旧 `DashboardPage` 保留为 `/dashboard/legacy`，mock 模式行为不变。
- 前端扩展资源 Data Client / Query Hooks：
  - `platform-data-client.ts` 中 workflows/categories/channels/creators/orders/budgets 不再返回空数组，而是接入 mock/server API。
  - `server-api.ts` 增加对应资源方法，`mock-api.ts` 增加基础 mock 数据。
  - `query-hooks.ts` 增加 stable query key 与 hooks；新测试覆盖资源映射。
- 文档同步：
  - 开发任务看板新增 `A9`、`A10`、`B12`、`D10`。
  - 更新第九批状态变更记录与实施路线。
- 验证：
  - 全仓 `npm run typecheck --workspaces --if-present` 通过。
  - Web 单测 22 files / 92 tests 通过。
  - Playwright E2E 2 tests 通过。


## 2026-09-14 第十轮并行开发完成

- 写安全加固（对齐设计文档 §14 Cookie/CSRF 与 §15 契约测试）：
  - pps/server/src/infrastructure/session.ts 导出 SESSION_COOKIE、CSRF_COOKIE、CSRF_HEADER，以及
eadCookie、issueCsrfToken、hasSessionCookie、
eadCsrfCookie。
  - pps/server/src/app.ts 新增写请求 preValidation hook：带 Origin 时校验等于 WEB_ORIGIN；无 Origin 带 Referer 时校验其 origin；两者皆无且携带 session cookie 时要求 ld_csrf cookie 与 x-csrf-token header 一致。
  - CORS ccess-control-allow-headers 增加 X-CSRF-Token。
  - pps/server/src/modules/auth/index.ts 登录成功签发 ld_csrf（保持 ld_session HttpOnly），并返回 x-csrf-token header；新增 GET /api/auth/csrf 独立签发 CSRF token。
- 契约测试群（	ests/，node:test + tsx）：
  - platform-adapter-contract.test.mts、i-provider-contract.test.mts、queue-state-machine.test.mts、pi-envelope-contract.test.mts、write-safety.test.mts。
  - 修复状态机测试中“同状态幂等回放”与“非法转移”的边界断言。
- 文档同步：
  - 开发任务看板新增 B13、D11、D12。
  - 更新第十批状态变更记录与实施路线。
- 验证：
  - 全仓
pm run typecheck --workspaces --if-present 通过。
  - 契约测试
px tsx --test tests/*.test.mts 共 40 tests 全部通过。
  - Web 单测 22 files / 92 tests 通过。
  - Playwright E2E 2 tests 通过。

## 2026-09-14 第十一轮并行开发完成

- 指标定义与新鲜度（对齐设计文档 §12 统计口径）：
  - 新增 `apps/server/src/modules/metric-definitions.ts`。
  - `metricDefinitions` 统一 `overall_roi`、`content_conversion_rate`、`budget_usage_rate`、`material_output_efficiency` 的时区、币种、归因窗口、去重规则与退款处理。
  - `metricFreshness()` 将数据新鲜度分类为 `realtime / delayed / estimated`。
  - 新增 `netGmv`、`moneyMinor` 帮助函数，金额统一转整数最小单位。
  - `apps/server/src/modules/analytics.ts` 的 overview 增加 timezone、freshness、attributionWindow，并新增 `GET /api/v1/analytics/metric-definitions`。
- 广告计划生命周期扩展（对齐设计文档 §6.4/§6.5）：
  - `apps/server/src/modules/campaign-state.ts` 新增 `withdraw`（pending_review -> draft）、`fail`（active -> failed），`reject` 允许从 approved 受限回退。
  - `apps/server/src/modules/campaigns.ts` 字段增加 `sync_status AS "syncStatus"`，命令列表扩展 withdraw/fail。
  - 新增 `apps/server/migrations/postgres/0019_campaign_sync_withdraw_fail.sql`：`campaigns.sync_status` 枚举 synced/syncing/failed/unknown，扩展 campaign_events action 约束。
- 生成任务超时/重试/进度（对齐设计文档 §15 异步任务）：
  - 新增 `apps/server/src/modules/generation-controls.ts`：clampProgress、normalizeTimeout、normalizeMaxRetries 与默认值。
  - `apps/server/src/modules/generation-tasks.ts` 创建任务接受并持久化 timeoutSeconds、maxRetries，新增 `PATCH /api/v1/generation-tasks/:id/progress`。
  - 新增 `apps/server/migrations/postgres/0020_generation_controls.sql`：`generation_tasks.timeout_seconds` 默认 1800、`max_retries` 默认 3。
- 测试：新增 `tests/campaign-lifecycle.test.mts`、`tests/metric-definitions.test.mts`、`tests/generation-controls.test.mts`。
- 文档同步：
  - 开发任务看板新增 B14、B15、B16、D13。
  - 更新第十一批状态变更记录与实施路线。
- 验证：
  - 全仓 `npm run typecheck --workspaces --if-present` 通过。
  - 契约测试 56 tests 全部通过。
  - Web 单测 22 files / 92 tests 通过。
  - Playwright E2E 2 tests 通过。
  - `0019`、`0020` 迁移成功应用。


## 2026-09-15 第十二轮并行开发完成

- 真实投流同步（对齐设计文档 §6.4/§6.5 与 §15 异步任务）：
  - 新增 `apps/server/migrations/postgres/0021_campaign_platform_context.sql`：`campaigns.platform_code`、`campaigns.source_platform_id`（外键到 source_platforms），并建立 workspace+platform 索引。
  - 新增 `apps/server/src/modules/campaign-sync-service.ts`：`resolveCampaignPlatform`、`toPeriodRange`、`upsertCampaignMetrics`、`setCampaignSyncStatus`、`loadCampaignSyncContext`。
  - `apps/server/src/modules/campaigns.ts` 创建计划时支持 `platformCode`/`sourcePlatformId`，新增 `POST /api/v1/campaigns/:id/sync`：Redis 不可用时返回 503，可用时把任务写入 `campaign-sync` 队列并记录审计。
- 素材异步落地（对齐设计文档 §9 素材库与 §15 异步任务）：
  - 新增 `POST /api/v1/platform-connections/:id/sync-materials`：校验连接已授权后把任务写入 `material-processing` 队列。
  - 新增 `apps/server/src/workers/campaign-sync.ts`：校验 payload、写 sync_status=syning、调用 adapter.syncMetrics()、按 campaign+period upsert campaign_metrics、写 synced/failed。
  - 新增 `apps/server/src/workers/material-processing.ts`：按 externalId 去重，创建 assets 与 video_materials。
  - `apps/server/src/workers/register.ts` 将 campaign-sync/material-processing 路由到真实 processor。
- 测试：新增 `tests/campaign-sync-service.test.mts` 覆盖 resolveCampaignPlatform、toPeriodRange 与两个 Worker 的 payload/skip 分支。
- 验证：
  - 全仓 `npm run typecheck --workspaces --if-present` 通过。
  - 契约测试 `npx tsx --test tests/*.test.mts` 共 72 tests 全部通过。
  - Web 单测 22 files / 92 tests 通过。
  - Playwright E2E 2 tests 通过。
  - `0021_campaign_platform_context.sql` 迁移成功应用。

## 2026-09-15 第十三轮并行开发完成

- 营销分析保存视图（对齐设计文档 §12 与 Metabase/Superset 参考）：
  - 新增 `apps/server/migrations/postgres/0022_chart_views.sql`：`chart_views` 表支持 line/bar/funnel/table/metric 类型、config jsonb 与 workspace+name 唯一约束。
  - 新增 `apps/server/src/modules/analytics-views.ts`：`GET/POST /api/v1/analytics/views`、`DELETE /api/v1/analytics/views/:id`。
  - 新增 `apps/server/src/modules/analytics-export.ts`：纯函数 `escapeCsv`、`buildAnalyticsCsv`，金额统一最小单位输出。
  - 新增 `GET /api/v1/analytics/export`：按 7d/30d 查询当前 Workspace 投流计划并导出 UTF-8 BOM CSV。
- 测试：
  - 新增 `tests/analytics-views.test.mts` 覆盖 CSV 转义、BOM、汇总行与逗号/引号/换行边界。
- 验证：
  - Server typecheck 通过。
  - 契约测试 75 tests 全部通过。
  - Web 单测 22 files / 92 tests 通过。
  - Playwright E2E 2 tests 通过。
  - `0022_chart_views.sql` 迁移成功应用。

## 2026-09-15 第十四轮并行开发完成

- 订单退款与订单归因子资源（对齐设计文档 §6/§10 订单归因与售后）：
  - 新增 `apps/server/src/modules/commerce-metrics.ts`，集中金额转换、退款比例、退款金额落地与广告效果汇总计算。
  - `apps/server/src/modules/catalog-extended/orders-attribution.ts` 新增 `POST /api/v1/orders/:id/refund`。
  - 新增 `GET /api/v1/campaigns/:id/orders`、`GET /api/v1/campaigns/:id/attributions`。
- 订单口径广告效果聚合：
  - `apps/server/src/modules/analytics.ts` 新增 `GET /api/v1/analytics/campaign-performance`。
  - SQL 以 orders 表聚合净 GMV、退款、实收、退款率、ROI、订单数与归因订单数，并按计划左连接补齐计划列表。
- 契约暴露：
  - `apps/server/src/modules/contracts.ts` 增加 `campaign-performance`、`campaign-orders`、`campaign-attributions` 主资源。
- 测试：
  - 新增 `tests/commerce-metrics.test.mts` 覆盖金额最小单位、净额、退款率、退款金额解析与计划效果汇总边界。
- 验证：
  - 全仓 `npm run typecheck --workspaces --if-present` 通过。
  - 契约测试 `npx tsx --test tests/*.test.mts` 共 84 tests 全部通过。
  - Web 单测 22 files / 92 tests 通过。
  - Playwright E2E 2 tests 通过。
  - `git diff --check` 通过。

## 2026-09-15 第十五轮并行开发完成

- 保存视图单查与更新（对齐设计文档 §12 保存分析视图）：
  - `apps/server/src/modules/analytics-views.ts` 新增 `GET /api/v1/analytics/views/:id`。
  - 新增 `PUT /api/v1/analytics/views/:id`，支持 name/viewType/config 局部更新并保留原值。
  - `contracts.ts` 将 `views`、`export` 纳入 analytics 主资源。
- 订单金额 API 迁移：
  - `orders-attribution.ts` 的 `orderFields` 不再返回 `::float`，金额与退款金额改为字符串，并增加 `amountMinor`、`refundAmountMinor` 整数最小单位。
  - `server-api.ts` 新增 `ServerOrder` 类型与 `mapOrder`，前端订单列表可兼容字符串/整数最小单位金额。
- 分析报表订单口径：
  - `analytics/report` 新增订单聚合查询，summary 的 `orders`、`gmv`、`refundRate` 改为基于订单金额与退款计算。
  - `gmv` 有订单成交时使用净 GMV，否则回退计划字段，保证旧页面可稳定展示。
- 验证：
  - 全仓 typecheck 通过。
  - 契约测试 84 tests 全部通过。
  - Web 单测 22 files / 92 tests 通过。
  - Playwright E2E 2 tests 通过。
  - `git diff --check` 通过。
