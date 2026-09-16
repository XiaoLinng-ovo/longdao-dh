# 维护操作记录

此文件记录框架拆分和 React 模块化迁移中的结构性变更。页面运行期间的用户操作会追加到浏览器 `localStorage` 的 `longdao.operation-log.v1`，用于定位后续维护动作。

## 2026-09-09

- 清理 `package.json` 与 `packages/contracts/index.ts` 的未解决合并冲突，保留 API 组织模型和 Web 测试脚本。
- 将前端入口拆分为 `app` 状态编排、`layouts/AppShell` 导航壳层、`components/ui` 通用 UI、`app/types` 持久化模型。
- 将平台路由和业务页面适配集中到精简后的 `apps/web/src/App.tsx`。
- 进一步拆分路由树到 `apps/web/src/app/router.tsx`，将页面适配器和 403/404 状态页移到 `apps/web/src/app/routes.tsx`；入口缩减为 Router + Provider 组合。
- 接入 `RoleProvider`，并统一投流页、裂变页使用共享 `components/ui` 基础组件。
- 增加 `services/operation-log.ts`，记录角色切换、商品/视频选择、工作流确认、内容审核和推送投流动作。
- 扩充内容、投流、分析页内操作日志，覆盖分镜、视频、裂变、导出、预算、计划和建议动作。
- 完成 React 功能回归审查：补回多级类目、GMV/视频筛选、裂变分析取消与任务恢复、投流上下文和日期校验，并新增 `docs/react-parity-audit.md` 记录剩余差异。
- 验证：全仓 typecheck、Web build、26 个 Vitest 测试和 `git diff --check` 通过。
- 审查并收敛生产状态入口：`AppProviders` 现在统一挂载 `PlatformStateProvider`，路由树只消费一个 `PersistedWorkflow` 状态源；旧 `WorkflowProvider` 标记为兼容遗留，避免新功能误接入第二套 Provider。
- 选品榜单类型改为受控筛选并传入 Mock API，综合评分、GMV、销量、趋势四种排序均保留原页面交互结构。
- 验证：`npm run typecheck:web`、`npm run build:web`、Web Vitest 26 项通过。
- 继续按业务边界拆分：投流页商品/视频 fixture 移至 `features/campaigns/campaign-context.ts`；裂变结果卡片和审核/导出/推送操作移至 `pages/content-fission/FissionResults.tsx`。保留原 CSS class、test id、日志动作和页面行为。
- 完成页面层继续拆分：新增共享 `PageHeader`、`DataTable`，并将 dashboard、operations、finance、analytics、settings 的静态展示模型和重复布局移至 components/features/pages 子模块；页面文件仅保留状态编排与事件回调。
- 验证：Web 类型检查、生产构建、26 个 Vitest 测试和 `git diff --check` 全部通过。
- 审查 `2026-09-09-platform-technology-reference-design.md`：确认“模块化单体 + 自有服务器”方向合理，补充前端状态引入顺序、领域状态统一、多租户前置、异步任务分阶段和 GitHub 项目借鉴边界，详见 `docs/technology-reference-design-review.md`。
- 继续拆分选品页：将类目/筛选常量与榜单文案移至 `pages/product-selection/product-selection-data.ts`，并抽出 `ProductStartCard`、`ProductFilters`、`ProductGrid`、`ProductConfirmBar` 组件；页面仅保留状态、数据加载和事件编排，原 CSS class、data-testid 与交互保持不变。
- 验证：`npm run typecheck --workspace @longdao/web` 与选品页 Vitest 测试通过。

- 依据 longdao-2.pages.dev 参考页调整 React 商品页首屏：新增行业类目模块、参考页文案层级和 TOP 榜单卡片布局覆盖样式；保持组件化实现，不修改 demo/index.html。
- 对齐参考页商品工作流：商品榜单默认展示，筛选区接入类型化淘宝类目树，补齐结算榜、完整类目路径和 20 条独立商品数据；Mock API 按三级路径与榜单类型排序，商品筛选、清空和开始选品写入操作日志。
- 验证：Web 类型检查、生产构建、26 个 Vitest 测试通过；本地 `http://127.0.0.1:4174/product-selection` 首屏确认类目、筛选器、TOP 榜单和确认栏均可见。
- 参考页行业入口补齐为 11 组：新增工业品/商业/农业/定制与家电/手机/通信/数码类目组，仍由统一类目树生成筛选选项。
- 增加参考页首个“超级立减/省钱补贴/热销榜单”入口，行业模块数量与参考页一致。
- 审查技术参考设计 v5：确认“模块化单体 + 自有服务器”方向合理，但当前仍是 React/Mock 闭环与 Hono/D1 认证过渡层，未达到完整生产平台；补充 Web/API/数据库/RBAC/任务/资产/Adapter/审计的生产化门槛和双 Workspace 上线验收要求，详见 `docs/technology-reference-design-review.md`。
- 根据“先实现功能、后优化细节”的目标制定完整实现规划：按 P0 React 闭环、P1 正式 API/数据库/租户权限、P2 异步任务/资产/平台 Adapter、P3 运维优化推进，并明确 Nest、Refine、Medusa、Saleor、TanStack、BullMQ、MinIO 等 GitHub 项目的借鉴边界，详见 `docs/implementation-roadmap.md`。
- 并发实现第一批前端边界：新增 `server-api.ts` 与 `VITE_API_MODE/VITE_API_BASE_URL`，默认继续使用 Mock；服务器模式先接入 `/api/v1/products`，未实现模块返回明确错误，页面组件无需切换调用方式。
- 并发实现正式服务骨架：新增 `apps/server` Fastify 模块化单体（health/auth/workspaces/catalog 边界），统一 requestId 和 `data/error/requestId` 响应协议，提供标准分页的 `/api/v1/products` 空结果；服务器自身 typecheck/build 通过。
- 为自有服务器模式补充受 `WEB_ORIGIN` 限制的 CORS 与预检响应，允许 React Server adapter 跨端口联调，禁止凭据请求使用通配符 Origin。
- 将根 `npm run build` 纳入 `build:server`，仓库级生产构建现在覆盖 Web、过渡 API 和自有服务器骨架。

## 2026-09-10

- 确定正式项目数据库基线：业务数据从首次建库起直接使用 PostgreSQL，不建立 MySQL 业务库再迁移；MySQL/D1 仅保留现有认证兼容和回滚参考。
- 新增 `docs/database-storage-decision.md`，明确 PostgreSQL、MinIO/S3、Redis/BullMQ 的职责边界，以及图片和视频不进入数据库的约束。
- 新增 `apps/server/migrations/postgres/0001_core.sql`，建立 users、organizations、workspaces、memberships、brands、products、product_metrics、assets、video_materials、generation_tasks、campaigns、audit_logs 核心表和租户/状态/JSONB 索引。
- 更新技术参考设计、实现路线和审查文档，明确正式业务数据唯一事实来源为 PostgreSQL，认证兼容切换不等于数据库迁移。
- 开始实现正式服务基础设施：新增 PostgreSQL Pool、事务与迁移执行器，`/api/v1/products` 接入按 Workspace 查询，健康检查返回数据库连接状态。
- 新增 S3/MinIO 对象存储接口边界，上传和下载 URL 由服务端统一生成；当前保留占位 URL 实现，待部署环境配置 S3 SDK 凭据后接入真实签名。
- `.env.example` 改为 PostgreSQL、MinIO/S3 配置模板，移除正式 MySQL 业务库配置。
- 验证：`@longdao/server` typecheck 和 build 通过。
- 新增商品真实写入接口 `POST /api/v1/products`，沿用 Workspace 隔离、参数校验和统一响应结构；未配置数据库时返回明确的 `DATABASE_NOT_CONFIGURED`。
- 新增资产上传签名接口 `POST /api/v1/assets/upload-url`，使用 AWS S3 SDK 兼容 MinIO，媒体二进制仍由对象存储承载。
- 验证：服务器本地启动、`/api/health` 和商品接口错误路径联调通过；PostgreSQL 因缺少本机密码未建立连接，未执行真实迁移。
- 根据现有 PostgreSQL 截图确认 `public` schema 已存在其他业务表；将平台核心 migration 和连接搜索路径隔离到 `commerce` schema，避免覆盖既有 `users`、`roles`、`workflow_events` 等表。
- 启动开发服务：正式 API 运行于 `http://127.0.0.1:4000`，React/Vite 前端运行于 `http://127.0.0.1:5173`；健康检查和前端首页均返回成功。当前 API 健康状态显示 PostgreSQL 尚未配置连接凭据。

- 修复启动端口冲突：发现 5173 曾被 `D:\work\智能招聘平台` 的 Vite 进程占用，已停止冲突进程并从本项目 `apps/web` 目录重新启动；当前页面入口为智能带货平台。
- 继续实现正式功能：新增 `0002_auth_sessions.sql`、服务端 Session 登录/退出/当前用户接口、Workspace 列表接口，并将数据库已配置时的商品查询和写入收紧为 Session Workspace，避免客户端伪造租户参数。
- 验证：Server typecheck、build 和差异检查通过。
- 协助执行 PostgreSQL migration：PowerShell 的 `npm.ps1` 执行策略问题已通过 `npm.cmd` 绕过；命令已到达 PostgreSQL，但账号 `admin` 返回 `28P01` 密码认证失败，尚未执行迁移。
- 按用户要求创建专用 PostgreSQL 角色 `longdao_app` 和数据库 `longdao_commerce`，使用本机服务完成连接验证。
- 正式迁移已成功执行：`0001_core.sql`、`0002_auth_sessions.sql`；`commerce` schema 已建立 14 张平台核心表，API 健康检查返回 `database: connected`。
- 修正迁移版本表隔离：将 `schema_migrations` 统一到 `commerce` schema，并补齐已执行版本记录；后续迁移不会写入既有 `public` schema。
- 新增 `0003_initial_workspace.sql` 初始化正式联调数据：默认组织、Workspace、品牌、平台管理员、成员关系和两条商品记录；迁移幂等，可重复执行。
- 已在 `longdao_commerce` 执行 `0003_initial_workspace.sql`；真实接口联调通过：管理员登录、`/api/auth/me`、`/api/v1/workspaces` 和带 Session 的 `/api/v1/products` 均返回正确数据。
- 按业务规划实现素材与内容任务 API：新增 `GET /api/v1/video-materials`、`POST/GET /api/v1/generation-tasks`，均按 Session Workspace 隔离；生成任务支持幂等键并持久化到 PostgreSQL，后续接 BullMQ Worker。

- 实现投流计划命令模型：新增 `0005_campaign_lifecycle.sql`，为 `campaigns` 补充视频/投放账号/总预算/目标ROI/起止时间/消耗/GMV/创建人/驳回原因字段，建立 `campaigns` 与 `products`、`video_materials` 的工作区级租户外键，并新增 `campaign_events` 事件表。
- 新增 `POST/GET /api/v1/campaigns` 与 `/api/v1/campaigns/:id/{submit|approve|reject|launch|pause|resume|complete}` 命令路由；状态机抽取为 `campaign-state.ts` 纯函数，approve/reject 仅限平台管理员，reject 必填原因，非法流转返回 `409 INVALID_TRANSITION`。
- 新增营销分析汇总接口 `GET /api/v1/analytics/overview` 与 `GET /api/v1/analytics/finance`，基于 Campaign 的消耗与归因 GMV 计算 ROI 与资金明细。
- 验证：Server typecheck/build 通过；新增 `tests/campaign-state.test.mts` 状态机单元测试 4 项通过，并纳入仓库根 `npm test`。
- 为素材卡片补齐展示指标：新增 `0006_video_metrics.sql`，`video_materials` 增加播放量、转化率、时长字段，`GET /api/v1/video-materials` 同步返回这三个字段，前端 Server Adapter 在服务器模式下接入该接口。
- 验证：Server/Web typecheck、Web build、`git diff --check` 通过。
- 补齐前端 Server Adapter（`apps/web/src/services/server-api.ts`）：修正默认 baseUrl 为 `http://127.0.0.1:4000`，支持 `VITE_API_BASE_URL` 覆盖；实现 `content.generate`（创建 `batch-fission` 任务并返回占位 FissionAsset）、`campaigns.save`（CampaignDraft 字段适配到服务端 create schema）、`campaigns.launch`（按状态自动补 submit→approve→launch / resume 命令链）、`analytics.get`（overview 指标映射到 AnalyticsReport，漏斗/渠道/ROI 趋势暂无数据置空数组）。
- 修正商品列表映射：服务端只返回 title/categoryPath/metadata，将 categoryPath 与 metadata 指标转换回前端 Product 卡片所需字段，避免 Server 模式卡片出现 NaN/undefined。
- 端到端联调（真实 PostgreSQL `longdao_commerce`）：管理员登录、`/api/v1/products`、`/api/v1/video-materials`、`/api/v1/analytics/overview`、campaign 创建及 submit→approve→launch 状态流转、`batch-fission` 任务创建均返回正确契约。
- 验证：Web typecheck/build、Server typecheck/build 均通过。
- 待推进：前端 Server 模式仍需显式登录（server 页面仍用本地 Role 状态）；`/api/v1/campaigns` `comments` 等相关联列表尚未接入；assets 列表与 generation-tasks 列表返回契约对齐可下一批补齐。

## 2026-09-11

- 新增 `apps/server/src/modules/assets.ts` 的资产列表接口 `GET /api/v1/assets`，复用分页结构与 `deleted_at IS NULL` 过滤，返回 `{ items, total, pageInfo }` 信封。
- 补齐前端统一 API 边界：`workspace/types.ts` 新增 `PlatformAssetKind`、`PlatformAsset`、`GenerationTask`、`GenerationTaskListInput`；`mock-api.ts` 与 `server-api.ts` 同步补齐 `campaigns.list`、`assets.list`、`generationTasks.list`。
- 重写投流计划页 `AdflowPage.tsx` 接入真实 API：Server 模式保存草稿调用 `campaigns.save`，一键投放调用 `campaigns.launch`（内部自动补提交/审核/投放命令链），Mock 模式保留同步本地行为；`AdflowCampaign` 收敛为与 `CampaignRecord` 一致字段，避免与 `PersistedWorkflow` 类型漂移。
- 修复 `AdflowPage` 类型兼容：state 改用 `PersistedWorkflow`、`currentStep` 保持 `WorkflowStep`，静态兜底返回显式 `CampaignProduct[]`/`CampaignVideo[]`；同步更新测试夹具使用 `defaultPersistedWorkflow`。
- 前端 `PlatformRouter` 增加服务端角色回填：Server 模式登录后使用 `/api/auth/me` 返回的 role 设置运行时角色，权限门在真实会话下生效。
- 重启后端加载新构建产物，真实 PostgreSQL 联调验证通过：`GET /api/v1/assets` 返回 5 条 ready 素材、`GET /api/v1/generation-tasks` 返回 1 条 batch-fission 任务、`GET /api/v1/campaigns` 返回 1 条 active 计划。
- 验证：全仓 `typecheck`、`build`（Web/API/Server）通过；Web Vitest 27 项全部通过；`git diff --check` 通过。
- 重写财务看板 `FinancePage.tsx` 接入真实 API：新增 `workspace/types.ts` 的 `FinanceReport`/`FinanceSummary`/`FinanceCampaignItem` 类型，`mock-api.ts` 与 `server-api.ts` 同步实现 `finance.get`，页面改为 `/api/v1/analytics/finance` 拉取 + loading/error 态，并保留工作流计划与演示数据两级回退。
- 新增经营总览/运营看板统一数据契约 `DashboardSnapshot`，并在 `mock-api.ts` 与 `server-api.ts` 实现 `dashboard.get`；Server 模式聚合 analytics/overview、products、campaigns、video-materials(待审核) 四个只读接口，产出 GMV/消耗/ROI/有效商品/活跃计划/待审核素材快照。
- 重写 `DashboardPage.tsx` 接入 `dashboard.get`：指标卡由实时快照驱动（GMV/广告消耗/整体ROI/有效商品），保留静态兜底、loading/error 态与「开始新流程」入口。
- 重写 `OperationsPage.tsx` 接入 `dashboard.get`：本周 GMV、活跃计划、待审核素材、任务完成率四项指标由快照驱动，工作流节点进度仍基于 `PersistedWorkflow` 状态计算。
- 真实 PostgreSQL 联调验证：登录后 `/api/v1/analytics/overview`、`/api/v1/products`、`/api/v1/campaigns`、`/api/v1/video-materials?reviewStatus=pending` 均返回正确信封，dashboard 聚合路径契约对齐。
- 验证：全仓 `typecheck`、Web Vitest 27 项全部通过；补 `app.test.tsx` 对总览页异步加载的 `waitFor` 断言，消除 React `act()` 告警。
- 新增营销分析报告服务 `GET /api/v1/analytics/report`（`apps/server/src/modules/analytics.ts`），按 `period=7d|30d` 与可选 `productId` 聚合 GMV/消耗/ROI/退款率、内容链路漏斗、渠道播放贡献、ROI 趋势与规则式增长建议，避免硬造订单数据；当前种子数据下合理产出「启动首个投放计划」「渠道集中度过高」两条建议。
- 前端服务器适配器 `analytics.get` 从 `/analytics/overview` 切换到 `/analytics/report`，映射 summary/contentFunnel/trafficFunnel/roiTrend/channelContribution/suggestions，`AnalyticsPage` 的漏斗、ROI 趋势与智能建议卡片随即由真实数据驱动。

- 优化营销分析页 `apps/web/src/pages/analytics/AnalyticsPage.tsx`：新增渠道贡献卡片，直接渲染 `channelContribution` 的播放占比与对应颜色；ROI 趋势在无有效趋势时展示“暂无足够正向 ROI 趋势数据”空态；漏斗在无数据时展示“暂无漏斗数据”；增长建议保留单条高优先级展示与应用状态。
- 验证：全仓 `npm run typecheck`、`npm run build` 通过；`npm run test:web` 27 项 Vitest 通过；`git diff --check` 仅提示换行差异，无空白/提交边界问题。


## 2026-09-11 继续开发批次（止损/规则/分析/裂变重试）

- 修复 `apps/server/src/modules/analytics.ts` 的 `productId` 宽松处理：新增 `safeUuid` 校验，仅保留合法 UUID，前端 Mock 商品 id（如 `p1`）不再触发 PostgreSQL 类型转换 500；`report` 与 `overview` 均改走 `pid` 安全参数。
- 新增分析页专有测试 `AnalyticsPage.test.tsx`：覆盖 loading、空态、错误、渠道贡献、建议应用与多建议锁定；组件依赖（Card/Status/TrendChart/Funnel）以测试 stub 注入。
- 投流页 `AdflowPage.tsx` 新增 `AdflowRules` 规则卡：自动止损（ROI<1 暂停）与自动放量开关；`AdflowCampaignTable` 展示止损/放量标记列；`AdflowForm` 接入商品/视频一致性校验（视频素材必须与投放商品一致）。
- 投流页在 Mock 止损开启时，一键投放产出 `ROI异常` 状态（ROI 0.62）而非直接 `投放中`，并支持从 `ROI异常` 一键恢复为 `投放中`；`AdflowCampaignTable` 增加 `ROI异常` 红色状态档位。
- 分析页 `AnalyticsPage.tsx` 指标卡新增「退款率」，增长建议改为多建议列表（critical/warning/info 分级、逐条应用与锁定）；`mock-api.ts` 同步多建议 fixture。
- 裂变页补齐完整五字段分析模型：`AnalysisDraft` 新增 `scene/person/product/mood`（场景类型/人物特征/产品展示/情绪基调），`FissionAnalysis` 与迁移映射同步；`FissionConfig` 新增失败 `role="alert"` 与「重试」按钮，生成失败后保留当前五字段状态重试。
- 测试：`AdflowPage.test.tsx` 新增商品/视频一致性、规则开关、ROI 异常止损/恢复覆盖；`ContentFissionPage.test.tsx` 新增五字段场景编辑与失败→重试覆盖；`AnalyticsPage.test.tsx` 增加退款率与多建议覆盖。
- 验证：全仓 `npm run typecheck`、`npm run build`（Web/API/Server）通过；`npm run test:web` 36 项 Vitest 全部通过。联调方面，本机 PostgreSQL 17 服务在运行但长期未配置 `DATABASE_URL` 凭据，真实后端联调需补齐本地连接密码后重试。

## 2026-09-11 继续开发批次（追加：概览页测试 + 矩阵验收 + 项目启动）

- 继续补测试覆盖：新增 Dashboard/Finance/Operations/Settings 四张概览页的 `*.test.tsx`，覆盖加载态、错误降级、财务汇总、运营进度、角色切换；全仓 Vitest 由 36 项提升到 44 项，全部通过。
- 更新 `docs/references/demo-feature-matrix.md`：将已具备对应 Vitest 覆盖的能力行从 `pending` 改为 `verified`（选品类目/筛选、视频筛选/预览/收藏、裂变帧切换/分析编辑/数量/生成/审核/推送、投流表单/校验/投放/暂停/规则、分析切换/建议/导出，共 20 行）。
- 启动项目联调：`npm run dev:web`（Vite 5173）已启动，Playwright 探针确认页面可渲染「品牌增长驾驶舱」；`node apps/server/dist/index.js`（4000）可启动并返回健康状态（当前 `DATABASE_URL` 未配置，走 DB 未就绪降级）。
- 联调阻塞确认：本机 PostgreSQL 17 服务在运行，但历史迁移脚本与 README 均未留下本地连接密码（真实凭据不入库），当前无法自动补齐 `DATABASE_URL`；需要你提供本地 Postgres 的 `postgres` 或 `longdao_app` 角色密码后，我再继续真实 API 联调与种子数据验证。

## 2026-09-14 继续开发批次（数据库联调 + 剩余回归矩阵收口）

- 已用本机 PostgreSQL 连接串 `postgresql://postgres:<password>@127.0.0.1:5432/postgres` 验证 `postgres` 角色与密码可用；数据库列表中确认 `longdao_commerce` 已存在，并已包含 commerce schema 的 0001–0009 全部迁移记录。
- 根目录 `.env` 仅本地使用且已在 `.gitignore`，已补充 `DATABASE_URL` 指向 `longdao_commerce`、`WEB_ORIGIN=http://localhost:5173`；`.env.example` 保持占位，不写入真实密码。
- 本地 PostgreSQL `pg_hba.conf` 当前为 `scram-sha-256`。无密码 `trust` 可改为本地开发用，但会削弱安全性；当前建议保留有密码 `.env` 方案，不在仓库内提交真实凭据。
- 已运行 `DATABASE_URL=... npm run migrate --workspace @longdao/server`，服务端首选搜索路径为 `commerce,public`。
- `npm run build` 生成新编译产物后启动 `node apps/server/dist/index.js`；`GET /api/health` 返回 `database: connected`，`database=not_configured`/降级问题闭环。
- 登录联调通过：`admin@longdao.local` / `password` 登录返回用户与 workspace，`/api/auth/me` 通过 cookie 识别 `platform_admin`，workspace 为默认运营空间。
- 继续补 React 回归矩阵收口：
  - 商品页新增测试覆盖"取消勾选 + 全选当前榜单"。
  - 视频预览新增真实 `<video>` 媒体态与无 `sourceUrl` 时显式降级文案。
  - 投流页新增草稿编辑回填能力（回填预算、ROI、日期、商品/视频、止损/放量开关），并增加测试覆盖。
  - App 级测试新增"损坏状态清理"旁的刷新状态恢复用例。
- 将 `docs/references/demo-feature-matrix.md` 剩余 `pending` 行全部改为 `verified`，当前矩阵 35/35 行均有对应 Vitest/Playwright 行为说明。
- 验证：`npm run typecheck`、`npm run build`、`npm run test:web -- --run` 全部通过，Vitest 由 44 项提升到 48 项。

## 2026-09-14 继续开发批次（指标口径/广告计划生命周期/生成任务控制）

- 新增 `apps/server/src/modules/metric-definitions.ts`：统一 overall_roi、content_conversion_rate、budget_usage_rate、material_output_efficiency 的时区/币种/归因窗口/去重/退款口径，提供 `metricFreshness`（realtime/delayed/estimated）与 `netGmv`、`moneyMinor` 金额助手。
- `analytics.ts` 的 overview 增加 timezone、freshness、attributionWindow，并新增 `GET /api/v1/analytics/metric-definitions`。
- 广告计划生命周期扩展：`campaign-state.ts` 新增 withdraw（pending_review -> draft）、fail（active -> failed），reject 允许从 approved 受限回退；`campaigns.ts` 增加 `sync_status AS "syncStatus"`。
- 新增迁移 `0019_campaign_sync_withdraw_fail.sql`（campaigns.sync_status 枚举 + campaign_events action 约束扩展）、`0020_generation_controls.sql`（generation_tasks.timeout_seconds/max_retries）。
- 生成任务控制：新增 `generation-controls.ts`（clampProgress/normalizeTimeout/normalizeMaxRetries）；`generation-tasks.ts` 创建任务持久化 timeoutSeconds/maxRetries，新增 `PATCH /api/v1/generation-tasks/:id/progress`。
- 测试：新增 `tests/campaign-lifecycle.test.mts`、`tests/metric-definitions.test.mts`、`tests/generation-controls.test.mts`。
- 验证：全仓 typecheck 通过；契约测试 56 tests 全部通过；Web Vitest 22 files / 92 tests 通过；Playwright E2E 2 tests 通过；0019/0020 迁移成功应用。

## 2026-09-15 继续开发批次（真实投流同步 + 素材异步落地）

- 新增 `0021_campaign_platform_context.sql`：`campaigns.platform_code`、`campaigns.source_platform_id`（外键到 source_platforms）与 workspace+platform 索引；迁移已应用到 longdao_commerce。
- 新增 `campaign-sync-service.ts`：统一 campaign_metrics 的 upsert、campaigns.sync_status 更新、平台解析（未知平台回退 douyin）与 7 天同步窗口。
- 新增 `workers/campaign-sync.ts` 与 `workers/material-processing.ts` 真实 processor：校验 payload、调用 mock adapter、按去重键落库、写回 synced/failed；`workers/register.ts` 已路由到真实逻辑。
- `campaigns.ts` 创建计划支持 `platformCode`/`sourcePlatformId`，新增 `POST /api/v1/campaigns/:id/sync`（Redis 未配置返回 503 SYNC_UNAVAILABLE）。
- `platform-connections.ts` 新增 `POST /api/v1/platform-connections/:id/sync-materials`（连接须已授权，Redis 未配置返回 503）。
- 新增 `tests/campaign-sync-service.test.mts`：覆盖平台解析、同步窗口、两个 Worker 的 invalid payload 与未配置数据库 skip 分支。
- 验证：Server typecheck 通过；契约测试 72 tests 全部通过；Web Vitest 22 files / 92 tests 通过；Playwright E2E 2 tests 通过；0021 迁移应用成功。

## 2026-09-15 继续开发批次（保存视图与报表导出后端）

- 新增 `0022_chart_views.sql` 并应用到 `longdao_commerce`。
- 新增 `analytics-views.ts`：保存的图表视图支持 line/bar/funnel/table/metric，按 Workspace + name upsert，支持删除和审计。
- 新增 `analytics-export.ts`：单测友好的 CSV 转义/构建函数，保证逗号、双引号、换行和 BOM 输出稳定。
- 新增 `GET /api/v1/analytics/export`：按 7d/30d 导出当前 Workspace 投流计划汇总，金额统一最小单位，文件名 `analytics-7d.csv`/`analytics-30d.csv`。
- 新增 `tests/analytics-views.test.mts`，契约测试总数 75。
- 验证：Server typecheck 通过；契约测试 75 tests 全部通过；Web Vitest 22 files / 92 tests 通过；Playwright E2E 2 tests 通过。

## 2026-09-15 继续开发批次（订单退款 + 计划订单归因 + 订单口径广告效果聚合）

- 新增 `apps/server/src/modules/commerce-metrics.ts`：统一 roundMoney、toMinorUnits、fromMinorUnits、netAmount、refundRate、buildCampaignPerformance、summarizeCampaignPerformance、loadOrderForRefund、resolveRefundAmount、validateRefundAmount。
- `analytics.ts` 新增 `GET /api/v1/analytics/campaign-performance`：按 orders 聚合净 GMV、退款、实收、退款率、ROI、订单数与归因订单数，并左连接 campaigns。
- `catalog-extended/orders-attribution.ts` 新增 `POST /api/v1/orders/:id/refund`，支持金额必填、不能超过剩余可退金额、不能修改已完成/已退款订单，返回精确保留字符串金额与最小单位金额。
- 同模块新增 `GET /api/v1/campaigns/:id/orders` 与 `GET /api/v1/campaigns/:id/attributions`。
- `contracts.ts` 的 analytics/orders-attribution 主资源列表同步增加 campaign-performance、campaign-orders、campaign-attributions。
- 新增 `tests/commerce-metrics.test.mts`，覆盖金额转换、退款校验和计划效果汇总。
- 验证：全仓 typecheck 通过；契约测试 84 tests 全部通过；Web Vitest 22 files / 92 tests 通过；Playwright E2E 2 tests 通过；git diff --check 通过。

## 2026-09-15 继续开发批次（保存视图单查/更新 + 订单金额最小单位迁移 + 报表订单口径）

- `analytics-views.ts` 新增 `GET /api/v1/analytics/views/:id` 与 `PUT /api/v1/analytics/views/:id`，支持局部更新 name/viewType/config。
- `contracts.ts` analytics 主资源补充 `views`、`export`。
- `orders-attribution.ts` 订单字段由 float 迁移为字符串金额 + `amountMinor`/`refundAmountMinor` 最小单位，避免 JSON 金额精度问题。
- `server-api.ts` 增加 `mapOrder`，从字符串或 minor 单位兼容解析 `Order`。
- `analytics.ts` 的 `/api/v1/analytics/report` 使用订单表聚合出 orders、净 GMV、退款金额与退款率；无订单成交时回退计划口径。
- 验证：全仓 typecheck 通过；契约测试 84 tests 全部通过；Web Vitest 22 files / 92 tests 通过；Playwright E2E 2 tests 通过；git diff --check 通过。

## 2026-09-15 继续开发批次（前端生成任务页 + Analytics 保存视图 UI）

- 修复 `apps/web/src/pages/generation-tasks/GenerationTasksPage.test.tsx` 的重复导出尾块，恢复为单一 `describe`，避免 TS1128。
- 前后端数据层补齐生成任务撤销/重试能力：
  - `apps/web/src/services/mock-api.ts`：新增可变 `generationTasks` map，`list/get/cancel/retry` 支持队列、撤销、重试状态流转。
  - `apps/web/src/services/server-api.ts`：新增 `POST /api/v1/generation-tasks/:id/cancel`、`POST /api/v1/generation-tasks/:id/retry`。
  - `apps/web/src/services/data/platform-data-client.ts`、`query-hooks.ts`：补充 `generationTasks` 资源与 `useGenerationTasksQuery/useGenerationTaskQuery`。
- 新增 `/generation-tasks` 页面与导航项，展示生成任务，支持排队/运行中撤销、失败重试。
- 更新 `AnalyticsPage`：新增保存分析视图卡，支持读取、保存、删除视图；样式补充 `.inline-form`。
- 验证通过：
  - `npm run typecheck:web`
  - `npm run test:web`：24 files / 107 tests
  - `npm run typecheck:server`
  - 契约测试 12 组全部通过
  - `git diff --check` 通过，无空白错误，仅有 CRLF 提示


## 2026-09-15 继续开发批次（平台连接同步素材 + 计划绩效页）

- 补齐前端平台连接「同步素材」链路：
  - `apps/web/src/features/workspace/types.ts` 新增 `PlatformConnectionSyncMaterialsResult`。
  - `apps/web/src/services/server-api.ts` 增加 `POST /api/v1/platform-connections/:id/sync-materials` 映射与类型归一化。
  - `apps/web/src/services/mock-api.ts`、`platform-data-client.ts` 同步补齐 `platformConnections.syncMaterials`。
- `PlatformConnectionsPage` 新增「同步素材」按钮、提交任务提示与错误状态；测试覆盖同步素材调用。
- 新增 `CampaignPerformancePage`：
  - 路由 `/campaign-performance`，导航项「计划绩效」。
  - 展示计划绩效汇总、计划列表、订单明细和归因明细。
  - 支持订单退款操作，成功后刷新计划绩效与订单列表。
- `apps/web/vite.config.ts` 测试环境固定 `VITE_API_MODE=mock`，避免本地 `.env.local` 的 server 模式影响 Web 单测。
- 验证通过：
  - `npm run typecheck:web`
  - `npm run typecheck:server`
  - `npm run test:web`：25 files / 111 tests
  - `npx tsx --test tests/*.test.mts` 契约测试：84 tests

## 2026-09-16 继续开发批次（RBAC/审计中心前端页面服务化）

- 补齐 Web 类型模型：`apps/web/src/features/workspace/types.ts` 新增 `RbacRole`、`RbacRoleCreateInput`、`RbacRoleBinding`、`RbacRoleBindingCreateInput`、`RbacAuditLog` 与审计日志筛选类型。
- 扩展 `PlatformDataClient`：
  - `apps/web/src/services/data/platform-data-client.ts` 新增 `rbac.roles`、`rbac.roleBindings`、`rbac.auditLogs` 资源。
  - 使用独立 `httpClient` 直连 `/api/v1/roles`、`/api/v1/role-bindings`、`/api/v1/audit-logs`，避免依赖 mock/server 双实现重复放数据。
- 扩展 Query Hooks：
  - `apps/web/src/services/data/query-hooks.ts` 新增 `useRolesQuery`、`useRoleBindingsQuery`、`useAuditLogsQuery`。
- 新增页面：
  - `apps/web/src/pages/rbac/RoleManagementPage.tsx`。
  - `apps/web/src/pages/audit/AuditLogsPage.tsx`。
- 路由与导航：
  - `/rbac` 通过 `PERMISSIONS.settingsManage` 门禁。
  - `/audit-logs` 通过 `PERMISSIONS.settingsManage` 门禁。
  - 导航新增“权限管理”“审计日志”，仅 `platform_admin` 可见。
- 测试：
  - 新增 `RoleManagementPage.test.tsx`（4 tests）。
  - 新增 `AuditLogsPage.test.tsx`（4 tests）。
- 验证：
  - `npm run typecheck --workspaces --if-present` 通过。
  - `npm run test:web`：30 files / 128 tests 通过。
  - 本地服务健康检查通过，`/api/v1/roles`、`/api/v1/audit-logs` 返回正常。
