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
