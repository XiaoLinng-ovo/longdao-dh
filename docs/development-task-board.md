
# 智能带货平台开发任务看板

> 更新日期：2026-09-20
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
| D16 | 选品 Provider 契约测试 | node:test + Node TypeScript strip types | node:test 官方方案；Product Provider 适配边界参考 Medusa Catalog | 行业、一级类目、叶子类目、四个 GMV 区间均至少 20 条；fallback 语义、类目接口非空、巨量百应未配置状态可回归验证 | done |
| A13 | 选品前端契约测试：四级联动、GMV、分页与 fallback | Vitest + Testing Library | Refine Provider 边界、Playwright/Vitest 官方测试方案 | 验证四级类目联动、GMV 五档选项、每页 20 条、fallback 提示；filter-options client 契约因当前 server-api 尚未暴露方法保留 todo | done（已覆盖可用边界） |
| B23 | filter-options 前端正式 client 接入 | server-api.ts + ProductSelectionFilterOptions | REST Provider 契约 | 暴露 GET /api/v1/product-selection/filter-options 并由页面按行业/类目更新筛选项 | done |
| B24 | 选品结果物化为真实商品 UUID | PostgreSQL upsert + products/product_metrics | Medusa Catalog 的 external id 映射思路 | 选品结果按 external_platform/external_id 幂等落库，接口返回真实 products.id，打通快照、生成任务、投喂全链路 | done |
| B25 | 真实大模型生成链路（OpenAI 兼容） | Prompt Builder + OpenAI 兼容 Provider + Worker 上下文注入 | 设计文档 AI Provider；OpenAI Chat Completions 协议 | Worker 查询真实商品/指标/视频上下文构建提示词，失败重试、结构化 JSON 解析、错误码可追溯 | done |
| B26 | AI 结构化输出优先落库 | generation_versions + video_materials.metadata | 生成版本化落库思路 | batch-fission 使用模型 variants 标题/钩子/口播/发布文案/版权提示；product-video 使用模型标题/脚本/口播/分镜；缺失字段回退规则模板 | done |
| B27 | 核心生成链路契约测试 | node:test + Node TypeScript strip types | node:test 官方方案 | Prompt Builder、OpenAI 兼容协议、结构化输出解析与回退、选品 Provider、filter-options client 均有回归测试 | done |
| B28 | 生成版本读取 API | generation_versions + REST envelope | 生成版本化落库思路 | 新增 `GET /api/v1/generation-tasks/:id/versions`，校验 workspace 归属，按 version DESC 返回 provider/model/promptVersion/输入输出资产/参数/成本 | done |
| B29 | 内容裂变前端真实回显 | generationTasks.versions + 结构化 normalize | 设计文档 AI 内容裂变链路 | 分镜任务成功后读取 `aiStructuredOutput` 渲染真实分镜/音乐/发布文案；新增 AI 单帧分析入口并回填分析表单；空版本安全降级，不伪造内容 | done |

---


## 2026-09-20 核心主线真实化：真实大模型 + 选品 UUID 打通

| 任务 | 本轮结果 | 验证 |
| --- | --- | --- |
| 选品结果物化 | 新增 `apps/server/src/modules/product-selection/persistence.ts`，按 `(workspace_id, external_platform, external_id)` 幂等 upsert 到 `products` 并写入 `product_metrics`；选品接口返回真实 UUID，同时保留 `externalId` | `npm run test:product-selection-provider` 9/9 通过 |
| 真实模型提示词 | `prompt-builder.ts` 注入商品标题/类目/指标、视频标题/达人/平台/播放与转化、分析上下文、风格与裂变数量，并强制 JSON 输出、禁止编造商品事实 | `npm run test:ai-generation` 9/9 通过 |
| OpenAI 兼容协议 | `openai-compatible.ts` 支持超时、网络与 429/5xx 重试、Markdown JSON 清理、结构化解析、空内容检测；错误码含 TIMEOUT/NETWORK/EMPTY_CONTENT/HTTP/RETRYABLE | `npm run test:ai-generation` 9/9 通过 |
| Worker 真实上下文 | Worker 调用模型前查询真实商品、最近一期 `product_metrics`、真实视频上下文，并通过 `buildPromptParameters` 注入提示词 | `npm run typecheck:server` / `npm run build:server` 通过 |
| 结构化输出优先落库 | 新增 `generation-output.ts` 纯逻辑层：裂变优先使用模型 `variants`，商品视频优先使用模型标题/脚本/口播/分镜，缺失字段回退规则模板；结构化结果写入 `video_materials.metadata` 与 `generation_versions.parameters` | `npm run test:generation-worker` 7/7 通过 |
| filter-options 契约 | `server-api.test.ts` 的 `it.todo` 替换为正式契约测试，覆盖请求路径、行业与四级 `categoryPath` 参数和 value/label/count 映射 | `server-api.test.ts` 35 tests 通过 |

本轮回归：服务端 typecheck/build 通过；前端 typecheck/build 通过；Web 测试 37 files / 180 tests 通过；服务端契约测试 42 项通过（auth/workspace 集成测试需 `LOCAL_AUTH_PASSWORD`，属环境限制未执行）。

## 2026-09-20 选品前端契约测试与文档补齐

| 任务 | 本轮结果 | 验证 |
| --- | --- | --- |
| filter-options 契约 | 在 `server-api.test.ts` 保留正式接口契约 todo，明确要求请求路径、行业/四级 categoryPath 参数和 value/label/count 映射；当前 `server-api.ts` 尚未暴露 `filterOptions`，因此未修改业务实现文件 | 1 项 todo，未伪造通过结果 |
| 四级联动 | `ProductFilters.test.tsx` 补充二级 -> 三级联动及回调断言，确保子类目只展示当前父级范围 | 5 tests 通过 |
| GMV 筛选 | 覆盖 `0-50K`、`50-200K`、`200-500K`、`500K以上` 及受控回调 | 5 tests 通过 |
| 每页 20 条 | `ProductSelectionPage.test.tsx` 使用 20 条商品验证默认 `pageSize=20`、列表渲染数量和总数 | 4 tests 通过 |
| fallback 提示 | 覆盖服务端 `fallback=true` 与 `fallbackReason` 在页面上的可见提示 | 4 tests 通过 |

本轮严格未修改业务实现文件；下一步先补齐 `server-api.ts` 的 `filterOptions` 公共方法，再启用已预留的接口路径/映射测试。

## 2026-09-20 内容裂变真实回显与单帧分析入口

| 任务 | 本轮结果 | 验证 |
| --- | --- | --- |
| 生成版本读取 API | 新增 `GET /api/v1/generation-tasks/:id/versions`：校验 generation task 属于当前 workspace，不存在返回 404 TASK_NOT_FOUND，按 version DESC 返回 provider/model/promptVersion/inputAssetIds/outputAssetIds/parameters/cost | `server-api.test.ts` 36 tests 通过 |
| 分镜真实回显 | `ContentFissionPage` 在 storyboard 任务成功后调用 `generationTasks.versions()` 读取 `parameters.aiStructuredOutput`，经 `normalizeStoryboard` 安全收敛后渲染标题、时长、分镜列表、背景音乐与发布文案 | 新增 `ContentFissionPage.real.test.tsx` 3 tests 通过 |
| 单帧分析入口 | `FissionAnalysis` 新增“AI 单帧分析”按钮，创建 `frame-analysis` generation task，成功后经 `normalizeAnalysis` 回填场景/人物/产品/情绪/钩子/人群/方向/理由并持久化 | 同上 3 tests 通过 |
| 安全降级 | 空版本、缺失 `aiStructuredOutput` 或接口异常时不崩溃、不写入伪造内容，明确提示“未返回结构化内容” | 覆盖空版本降级用例 |
| 素材刷新 | 分镜、商品视频与批量裂变成功后触发 `onGeneratedMaterialsChange`，失效 video-materials 查询以展示真实生成素材 | `npm run typecheck:web` 通过 |

本轮回归：`npm run typecheck:web`、`npm run typecheck:server` 通过；内容裂变页 2 个测试文件 6 tests 通过。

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
| 2026-09-18 | 选品 Provider 契约测试完成 | 新增 `tests/product-selection-provider.test.mts`，覆盖行业、一级类目、叶子类目、四个 GMV 区间至少 20 条、精确结果/fallback 语义、类目/筛选项非空、巨量百应未配置状态；新增 `test:product-selection-provider` 并纳入根 `npm test` |













| 2026-09-15 | 第十四批并行开发完成 | 前端生成任务列表/撤销/重试、生成任务数据层、Analytics 保存视图 UI 完成；Web 24 files/107 tests、契约测试 12 组全部通过 |
| 2026-09-15 | 第十五批并行开发完成 | 平台连接同步素材链路与计划绩效页完成；Web 25 files/111 tests、契约测试 84 tests、前后端 typecheck 全部通过 |

| 2026-09-16 | 并行开发第十六批完成 | 新增 RBAC/审计中心前端页面，PlatformDataClient 接入 roles/role-bindings/audit-logs 资源，路由与导航补齐权限门禁；全仓 typecheck、Web 单测 30 files/128 tests 全部通过 |

| 2026-09-16 | 并行开发第十七批完成 | 新增工作流中心详情/步骤操作、审核与成本中心、资源中心订单退款操作；完整 Web 30 files/130 tests、契约测试 84 tests、前后端 typecheck 全部通过 |

| 2026-09-16 | 并行开发第十八批完成 | 审核中心待审核队列与操作打通：VideoFilters/VideoMaterial 增加 reviewStatus，MockApi/PlatformDataClient/ServerApi 补齐 listVideos/approveVideo/rejectVideo/listCampaigns/approveCampaign/rejectCampaign，ReviewCenterPage 支持待审核视频素材与投流计划展示及平台管理员通过/驳回；全仓 typecheck、Web 单测 30 files/130 tests 全部通过 |

| 2026-09-16 | 并行开发第十九批完成 | 新增工作空间切换前端：WorkspaceSummary/PlatformDataClient/QueryHooks/ServerApi/MockApi 接入 /api/v1/workspaces 与 select，新增 /workspaces 页面、路由导航和测试；全仓 typecheck、Web 单测 31 files/132 tests、契约测试 92 tests 全部通过 |

| 2026-09-16 | 并行开发第二十批完成 | 工作空间切换接入全局 Zustand 状态：切换后写入 currentWorkspace、刷新整体 platform-data 查询，AppShell 用户区展示当前空间；全仓 typecheck、Web 单测 31 files/132 tests、契约测试 92 tests 全部通过 |
| 2026-09-16 | 并行开发第二十一批完成 | 工作空间上下文增强：ServerApi 支持按当前工作空间注入 x-workspace-id 请求头，PlatformDataClient 从全局 Zustand 读取 workspace id；AppShell 顶栏在切换后显示“当前空间数据同步中”；新增 workspace header 服务端单测；全仓 typecheck、Web 单测 31 files/134 tests、契约测试 92 tests 全部通过 |

| 2026-09-16 | 并行开发第二十二批完成 | 本地 PostgreSQL 环境闭环（load-env 自动加载根 .env）、server 模式工作空间会话恢复、RBAC 数据层统一到 MockApi/ServerApi；全仓 typecheck、Web 单测 31 files/134 tests 全部通过 |

| 2026-09-16 | 并行开发第二十三批完成 | 组织/品牌授权后端（0024 migration + organizations 模块 + brand-access-grants 授权/撤销/审计/重叠校验）、server-mode 前端真实查询参数映射、本地 PostgreSQL 无密码快启脚本与文档；全仓 typecheck、Web 单测 31 files/137 tests、契约测试 92 tests 全部通过 |

| 2026-09-16 | 并行开发第二十四批完成 | 品牌目录前端（/brands 页面、查询/创建、路由导航）+ 素材资产生命周期前端（PhysicalDataClient/MockApi/ServerApi 接入 upload-url 与 status、资源中心上传授权与状态操作）；全仓 typecheck、Web 单测 34 files/153 tests、契约测试 organization-membership 12 tests 全部通过 |
| 2026-09-17 | 并行开发第二十五批完成 | generation worker 确认编译与 batch-fission 真实资产落库；AdflowPage 服务端真实计划列表挂载；短视频素材后端排序/时长过滤 + server-api 映射；AdflowPage mock 测试稳定性修复；全仓 typecheck、Web 聚焦测试通过 |

| 2026-09-17 | 并行开发第二十六批完成 | 全量 Web 测试回归通过；确认 35 files/156 tests 全部通过 |

| 2026-09-17 | 并行开发第二十七批完成 | 全量 Web 测试回归通过；内容裂变任务轮询真实化；投流计划保存/投放/暂停/恢复后重新拉取服务端列表；CampaignSummary/campaigns.list 扩展真实 spend/roi/targetRoi/时间字段；AdflowPage 展示真实指标；前后端 typecheck、Web 35 files/156 tests 通过 |

| 2026-09-17 | 并行开发第二十九批完成 | 投流候选与审核引导增强：AdflowPage server 模式空候选明确提示、AdflowForm 空下拉提示、ReviewCenterPage 已通过素材面板与去投流入口、ContentFission 成功后提供审核中心引导；审核后失效 video-materials 查询；Web 35 files/156 tests、前后端 typecheck 全部通过 |

| 2026-09-17 | 并行开发第三十批完成 | 投流计划状态展示细化，前端区分待审核与待投放；`npm run test:web` 35 files/156 tests、前后端 typecheck 全部通过 |

| 2026-09-17 | 并行开发第三十一批完成 | 内容裂变真实生成闭环强化：ContentFissionPage server 模式为分镜/商品视频创建真实 generation task 并轮询；generation worker 通用 persistGenerationOutputs，product-video 产出真实 asset/video_materials，storyboard/frame-analysis 写 generation_versions；Web 35 files/156 tests、前后端 typecheck 全部通过 |

| 2026-09-17 | 并行开发第三十二批完成 | 无 Redis 同步 generation job fallback 修复；视频素材列表绑定参数修复；content.generate async true + ContentFission server 模式真实 ID 校验；审核中心生成任务输出资产/供应商/错误列；全量 Web 35 files/156 tests 通过 |
| 2026-09-17 | 并行开发第三十三批完成 | 智能投流同步后真实指标写回与前端曝光展示：campaign-sync worker 将同步 metrics 同时写入 campaign_metrics 和 campaigns，campaigns.metadata.sync 记录 impressions/clicks/spend/gmv；ServerApi 映射 CampaignSummary views/clicks/conversion，AdflowPage 展示真实曝光；抽取 updateCampaignFromMetrics 供手工指标上传复用；全量 Web 35 files/156 tests、前后端 typecheck 全部通过 |
| 2026-09-17 | 并行开发第三十四批完成 | 智能投流规则联动 + 裂变元数据可审：CampaignRules 前后端类型修复；Campaign 同步/上报指标后按 stopLoss/autoScale 自动触发规则，决策写入 campaigns.metadata.sync.decisions；VideoMaterial/mapVideo 读取裂变元数据；ReviewCenter 待审核视频新增生成内容摘要列；全量 Web 35 files/157 tests、前后端 typecheck 全部通过 |
| 2026-09-17 | 并行开发第三十五批完成 | 智能投流规则/草稿编辑/自动智能建议；内容裂变文案展示；素材版权提示；选品快照直达素材推荐；全量 Web 35 files/157 tests、前后端 typecheck 全部通过 |
| 2026-09-18 | 并行开发第三十六批完成 | 短视频素材审核直达投流；内容裂变审核后真实刷新与推送；选品快照自动加载；全量 Web 35 files/157 tests、前后端 typecheck 全部通过 |
| 2026-09-18 | 并行开发第三十七批完成 | 投流草稿编辑闭环（取消编辑/新建草稿）+ 智能建议后端边界加固（视频归属商品与审核通过校验）+ campaigns.update/updateRules/intelligence 契约测试补齐；全量 Web 35 files/160 tests、前后端 typecheck 全部通过 |
| 2026-09-20 | 并行开发第三十八批完成（P1-4/P1-5/P1-6） | 订单增量同步与自动归因（点击 7 天/曝光 1 天窗口、退款幂等、Outbox 事件、BullMQ order-sync 队列、10 分钟凭据刷新定时器）；指标服务化 MetricDefinition→MetricQuery→AggregationResult→ChartView（静态白名单防注入 + workspace 隔离 + GET /api/v1/analytics/views/:id/result）；金额统一为最小货币单位 bigint（money.ts）；新增 tests/order-sync、tests/money、tests/metric-query、tests/platform-credential-refresh 并纳入根 npm test；npm test 全绿、前后端 typecheck 通过 |

## 2026-09-18 选品数据接口与筛选联动任务（B20/B21/B22/A12）

| 编号 | 开发任务 | 技术实现 | 状态 |
| --- | --- | --- | --- |
| B20 | 选品 Provider 抽象与查询接口 | Fastify + TypeScript Provider 契约；新增 categories、filter-options、products、sync、sync/status 接口；保留租户会话校验 | 已完成 |
| B21 | Mock 选品数据覆盖主要行业 TOP20 | `MockProductDataProvider` 确定性生成主要行业、类目、商品指标；每个主要行业至少 20 条商品（当前按三级类目扩展为每个叶子类目 20 条，行业约 140 条）；支持关键词、类目、GMV、榜单筛选 | 已完成 |
| B22 | 巨量百应 Provider 适配边界 | 新增 `JuliangBaiyingProductDataProvider`；支持配置状态、同步入口、分页查询、响应转换、错误处理；未配置时明确返回未配置状态，不伪造数据 | 已完成（适配器边界，待真实凭据与官方接口联调） |
| A12 | 选品筛选联动、分页与 fallback 展示 | React 选品页接入新接口；行业/类目联动、每页 20 条、分页、加载/错误/空结果/fallback 提示、跨页选择 | 已完成 |

### 接口清单

- `GET /api/v1/product-selection/categories`
- `GET /api/v1/product-selection/filter-options`
- `GET /api/v1/product-selection/products`
- `GET /api/v1/product-selection`（兼容当前前端）
- `POST /api/v1/product-selection/sync`
- `GET /api/v1/product-selection/sync/status`

### 当前边界

- 当前默认数据源为 Mock，保证页面不会因 PostgreSQL 商品量不足而出现空列表。
- 巨量百应已经完成 Provider 适配层，但尚未声称真实接入；需要后续补充官方开放平台接口路径、签名/Token 规则和真实凭据后再联调。
- 继续使用 MinIO，不在本轮替换对象存储。


## 2026-09-20 人工微调版本、storyboard 上游串联与分析指标真实化（B30/B31/B32）

| 编号 | 开发任务 | 技术实现 | 状态 |
| --- | --- | --- | --- |
| B30 | manual-edit 人工微调版本落库 API | 新增 `0026_generation_version_origin.sql`：`generation_versions.origin`（generated/manual-edit）+ 索引，扩展 `generation_task_events.action` 支持 `version.created`；新增 `POST /api/v1/generation-tasks/:id/versions`，校验任务归属与 succeeded 状态，版本号自增，写审计事件；前端 `saveManualEdit()` 接线（server 模式真实落库、失败不静默） | 已完成 |
| B31 | frame-analysis → manual-edit → storyboard 上游串联 | 创建 storyboard 任务时携带 `parameters.analysisTaskId`；Worker 新增 `loadUpstreamAnalysis()`（同 workspace、任务 succeeded、取最新版本），兼容 `aiStructuredOutput` 与人工微调 `analysis` 两种来源，注入提示词并写回版本 `parameters.upstreamAnalysis` 供审计回溯 | 已完成 |
| B32 | 分析复盘四项初始指标真实化 | `GET /api/v1/analytics/report` 新增预算使用率、素材产出效率、内容转化率、流量漏斗，全部来自 `campaigns`/`campaign_metrics`/`video_materials`/`generation_tasks`/`orders` 真实数据；无平台回传时流量漏斗保持空数组不伪造；前端 AnalyticsPage 新增对应指标卡 | 已完成 |
| B33 | 投流投放边界加固 | 未配置巨量引擎凭据时 launch 返回 503 `NOT_CONFIGURED`，campaign 保持 `approved`、`sync_status=failed`，不迁移为 active（已用真实 HTTP + 数据库端到端验证） | 已完成 |
| F01 | 平台连接同步路由语法损坏修复 | 修复 `platform-connections.ts` 中 `POST /:id/sync` 被脚本破坏的 SQL 模板结构；平台外部调用移出数据库事务，改为「只读校验事务 → 外部调用 → 写库事务」两段式 | 已完成 |

### 端到端真实验证结果（2026-09-20）

- `frame-analysis` 任务（`async:true`，无 Redis 走内联 fallback）：status=succeeded，版本 origin=generated，含 `aiStructuredOutput`。
- `POST .../versions` 写人工微调：origin=manual-edit，version 递增为 2。
- `storyboard` 任务携带 `analysisTaskId`：生成成功，版本 `parameters.upstreamAnalysis.hook` 等于人工微调内容（UTF-8 编码修复后断言 matches=True）。
- 投流 launch 边界：503 `NOT_CONFIGURED`，数据库 `status=approved`、`sync_status=failed`，未变 active。

### 验证命令

- `npm run typecheck:server` / `npm run typecheck:web` 通过
- `npm run test:ai-generation` 10/10 通过
- `npm test`（加载 .env）全部通过
- `apps/web` 下 `npx vitest run` 38 files / 184 tests 通过

### 当前边界

- 人工微调版本当前记录 `parameters.analysis`，Worker 侧兼容读取；后续前端可在生成任务中心直接展示 `origin=manual-edit` 标记。
- 分析复盘指标依赖平台真实回传，未回传时保持空值/空数组，不生成模拟数据。
- 投流真实投放依赖巨量引擎凭据，未配置即明确失败，不伪造投放成功。

## 2026-09-20 订单同步、凭据刷新、指标服务化与金额统一（P1-4/P1-5/P1-6）

| 编号 | 开发任务 | 技术实现 | 状态 |
| --- | --- | --- | --- |
| P1-4 | 订单增量同步与自动归因 | 适配器新增 syncOrders()（mock 稳定 3 条 + 巨量真实 GET /open_api/v3.0/order/get/，元→分换算，未配置 503 NOT_CONFIGURED，非法响应 502 PLATFORM_INVALID_RESPONSE）；order-sync.ts 订单 upsert 幂等（xmax 判断）、退款差额才计 refunds、attribution_records UNIQUE(order_id,attribution_type) upsert；点击 7 天优先 / 曝光 1 天兜底 / 超窗 unknown + metadata.reason；窗口取自 workspaces.attribution_click_window_days/attribution_view_window_days | done |
| P1-4 | 订单同步编排与凭据刷新 | order-sync-service.ts 外部调用事务外、落库 + 游标推进 + Outbox 同事务；workers/order-sync.ts 校验 payload；迁移 0031_platform_order_sync.sql；新增 POST /api/v1/platform-connections/:id/orders/sync（async=true 走 BullMQ）；register.ts 接入 order-sync Worker + 每 10 分钟 scheduleCredentialRefresh()；platform-credential-refresh.ts FOR UPDATE SKIP LOCKED 提前刷新（默认 120 分钟）、失败置 refresh_failed 且脱敏 | done |
| P1-5 | 指标服务化 | 新增 metric-query.ts：MetricDefinition→静态查询计划→参数化 SQL 聚合→AggregationResult；标识符全部走静态白名单（防注入），过滤值/时间/workspace/产品/活动/连接均参数化，强制 workspace 隔离；未知指标 METRIC_NOT_FOUND、非法入参 METRIC_QUERY_INVALID（含非法 limit、注入式 groupBy、无 connection 映射时的 connectionId）；analytics-views.ts 新增 GET /api/v1/analytics/views/:id/result 执行保存视图并返回 ChartView 结构，POST/PUT 校验 MetricDefinition | done |
| P1-6 | 金额统一（最小货币单位） | 新增 money.ts：最小货币单位 bigint 运算（majorUnitsToMinor/parseMinorUnits/add/subtract/sum/multiply/divide/compare/percentageFromMinorUnits/ratioFromMinorUnits/netMinorUnits/refundRateFromMinorUnits），非法输入抛 MoneyError；commerce-metrics.ts、order-sync.ts 复用统一工具，移除 Math.round(x*100)、Number((minor/100).toFixed(2)) 与浮点加减，订单金额入库改为固定两位小数字符串，退款差额比较改 bigint；保留旧接口 roundMoney/toMinorUnits/fromMinorUnits/netAmount/refundRate 兼容 | done |

### 验证结果（2026-09-20）

- npm test 全绿（新增 test:order-sync、test:money、test:metric-query、test:platform-credential-refresh 已纳入串联）
- tests/order-sync.test.mts 5/5、tests/money.test.mts 8/8、tests/metric-query.test.mts 7/7、tests/platform-credential-refresh.test.mts 3/3、tests/platform-adapter-contract.test.mts 20/20
- 真实端到端订单同步（mock 适配器 + 真实 PostgreSQL + 独立临时 workspace）：首次 imported 3 / attributed 3 / refunds 2，二次 imported 0 / updated 3 / refunds 0，幂等成立
- npm run typecheck:server / typecheck:web 均通过；apps/web 39 files / 193 tests 通过

### 当前边界

- 巨量百应/巨量引擎订单同步与凭据刷新已完成适配边界，真实联调依赖真实凭据与官方接口签名规则。
- 指标当前仅四个静态计划；连接级过滤需补齐连接级事实表后再映射（现状传入 connectionId 明确返回 METRIC_QUERY_INVALID，不静默伪造）。
- 其余模块（analytics.ts、analytics-views.ts 聚合、campaign-sync-service.ts）仍存在少量浮点金额写法，后续逐步迁移到 money.ts。

## 2026-10-20 原视频口播裂变链路

| 任务 | 状态 | 实现与边界 |
| --- | --- | --- |
| 原视频读取与口播转写 | 已实现，外部语音服务待配置 | 读取同工作区真实视频，提取音轨并校验 ASR 分段时间戳；原片无音轨、仅网页链接或响应无效时明确失败 |
| 镜头卖点匹配与多版脚本 | 已实现 | 真实采样帧和口播传入视觉模型，保存对应时间段与卖点；脚本关联已完成分析，不接受客户端伪造证据 |
| 新配音与原素材剪辑字幕 | 已实现 | WAV 合成配音替换原音轨，FFmpeg 剪辑真实画面并烧录中文 ASS；字幕为按句估时，不克隆声音、不做口型同步 |
| 成片预览与审核 | 已实现 | 单条及批量成片回填，播放、下载、审核中心入口；审核通过前禁止推送；再次核验原素材审批与归档状态 |
| 配置和持久化 | 已实现 | 新增语音配置面板、管理员写入校验、任务关联恢复；保存配置不覆盖其他供应商设置 |
| 外部 ASR/TTS 服务联调 | 未通过，需兼容连接 | 当前网关转写与配音路径均实测 HTTP 404，不能以聊天模型可用推断语音可用 |

验证：后端聚焦 31 项、前端 21 项、隔离真实队列集成 1 项；类型检查和 Web/Server 构建通过。集成测试的 ASR/TTS/模型响应来自本地测试服务，媒体处理、存储、队列和审核接口为真实执行，不能当作外部语音服务成功记录。浏览器已检查桌面与手机布局和实际视频播放；未运行访问真实付费接口及用户数据的全量测试。使用与配置详见 `source-remix-pipeline.md`。


## 2026-10-20 爆款参考驱动的 AI 原创改编链路

| 任务 | 状态 | 结果 |
| --- | --- | --- |
| 参考片表现方法拆解 | 已实现 | 抽帧与口播分析产出开场、节奏、展示、转化方法；创意生成不传原片画面和原口播 |
| 真实商品资料确认 | 已实现 | 商品图、事实、外观和禁止宣传内容；修订号绑定分镜；变更后阻止旧分镜 |
| 创意与全新分镜 | 已实现 | 新创意、改编说明、镜头提示词、新口播与事实编号；重复表达与原片裁剪时间校验 |
| AI 镜头、配音、剪辑、字幕 | 已实现 | 异步视频接口、真实 MP4、封面、轨道校验和待审核入库；单版与 1–6 版批量 |
| 失败恢复与重复费用保护 | 已验证 | 保存批次脚本和镜头任务号；临时下载失败后手动重试复用已有任务 |
| 前端与兼容验证 | 通过 | 26 项前端、34 项后端、1 项隔离全链路集成；类型检查与全项目构建通过；桌面/手机浏览器检查 |
| 用户真实外部模型出片 | 待可用接口 | 现有语音网关联调 HTTP 404，尚需支持视频生成的连接；未把本地测试服务当作真实模型成功 |

使用方式、接口要求和验证范围见 [ai-original-fission.md](ai-original-fission.md)。
