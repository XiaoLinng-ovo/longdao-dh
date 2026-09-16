
# 智能带货平台开发任务看板

> 更新日期：2026-09-16
> 目标：以最快速度完成核心项目，能使用现成技术、开源项目和成熟方案就直接使用。
> 设计依据：`2026-09-09-platform-technology-reference-design.md`

## 文档用途

本文件是当前开发的单一事实任务看板。任何并行开发、功能拆分、状态更新都同步到这里。每完成一个任务，必须立即把状态改为 `done`，并补充验证结果。

## 状态说明

- `todo`：待开始
- `doing`：进行中
- `blocked`：被阻塞，需要确认
- `done`：已完成并通过本轮验证

---

## 一、并行开发总览

| 轨道 | 目标 | 主要技术 | 主要开源借鉴 |
| --- | --- | --- | --- |
| A | 前端工程化与页面服务化 | React、React Router、TanStack Query、Zustand、React Hook Form + Zod、TanStack Table | Refine 的 Resource/Provider 思路，Ant Design Pro 的后台布局和表格组织 |
| B | 正式后端 API 与数据库 | NestJS + Fastify、PostgreSQL、REST + OpenAPI | Medusa 的 Catalog/Campaign 模块边界，Saleor 的 Workspace/RBAC/归因建模 |
| C | 异步任务、资产与文件 | Redis、BullMQ、MinIO/S3、PostgreSQL Outbox | BullMQ 队列设计，MinIO/S3 对象存储方案 |
| D | 测试、验收与文档 | Vitest、Testing Library、Playwright | Playwright 官方 E2E 方案 |

---

## 二、核心约束

1. 第一阶段采用模块化单体，不拆微服务。
2. React/Vite/TypeScript 前端继续演进，不切换到 Vue。
3. `demo/` 保持不变，作为视觉和交互回归基准。
4. 正式业务数据使用 PostgreSQL；图片、视频等文件进入 MinIO/S3。
5. AI、素材扫描、平台同步、报表导出等耗时任务必须异步执行。
6. 前端展示权限不能替代后端鉴权。
7. 借鉴开源项目不等于复制完整项目，业务模型、接口和权限规则以本平台设计为准。

---

## 三、任务池

### 轨道 A：前端工程化与页面服务化

| 编号 | 任务 | 技术/现成方案 | 主要开源借鉴 | 目标 | 状态 |
| --- | --- | --- | --- | --- | --- |
| A1 | 前端请求状态升级 | 数据 Provider + HTTP Client | Refine 数据 Provider 思路 | 服务端数据用 Query，跨页界面状态用 Zustand | done |
| A2 | 表单标准化 | React Hook Form + Zod | Refine 表单边界思路 | 复杂表单由 schema 驱动 | done |
| A3 | 高密度表格升级 | TanStack Table | Ant Design Pro 后台表格 | 表格分页、排序、筛选 | done |
| A4 | 页面服务化 | PlatformDataProvider + ResourceMap | Refine Resource/Provider 思路 | 页面不直接依赖数组和 localStorage | done |
| A5 | 双 Workspace 隔离 | Mock Repository | 参考多租户数据隔离思路 | 验证当前 Workspace 不越权读取其他数据 | done |
| A6 | Server-mode 登录切换与数据接入 | server-auth + server-api | 参考 Refine AuthProvider 思路 | 测试环境不依赖 VITE_API_MODE，业务层可注入 ServerAuth | done |
| A7 | 真实登录/数据链路验证 | Vite env + server client | 参考 Refine auth/data provider | 登录、me、query provider 可直接使用 server API | done |

| A8 | 第三方平台连接管理前端 | Platform data client + React Query | 参考 Refine Resource 页面 | 连接列表、创建、授权、同步、撤销、状态查看 | done |
| A9 | server-mode 默认看板服务化 | Router mode 分支 + DataBoundDashboard | Refine Data Provider 展示边界 | server 模式下 / 与 /dashboard 使用真实数据看板，旧看板保留 /dashboard/legacy | done |
| A10 | 扩展资源 Query 与 Data Client | TanStack Query + PlatformDataClient | Refine Resource/Hook 组合 | workflows/categories/channels/creators/orders/budgets 可由 server/mock 数据层读取 | done |
| A11 | RBAC/审计中心前端页面服务化 | PlatformDataClient + React Query | Refine Resource 页面思路 | 权限管理与审计日志页面展示后端角色、角色绑定和审计记录，并支持创建角色/绑定 | done |
### 轨道 B：正式后端 API 与数据库

| 编号 | 任务 | 技术/现成方案 | 主要开源借鉴 | 目标 | 状态 |
| --- | --- | --- | --- | --- | --- |
| B1 | 后端模块化单体落位 | NestJS + Fastify | Medusa、Saleor 模块边界 | 按领域模块化 | done |
| B2 | API 契约和错误结构 | REST + Fastify Schema | Nest 官方生态 | 统一 `/api/v1`、分页、错误、幂等 | done |
| B3 | 租户、RBAC、审计 | PostgreSQL | Saleor RBAC/团队模型 | 角色绑定、品牌授权、审计日志 | done |
| B4 | 目录、选品、素材模型 | PostgreSQL + JSONB | Medusa Catalog | 类目、渠道、选品快照、达人、素材指标 | done |
| B5 | 内容生成与工作流 | PostgreSQL | Dify 生成编排/审核节点思路 | 工作流、步骤、任务、版本 | done |
| B6 | 投流、预算、归因 | PostgreSQL | Medusa Campaign、Saleor 订单/归因 | 广告账户、预算、指标、订单归因 | done |
| B7 | 本地开发种子与可复现数据 | tsx + PostgreSQL | 参考 Medusa seed 脚本 | 一条命令生成可用本地数据 | done |
| B8 | Server-mode 登录真实链路 | HttpOnly cookie + server auth | 参考 Nest Fastify Cookie 方案 | 浏览器登录、me、logout 可跑通 | done |

| B9 | AI Provider 抽象与生成 Worker 注入 | Provider Registry + Mock OpenAI/Dify Adapter | 设计文档 AiProvider | 生成任务可选择 provider/model，worker 可执行 mock provider 并记录追溯信息 | done |
| B10 | 服务端 Workspace 切换 | Session + memberships | Saleor Workspace 会话模型 | 登录用户可在成员 Workspace 间切换并轮换当前 Session | done |
| B11 | 写操作幂等键 | PostgreSQL idempotency records | 参考 Stripe Idempotency-Key 思路 | /api/v1 写操作支持 Idempotency-Key、重复请求回放、payload 冲突检测 | done |
| B12 | OpenAPI 契约发现与开放路由 | Fastify printRoutes + 静态 Core Schema | OpenAPI 3.1 规范 | GET /api/v1/openapi.json 可返回基于当前路由的开放契约，标注 tags、security、workspace session/header、Idempotency-Key | done |
| B13 | 写安全加固 | Origin/Referer/CSRF/Session Cookie | OWASP CSRF 防护 | 写请求校验 Origin/Referer，cookie 会话写操作强制 CSRF Token，登录同时签发 ld_csrf，新增 GET /api/auth/csrf | done |
| B14 | 指标定义与新鲜度 | PostgreSQL + metric-definitions 模块 | Medusa 归因口径、Saleor 报表口径 | overall_roi / content_conversion_rate / budget_usage_rate / material_output_efficiency 的口径、时区、币种、归因窗口、去重、退款处理统一，并返回数据新鲜度 | done |
| B15 | 广告计划撤回/失败与同步状态 | PostgreSQL campaign_events + sync_status | Medusa Campaign 生命周期 | campaign withdraw（pending_review 回 draft）、fail（active 到 failed）、approved 受限 reject；campaigns.sync_status 支持 synced/syncing/failed/unknown | done |
| B16 | 生成任务超时/重试/进度 | PostgreSQL generation_tasks | BullMQ 重试与超时边界 | 生成任务 timeout_seconds、max_retries 默认值与边界；PATCH /api/v1/generation-tasks/:id/progress 归一化进度 | done |
| B17 | 投流同步 API 与平台绑定 | PostgreSQL + BullMQ Queue | Medusa Campaign 同步边界 | campaigns 绑定 platform_code/source_platform_id，POST /api/v1/campaigns/:id/sync 异步入队 | done |
| B18 | 素材异步处理 API | BullMQ Queue + Server Session | Medusa 素材落库边界 | POST /api/v1/platform-connections/:id/sync-materials 异步入队 | done |
| B19 | 保存视图与报表导出后端 | PostgreSQL chart_views + 分析导出模块 | Metabase/Superset 保存视图与导出边界 | GET/POST/DELETE /api/v1/analytics/views，GET /api/v1/analytics/export 导出 CSV | done |
### 轨道 C：异步任务、资产与文件

| 编号 | 任务 | 技术/现成方案 | 主要开源借鉴 | 目标 | 状态 |
| --- | --- | --- | --- | --- | --- |
| C1 | 对象存储和资产生命周期 | MinIO/S3 + S3 SDK | MinIO/S3 设计 | 上传/下载临时 URL、状态流转 | done |
| C2 | 异步队列 | Redis + BullMQ | BullMQ 官方 Worker/Job 设计 | 生成任务、失败重试、取消 | done |
| C3 | Outbox 可靠性 | PostgreSQL Outbox | 事务性 Outbox 方案 | 任务和事件同事务，失败可恢复 | done |
| C4 | 生成任务真实队列 Worker | BullMQ Worker + PostgreSQL | BullMQ Worker 设计 | 队列任务可消费并更新生成任务状态 | done |
| C5 | 生成任务 API 入队 | BullMQ Queue + Outbox | BullMQ Producer 思路 | 新建生成任务时可选择异步执行并可通过状态查询 | done |
| C6 | 第三方平台 Adapter 与连接管理 | PostgreSQL + Mock Adapter | 设计文档 PlatformAdapter | 平台连接、授权、同步、撤销可由 API 驱动 | done |

| C7 | 资产上传鉴权与 S3/MinIO 校验 | S3 SDK + server session | MinIO/S3 方案 | 上传 URL 只能由登录 Workspace 获取，保留可用存储错误 | done |
| C8 | 投流/素材真实队列 Worker | BullMQ Worker + PostgreSQL | BullMQ 官方 Worker 设计 | campaign-sync/material-processing 队列消费真实 adapter 并落库 | done |
### 轨道 D：测试、验收与文档

| 编号 | 任务 | 技术/现成方案 | 主要开源借鉴 | 目标 | 状态 |
| --- | --- | --- | --- | --- | --- |
| D1 | Playwright 基础 | Playwright | Playwright 官方方案 | E2E 可运行 | done |
| D2 | 主链路 E2E | Playwright | Playwright 官方方案 | 核心业务链路可验收 | done |
| D3 | 权限和越权测试 | Vitest + Playwright | 参考成熟 RBAC 测试边界 | 角色矩阵、越权拒绝 | done |
| D4 | 开源项目借鉴记录 | Markdown 记录 | 设计文档已有借鉴矩阵 | 每个实际借鉴都有许可证记录 | done |
| D5 | 第四批并行开发验证 | typecheck + vitest + playwright + seed | 官方测试链 | 第四批结果可复现 | done |
| D6 | 第五批并行开发验证 | typecheck + vitest + playwright | 官方测试链 | 异步入队与 server-mode 文档改动可复现 | done |
| D7 | 第六批并行开发验证 | typecheck + vitest + playwright | 官方测试链 | Platform Adapter 改动可复现 | done |
| D8 | 第七批并行开发验证 | typecheck + vitest + playwright | 官方测试链 | 前端平台连接、AI Provider、资产上传鉴权可复现 | done |
| D9 | 第八批并行开发验证 | typecheck + vitest + playwright | 官方测试链 | Workspace 切换与幂等键可复现 | done |
| D10 | 第九批并行开发验证 | typecheck + vitest + playwright + openapi | 官方测试链 + OpenAPI 3.1 | OpenAPI、server-mode 看板、扩展资源 Data Client 全部验证通过 | done |
| D11 | 契约测试群 | node:test + tsx | node:test 官方方案 | platform-adapter / ai-provider / queue-state-machine / api-envelope 契约测试 | done |
| D12 | 第十批并行开发验证 | typecheck + tsx test + vitest + playwright | 官方测试链 | 契约测试与写安全全部验证通过 | done |
| D13 | 第十一批并行开发验证 | typecheck + tsx test + vitest + playwright | 官方测试链 | 指标口径、广告计划生命周期扩展、生成任务超时/重试/进度全部验证通过 | done |
| D14 | 第十二批并行开发验证 | typecheck + tsx test + vitest + playwright | 官方测试链 | 真实投流同步与素材异步落地全部验证通过 | done |
| D15 | 第十三批并行开发验证 | typecheck + tsx test + vitest + playwright | 官方测试链 | 保存视图、CSV 导出与全部回归验证通过 | done |

---

## 四、推荐执行顺序

| 顺序 | 任务 | 原因 |
| --- | --- | --- |
| 1 | B1 + B2 + B3 | 后端契约、权限、审计是正式项目地基 |
| 2 | A1 + A4 + A5 | 前端改为服务化，防止继续在页面里堆业务状态 |
| 3 | D1 + D2 | 尽早建立 E2E，形成可靠验收 |
| 4 | B4 + B5 + B6 | 补核心业务表和 API |
| 5 | C1 + C2 + C3 | 资产和异步任务跟上 |
| 6 | A2 + A3 + D3 + D4 | 最后补细节和测试文档 |
| 7 | B7 + A6 + C4 + D5 | 本地数据、server auth 测试、真实队列 Worker、第四批验证 |
| 8 | B8 + A7 + C5 | 打通真实登录/数据接入和生成任务入队 |

---

## 五、快速开发原则

| 原则 | 说明 |
| --- | --- |
| 先完成核心闭环 | 先跑通真实链路，再优化体验和细节 |
| 能使用现成工具就使用 | 不自建队列、对象存储、表格核心、测试框架 |
| 借鉴不重写 | 参考开源项目边界，不复制其完整业务系统 |
| 避免虚假完成 | 没有测试、没有 API、没有数据库落地，不算完成 |
| 文档随代码更新 | 任务看板、维护日志、借鉴记录同步更新 |

---

## 六、状态变更记录

| 日期 | 更新内容 | 说明 |
| --- | --- | --- |
| 2026-09-14 | 建立快速开发版任务看板 | 明确技术方案、开源借鉴、并行轨道 |
| 2026-09-14 | 迁移与测试底座推进 | 新增并应用 0010-0015；新增 Playwright 配置与 smoke case |
| 2026-09-14 | 并行开发第一批完成 | RBAC/Review/Workflow、Catalog/Finance/Orders、前端 DataLayer、Outbox、测试全部验证通过 |
| 2026-09-14 | 并行开发第二批完成 | 前端 Query/Zustand/Form/Table、租户隔离测试、BullMQ 队列、Outbox 重放、系统状态路由全部验证通过 |
| 2026-09-14 | 并行开发第三批完成 | 资产生命周期、API Contracts 路由、Playwright 主链路 E2E、开源借鉴记录全部完成并验证通过 |
| 2026-09-14 | 并行开发第四批完成 | 本地 seed、server-mode auth 测试、真实 BullMQ 生成 Worker 完成；全仓 typecheck、Web 单测、E2E、seed 全部通过 |



| 2026-09-14 | 并行开发第五批完成 | 生成任务可选异步入队、server-mode 开发文档和 .env.server.example 完成；全仓 typecheck、Web 单测、E2E 全部通过 |
| 2026-09-14 | 并行开发第六批完成 | 第三方平台 Adapter 与连接管理完成；新增 0016 migration、mock adapters、registry、platform-connections API；全仓 typecheck、Web 单测 20 files/81 tests、Playwright E2E 2 tests、migrate 全部通过 |
| 2026-09-14 | 并行开发第七批完成 | 前端平台连接页、AI Provider 抽象与生成 Worker 注入、资产上传鉴权完成；全仓 typecheck、Web 单测 21 files/86 tests、Playwright E2E 2 tests 全部通过 |
| 2026-09-14 | 并行开发第八批完成 | 服务端 Workspace 切换、/api/v1 写操作幂等键完成；新增 0018 migration；全仓 typecheck、Web 单测 21 files/86 tests、Playwright E2E 2 tests 全部通过 |
| 2026-09-14 | 并行开发第九批完成 | OpenAPI 契约发现、server-mode 默认看板服务化、扩展资源 Data Client/Query Hooks 完成；全仓 typecheck、Web 单测 22 files/92 tests、Playwright E2E 2 tests 全部通过 |
| 2026-09-14 | 并行开发第十批完成 | 写安全加固（Origin/Referer/CSRF + session/CSRF cookie + /api/auth/csrf）与契约测试群（adapter/provider/状态机/信封）完成；全仓 typecheck、契约测试 40 tests、Web 单测 22 files/92 tests、Playwright E2E 2 tests 全部通过 |
| 2026-09-14 | 并行开发第十一批完成 | 指标口径与新鲜度、广告计划撤回/失败/同步状态、生成任务超时/重试/进度完成；新增 0019/0020 migration；全仓 typecheck、契约测试 56 tests、Web 单测 22 files/92 tests、Playwright E2E 2 tests 全部通过 |
| 2026-09-15 | 并行开发第十二批完成 | 真实投流同步与素材异步落地完成；新增 0021 migration、campaign-sync-service、campaign-sync/material-processing worker、同步与素材处理 API；全仓 typecheck、契约测试 72 tests、Web 单测 22 files/92 tests、Playwright E2E 2 tests 全部通过 |
| 2026-09-15 | 并行开发第十三批完成 | 保存视图与报表导出后端完成；新增 0022 migration、analytics-views/analytics-export 模块；全仓 typecheck、契约测试 75 tests、Web 单测 22 files/92 tests、Playwright E2E 2 tests 全部通过 |













| 2026-09-15 | 第十四批并行开发完成 | 前端生成任务列表/撤销/重试、生成任务数据层、Analytics 保存视图 UI 完成；Web 24 files/107 tests、契约测试 12 组全部通过 |
| 2026-09-15 | 第十五批并行开发完成 | 平台连接同步素材链路与计划绩效页完成；Web 25 files/111 tests、契约测试 84 tests、前后端 typecheck 全部通过 |

| 2026-09-16 | 并行开发第十六批完成 | 新增 RBAC/审计中心前端页面，PlatformDataClient 接入 roles/role-bindings/audit-logs 资源，路由与导航补齐权限门禁；全仓 typecheck、Web 单测 30 files/128 tests 全部通过 |
