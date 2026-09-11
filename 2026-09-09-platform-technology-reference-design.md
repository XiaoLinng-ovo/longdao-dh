# 龙道智能带货平台技术与开源项目借鉴设计

版本：v5
日期：2026-09-09
状态：后续拆分与后端建设的技术基线（已按复审修订）

## 1. 目标与约束

平台面向品牌/商家运营人员，兼容创作者、机构运营和平台管理员。核心链路为：

```text
数据选品 -> 素材筛选 -> AI 内容裂变 -> 智能投流 -> 营销分析/财务复盘
```

本设计遵循以下约束：

- 保留 `demo/` 作为视觉和交互回归参考，不重写或删除原 Demo。
- 当前 React/Vite/TypeScript 前端继续演进，不切换到 Vue。
- 最终部署到自有服务器，不把 Cloudflare 作为正式业务运行时。
- 第一阶段采用模块化单体，不提前拆微服务。
- 实施优先级以“先完成可演示、可验收的业务闭环”为最高原则；细节优化、安全加固和真实平台接入分阶段推进。
- 所有 AI 生成、素材扫描和平台同步任务异步执行，不阻塞普通 HTTP 请求。
- 前端展示权限不能替代后端鉴权和租户隔离。

### 文档与当前实现的关系

本文是正式项目的目标设计和分阶段实施基线，不代表目标技术已经全部安装或实现。当前仓库已经完成 React/Vite 页面拆分和 Mock 业务闭环，`apps/api` 仍是 Hono + Cloudflare Workers + D1 认证过渡 API，`packages/contracts` 仍未提供完整业务契约；尚不能视为生产业务后端。P0 仅用于前端验收和接口契约验证；一旦开始真实业务数据开发，直接使用 PostgreSQL、Redis、BullMQ 和 MinIO/S3，不建立 MySQL 业务库再迁移。

## 2. 最终技术栈

### 前端

- React + TypeScript + Vite
- React Router：路由和受保护页面
- TanStack Query：服务端数据、缓存、请求状态和失效策略
- Zustand：工作流草稿、当前工作空间、界面级状态
- React Hook Form + Zod：表单状态与输入校验
- ECharts：经营趋势、漏斗、渠道和 ROI 图表
- TanStack Table：高密度商品、素材、投流和财务表格
- Vitest + Testing Library：组件和页面测试
- Playwright：关键业务链路 E2E 测试

不直接引入完整 Ant Design Pro 或 Refine。保留当前 Demo 的品牌视觉，只借鉴它们的页面组织和权限模式。

### 后端与基础设施

- NestJS + Fastify：正式 API 服务
- REST + OpenAPI：前后端接口约定
- PostgreSQL：正式业务数据库；MySQL/D1 仅保留认证迁移兼容参考
- Redis：缓存、锁、队列状态和限流
- BullMQ：异步任务和 Worker
- MinIO 或 S3：图片、视频、封面和脚本文件
- Opaque Session Token + HttpOnly Cookie：Web 登录会话
- OAuth/JWT：仅在未来开放 API、移动端或第三方集成确有需要时增加
- RBAC + Workspace 隔离：权限与多租户边界
- Docker Compose：开发、测试和初期部署
- Nginx：HTTPS、反向代理和静态资源服务

### 当前过渡路线

仓库目前的 `apps/api` 仍是 Hono + Cloudflare Workers + D1，保留其认证 Demo 和本地测试能力。后续不再新增 Cloudflare 专属业务能力。正式业务 API 迁移到自有服务器上的 NestJS + Fastify；迁移期间通过 `packages/contracts` 保持接口类型稳定。现有 `/api/auth/login`、`/api/auth/logout`、`/api/auth/me` 的路径和响应语义优先兼容，避免前端重复改造。

## 3. 项目借鉴矩阵

| 项目 | 借鉴内容 | 本平台落地 | 明确不做 |
|---|---|---|---|
| Ant Design Pro | 后台布局、菜单、权限路由、用户区 | `apps/web/src/layouts/`、`app/router.tsx` | 不复制其业务页面和主题 |
| Refine | 资源型页面、列表/筛选/详情边界、Provider 思路 | `features/`、`services/` | 不强制引入完整 Refine 框架 |
| Medusa | 商品目录、营销活动、领域模块组织 | `catalog`、`campaigns` | 不引入商城购物车、支付和结算 |
| Saleor | 多组织、多渠道、团队和 RBAC 模型 | `organizations`、`workspaces`、`rbac` | 不采用其完整 GraphQL 架构 |
| Apache Superset | 指标、维度、时间筛选和漏斗分析思路 | `analytics` 指标服务 | 不开放任意 SQL 给业务用户 |
| Metabase | 运营人员易用的看板、保存视图、导出报告 | 营销分析、财务看板 | 不复制完整 BI 查询引擎 |
| BullMQ | 队列、重试、延迟、进度和失败重跑 | `apps/api/src/jobs/` | 不同步等待 AI 或平台任务 |
| MinIO/S3 | 对象存储、分片上传、临时访问链接 | `assets` 模块 | 不把图片或视频二进制放进 PostgreSQL |
| Dify | Prompt 版本、AI 编排、人工审核节点 | `content-generation` 设计参考 | 不嵌入为核心业务平台 |
| ComfyUI | 可组合的图像/视频生成节点 | 可选 AI 执行引擎 | 不作为主 API 或主数据库 |
| Temporal | 长流程恢复、补偿和复杂编排 | 后期评估 | 第一阶段不引入 |

借鉴原则是“参考架构、交互和边界，不拼接项目代码”。所有业务模型、接口命名和权限规则以本平台为准。

## 4. 多租户与权限模型

正式系统使用组织、工作空间和成员授权三级边界：

```text
User
  -> Membership <- Workspace <- Organization
                     |
                 RoleBinding
                     |
                   Brand
```

角色初始定义：

- `brand_operator`：管理所属品牌的商品、素材、内容、投流和分析。
- `creator`：查看授权素材，参与内容生产，不能管理预算和投流账户。
- `agency_operator`：管理机构授权的多个品牌和汇总财务视图。
- `platform_admin`：平台级运维和权限管理，所有访问必须写入审计日志。
- `reviewer`：审核内容和投流计划，可批准或驳回，不能修改预算和平台凭据。

初始权限矩阵：

| 能力 | brand_operator | creator | reviewer | agency_operator | platform_admin |
|---|---:|---:|---:|---:|---:|
| 商品、素材和内容编辑 | 是 | 受授权范围 | 否 | 受授权范围 | 受控操作 |
| 生成任务创建 | 是 | 是 | 否 | 是 | 受控操作 |
| 内容/投流审核 | 否 | 否 | 是 | 可选 | 受控操作 |
| 预算和投流账户管理 | 是 | 否 | 否 | 受授权范围 | 受控操作 |
| 跨 Workspace 访问 | 否 | 否 | 按授权 | 按授权 | 必须审计 |

一个用户可以加入多个 Workspace；一个 Brand 只有一个默认归属 Workspace，但可以通过显式授权被其他 Workspace 访问。当前 Workspace 从登录会话恢复，并由受保护的切换接口变更，不能信任任意客户端 Header。平台管理员使用显式的受控跨租户操作，并写入审计日志。

所有商品、素材、生成任务、投流计划、预算和财务记录必须带 `workspace_id`（或等价租户字段）。后端 Guard、Service 和 Repository 三层都要校验工作空间边界；前端隐藏菜单只属于体验优化。

权限决策顺序固定为：平台管理员受控操作 > 有效的 `brand_access_grants` > 当前 Workspace 的 `role_bindings`；任何显式拒绝或过期授权都优先于默认角色。`brand_access_grants` 的授权主体为 Workspace，资源范围至少包含 `brand_id`、允许动作和有效期；撤销后新请求立即拒绝，已创建的任务继续执行但不得产生新的跨 Workspace 读权限。

## 5. 业务模块边界

```text
catalog              商品、品牌、类目、商品指标和选品快照
video-materials      视频素材、达人、平台来源、素材指标和审核状态
content-generation   单帧分析、分镜、生成任务、人工审核和版本
campaigns            广告账户、投流计划、预算、投放状态和平台同步
analytics            只读指标定义、聚合查询、看板和导出
finance              预算、消耗、归因、结算摘要
assets               文件元数据、上传、转码状态和访问链接
organizations        组织、工作空间、成员和品牌授权
rbac                 角色、权限、资源范围和后端 Guard
audit                敏感操作、状态变更、授权和失败记录
```

模块只能通过服务接口访问其他模块，不能跨模块直接写对方数据库表。`analytics` 只读业务数据，不能改变商品、内容或投流状态。

## 6. 核心业务设计

### 6.1 数据选品

参考 Medusa 的商品目录模型、Saleor 的渠道关联、Refine 的筛选页面和 Superset 的指标定义。

```text
Product -> Brand -> Category -> Channel
Product -> ProductMetric
Product -> SelectionSnapshot
```

选品是运营决策工作台，不是商城商品浏览页。榜单数据必须记录来源、统计周期和生成时间，避免相同商品在不同时间被误认为同一快照。

### 6.2 短视频素材

```text
VideoMaterial -> SourcePlatform
VideoMaterial -> Creator
VideoMaterial -> Product
VideoMaterial -> Asset
VideoMaterial -> MaterialMetric
VideoMaterial -> ReviewStatus
```

P0 的素材扫描、转码、评分和版权状态更新使用进程内开发 Worker；P1 迁移到 BullMQ。平台来源必须记录官方授权或人工导入来源，正式系统不以爬虫作为必要依赖。

### 6.3 AI 内容裂变

```text
源视频
  -> frame-analysis
  -> manual-edit
  -> storyboard
  -> product-video
  -> batch-fission
  -> review
  -> publish/campaign
```

P0 采用进程内开发 Worker + `AiProvider` 接口 + Mock Provider；P1 切换到 Redis + BullMQ + Outbox；P2 接入真实模型，按任务规模再评估 ComfyUI 或 Temporal。Dify 只参考 Prompt 版本和审核节点的设计。

每条生成记录还必须保存 `provider`、`model`、`prompt_version`、输入资产版本、生成参数、输出资产、成本和审核记录，保证结果可追溯和可复现。

所有任务统一状态：

```text
queued -> running -> succeeded
                  -> failed
                  -> cancelled
```

每个任务必须有幂等键、超时、重试上限、失败原因、人工重试入口、进度和成本记录。P0 的任务状态保存在 Mock Repository，可在刷新后恢复；P1 的业务事务先写入 `outbox_events`，再由发布器创建 BullMQ Job，避免业务数据已提交但队列消息丢失。

### 6.4 智能投流

正式状态（允许的回退路径也必须由后端命令控制）：

```text
draft -> pending_review -> approved -> active -> paused -> completed
                           |             |          |
                           v             v          v
                        rejected       failed     active (resume)
                           |
                           v
                         draft
```

`approved -> rejected`、`active -> failed`、`paused -> active` 和 `rejected -> draft` 是受限命令路径；`pending_review -> draft` 允许撤回；`completed` 为终态。

状态只能通过后端命令变更，例如 `submitForReview`、`approve`、`reject`、`launch`、`pause`、`resume`、`complete`。品牌运营可创建、提交和暂停；审核角色可批准或驳回；平台同步失败记录为独立的 `sync_status=failed`，只有业务命令才能把计划置为业务 `failed`。前端不能直接提交任意状态值。投流同步通过平台 Adapter 和 P1 的 BullMQ 执行，所有预算变化和状态变化写入审计日志。

### 6.5 营销分析与财务

分析通过指标服务访问，不允许页面直接拼接业务 SQL：

```text
MetricDefinition -> MetricQuery -> AggregationResult -> ChartView
```

初始指标：

- 整体 ROI = 归因 GMV / 广告消耗
- 内容转化率 = 成交订单 / 视频点击
- 预算使用率 = 已消耗 / 总预算
- 素材产出效率 = 有效素材数 / 生成任务数

所有指标必须注明数据周期、来源、更新时间和是否实时。财务金额使用 Decimal 或最小货币单位整数，不能使用浮点数作为持久化金额。

## 7. 第三方平台 Adapter

每个平台单独实现适配器，不在业务模块中写平台分支：

```text
PlatformAdapter
  -> authorize()
  -> syncProducts()
  -> syncMaterials()
  -> createCampaign()
  -> pauseCampaign()
  -> resumeCampaign()
  -> getCampaignStatus()
  -> syncMetrics()
  -> refreshAuthorization()
```

只使用官方开放平台或获得授权的接口。每个平台都要处理 Token 加密、限流、回调、数据延迟、失败重试和撤销授权。接口能力不确定时，先做人工导入和 Mock Adapter，不把爬虫当正式依赖。

## 8. 数据库基线

正式业务库采用 PostgreSQL。使用 `jsonb` 保存 AI 参数、平台扩展字段和审核上下文，使用 GIN 索引、CTE、窗口函数和事务约束支持指标分析、任务审计与多租户隔离。图片、视频、封面和缩略图存放在 MinIO/S3，数据库只保存对象元数据和权限引用。

第一批核心表：

```text
users, organizations, workspaces, memberships, roles, role_bindings
brands, workspace_brands, brand_access_grants, categories, channels
products, product_metrics, selection_snapshots
source_platforms, platform_connections, ad_accounts
video_materials, creators, assets, material_metrics
generation_tasks, generation_versions, outbox_events
workflows, workflow_steps, campaigns, campaign_metrics, orders, attribution_records, budgets, audit_logs
```

统一约定：

- 主键使用 UUID，外部平台 ID 单独保存并加唯一约束。
- 数据库保存 UTC 时间，前端按工作空间时区展示。
- 金额使用 Decimal 或最小货币单位整数。
- 业务删除默认软删除；审计日志不可变更。
- 指标采用按周期的快照或聚合表，避免每次打开看板扫描明细表。
- 所有租户字段建立组合索引，查询必须带工作空间条件。
- `memberships` 关联 `user_id + workspace_id`；`role_bindings` 关联成员、角色和资源范围。
- `workspace_brands` 表示品牌的默认归属；`brand_access_grants` 表示跨 Workspace 的显式授权，包含授权主体、资源范围、开始/结束时间和撤销时间。
- 一个 Brand 只能有一个 `workspace_brands` 默认归属记录；跨 Workspace 访问只通过 `brand_access_grants`，不得复制 Brand 主记录。
- `platform_connections` 保存授权平台和加密凭据引用；`ad_accounts` 关联连接与 Workspace，`campaigns` 必须引用广告账户。
- `workflows` 表示一次内容裂变或运营流程实例，`workflow_steps` 保存有序步骤、输入输出引用和状态；`generation_tasks` 可由步骤创建并关联回流程。
- `orders` 保存内部订单和平台订单映射；`attribution_records` 保存订单与素材/计划的归因结果。
- Session 记录当前 Workspace；Workspace 切换必须校验成员资格并轮换会话上下文。

## 9. 前端目录目标

```text
apps/web/src/
  app/          App、Router、Providers、权限
  layouts/      AppShell、Sidebar、Topbar、WorkflowBar
  components/   Card、Stat、Status、DataTable、ChartCard
  features/     product-selection、video-materials、content-generation、campaigns、analytics
  services/     api-client、mock-api、各领域 service
  stores/       workflow-store、auth-store、workspace-store
  types/        api、workflow、permissions
```

`App.tsx` 只负责挂载 Provider 和 Router；页面不直接读写 `localStorage`，Mock API 和正式 API 必须实现相同接口；业务页面不使用 `any`。

状态归属固定为：TanStack Query 管服务端业务数据；Zustand 管当前用户、Workspace 和页面交互；正式系统的工作流、审核、投流和任务状态必须以数据库为准。P0 仅为 Mock Repository 允许使用带版本号的 `localStorage` 命名空间持久化模拟状态，业务页面不得直接访问浏览器存储。

## 10. 后端目录目标

```text
apps/api/src/
  main.ts
  app.module.ts
  common/       guards、filters、interceptors、decorators
  modules/      auth、organizations、rbac、catalog、video-materials、content-generation、campaigns、analytics、finance、assets、audit
  jobs/         material-scan、content-generation、campaign-sync、analytics-aggregation
  infrastructure/ mysql、redis、storage、platform-adapters
```

## 11. API 约定

所有业务 API 使用 `/api/v1` 前缀，保留兼容认证路径的迁移窗口。统一响应结构：

```json
{
  "data": {},
  "error": null,
  "requestId": "req_..."
}
```

认证兼容接口当前返回的 `code + data + requestId` 保持不变；业务接口使用上述 `error` 对象，迁移期由客户端适配层统一解析。最小接口集合：

```text
GET  /api/v1/products
POST /api/v1/workflows
POST /api/v1/generation-tasks
GET  /api/v1/generation-tasks/:id
POST /api/v1/campaigns/:id/launch
POST /api/v1/campaigns/:id/pause
POST /api/v1/campaigns/:id/resume
GET  /api/v1/analytics/overview
```

请求的 Workspace 来源是服务端 Session 当前上下文；切换使用 `POST /api/v1/workspaces/:id/select`，不得信任客户端自定义租户 Header。列表接口统一使用 `page` + `pageSize`，响应包含 `items`、`total` 和 `pageInfo`，其中 `pageInfo` 至少包含 `page`、`pageSize`、`totalPages` 和 `hasNextPage`。

业务错误统一为 `{ "code": "...", "message": "...", "details": {} }`，鉴权失败使用 `401`，无权限使用 `403`，参数校验使用 `400`，资源不存在使用 `404`，冲突使用 `409`，服务端异常使用 `500`。写操作支持 `Idempotency-Key`：键按 Workspace、用户、HTTP 方法和路径限定作用域，保存至少 24 小时；重复请求返回第一次请求的状态码和响应体。文件使用服务端签发的上传 URL；所有请求写入 request ID，OpenAPI 作为契约测试来源。

## 12. 数据口径

分析和财务必须在指标定义中固定：Workspace 时区、币种、归因窗口、数据来源、更新时间、订单去重规则、退款处理和延迟等级。默认规则为：订单以内部 `orders` 为 GMV 准源，平台订单用于对账；已退款订单从净 GMV 中扣除；广告消耗以平台账单同步值为准，未同步时标记为预估；默认归因窗口为点击 7 天、曝光 1 天；看板显示数据更新时间和 `realtime/delayed/estimated` 标记。平台原始数据与内部记录冲突时，保存两者来源并按指标定义选择准源，不能在页面临时决定。

## 13. 认证兼容与切换

```text
阶段 A：Hono/D1 只维护现有认证 Demo
阶段 B：NestJS 实现兼容的 /api/auth/* 接口；正式业务表从第一天创建在 PostgreSQL
阶段 C：先创建 Workspace，再创建 Membership 和默认 Brand 授权关系；将旧 `organization_id` 映射为默认 Workspace，回填业务表的 `workspace_id`
阶段 D：前端通过环境变量切换 API Base URL，并完成双环境验收
阶段 E：停止 Hono/D1 业务入口，保留只读回滚快照
```

兼容期间只有一个系统允许写入正式业务数据；organization-only 用户先进入其组织的默认 Workspace，旧 Session 在首次登录后轮换为带 `workspace_id` 的新 Session。这里的切换只针对认证入口和会话，不涉及 PostgreSQL 与 MySQL 之间的业务数据迁移；正式业务数据从创建之日起以 PostgreSQL 为唯一事实来源。

## 14. 部署与运维

初期 Docker Compose 服务（P0 本地可先只运行 web 和 Mock API）：

```text
web / api / worker / postgres / redis / minio / nginx
```

必须具备：数据库备份恢复、Redis 持久化、对象存储生命周期、健康检查、结构化日志、错误监控、队列积压告警、HTTPS、密钥和环境隔离。生产环境禁止把密码、Token、数据库连接串提交到 Git。

文件处理边界：P0 使用仓库内固定的 Mock 资产 URL 做界面验收；真实业务实现直接采用 MinIO/S3、临时 URL、文件权限和转码状态，不先落地其他数据库媒体方案。

Cookie 会话接口设置 `HttpOnly`、`Secure`（生产环境）和 `SameSite=Lax`；所有写请求校验 `Origin`/`Referer`，跨站场景使用服务端签发的 CSRF Token。CORS 仅允许配置的 Web Origin，不允许通配符携带凭据。

## 15. 测试与验收

测试分层：

- 组件和页面测试：筛选、表单、状态反馈、图表空状态。
- API 契约测试：请求、响应、错误格式和版本兼容。
- 权限测试：角色、组织、工作空间和资源级隔离。
- 队列测试：幂等、重试、超时、失败重跑和取消。
- Adapter 契约测试：授权、创建计划、暂停、恢复、远端状态查询和指标同步。
- Playwright E2E：登录、选品、素材、生成、审核、投流、分析和无权限访问。

固定 E2E 夹具至少包含：两个 Workspace、每个 Workspace 一个品牌和商品、一个 `brand_operator`、一个 `reviewer`、一条跨 Workspace 授权记录和一条失败的生成任务。验收必须覆盖完整主链路，并验证品牌运营人员无法读取其他工作空间的数据、过期授权被拒绝、审核角色可驳回投流计划以及失败任务可展示重试入口。

## 16. 开源许可证边界

采用“参考架构和交互，不复制核心业务代码”的策略：

- MIT、Apache-2.0、BSD 项目按许可证允许范围使用。
- GPL/AGPL 项目只参考文档、架构和交互，不复制其核心代码到本项目。
- 每个项目记录地址、版本、许可证、借鉴模块、是否复制代码和替代方案。
- 记录文件：`docs/architecture/open-source-references.md`。

## 17. 分阶段优先级

### P0：先完成可用功能闭环

目标：品牌运营人员可以从登录进入平台，完成一次完整的模拟增长流程。P0 不以 NestJS、PostgreSQL、Redis 或真实平台接入为前置条件，但 P1 的正式业务数据直接建立在 PostgreSQL。

#### P0-A：前端功能迁移

1. 继续拆分前端 `App.tsx`，建立 Layout、Router、共享组件、Mock Service 和 Workflow Store。
2. 保留现有 Demo 全部可观察功能：选品、素材筛选、内容裂变、审核、投流草稿、投放/暂停/恢复、营销分析、角色切换。
3. 补齐 `packages/contracts` 类型，移除页面 `any`。

#### P0-B：Mock 业务闭环

1. 统一 Mock API/Repository 接口，让页面不直接依赖本地数组或 `localStorage`。
2. 预置两个 Mock Workspace、两个品牌和互不可见的数据集；使用固定 Demo 用户切换角色，验证品牌运营不能读取另一个 Workspace 的商品、素材和计划。
3. 页面不直接读写浏览器存储：未提交草稿和已提交 Mock 状态都通过 Mock Repository 保存，P0 默认使用带版本号的 `localStorage` 命名空间（可替换为 IndexedDB），刷新后恢复；正式数据库状态属于 P1。
4. 用 Mock Provider 和进程内开发 Worker 跑通异步 AI 任务状态；HTTP 请求只创建任务并返回任务 ID。
5. P0 资产使用固定 Mock URL，不处理真实文件上传。

#### P0-C：最小服务骨架

1. 建立 NestJS + Fastify 最小模块化单体和 PostgreSQL migration 框架，但不阻塞 P0 前端验收。
2. 以 `packages/contracts` 定义未来正式 API 的最小接口和错误结构。

P0 验收：主链路 E2E 通过；刷新页面后已提交 Mock 状态不丢失；两个 Workspace 的隔离夹具验证通过；品牌运营只能看到当前 Workspace 数据；接口错误可展示；原始 `demo/` 不受影响。真实数据库隔离、资源级 RBAC、队列可靠性和真实上传属于 P1。

### P1：功能可用后的可靠性和权限

1. 引入 Redis + BullMQ Worker、Outbox、幂等、重试、超时、失败重跑和任务取消，并将 P0 进程内任务迁移为数据库任务。
2. MinIO/S3 上传、预览、转码状态和临时访问 URL。
3. 在 P0 模拟角色基础上补齐真实认证、Membership、资源范围、Workspace 隔离、平台管理员受控跨租户操作和审计日志。
4. 固化 REST/OpenAPI、分页、错误码、request ID 和 API 契约测试。
5. 建立指标聚合、归因口径、退款处理和财务金额精度规则。
6. 增加跨 Workspace 越权、队列恢复、文件权限和敏感操作测试。

### P2：真实业务接入和运营效率

1. 接入官方授权的平台 Adapter，优先只读同步，再开放投流写操作。
2. 接入真实 AI Provider，保留 Mock Provider 作为回归测试实现。
3. 增加 Prompt 管理、成本分析、模型版本和人工审核记录。
4. 完善保存视图、报告导出、批量操作、通知和运营自动化。
5. 根据任务规模评估 ComfyUI 或 Temporal，不提前引入。

### P3：生产化细节和体验优化

1. 完善视觉规范、响应式、无障碍和性能优化。
2. 增加备份恢复演练、错误监控、队列积压告警和数据归档。
3. 增加限流、密钥轮换、依赖漏洞扫描和许可证清单。
4. 根据真实用户反馈优化看板、表格和复杂筛选交互。

## 18. 明确不做

- 当前阶段不拆微服务。
- 第一阶段不同时引入 BullMQ、Temporal、Dify、ComfyUI；P1 先落地 BullMQ，其他工具按 P2 评估。
- 不把 Superset、Metabase 或 Dify 嵌入为平台主系统。
- 不用前端角色判断替代后端 RBAC。
- 不以爬虫作为正式平台数据来源。
- 不把 AI 生成任务设计为同步 HTTP 请求。
