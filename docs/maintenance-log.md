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
- 登录联调通过：`admin@longdao.local` / `admin123` 登录返回用户与 workspace，`/api/auth/me` 通过 cookie 识别 `platform_admin`，workspace 为默认运营空间。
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


## 2026-09-16 继续开发批次（工作流中心、审核成本、资源中心运营页）

- 扩展工作流数据层：
  - `apps/web/src/services/mock-api.ts`、`server-api.ts`、`platform-data-client.ts`、`query-hooks.ts` 补齐 workflows get/start/completeStep/failStep/skipStep。
  - `apps/web/src/pages/workflow-center/WorkflowCenterPage.tsx` 新增工作流详情、步骤状态和执行操作，支持启动、完成、跳过、失败当前步骤。
- 新增/增强运营中心前端页面：
  - `resource-center`：类目、渠道、达人、订单、预算统一查看。
  - 订单资源新增「全额退款」操作，调用 `client.orders.refund` 后刷新订单列表。
  - `review-center`：保留待审核队列与 AI 成本汇总。
- 路由与导航已补齐 `/workflow-center`、`/review-center`、`/resource-center`。
- 测试：
  - 更新 `WorkflowCenterPage.test.tsx`（3 tests）。
  - 更新 `ResourceCenterPage.test.tsx`（3 tests）。
- 验证：
  - `npm run typecheck:web` 通过。
  - `npm run typecheck:server` 通过。
  - `npm run test:web`：30 files / 130 tests 通过。
  - 根目录契约测试 84 tests 通过。
  - `git diff --check` 通过，仅有 CRLF 提示。

## 2026-09-16 继续开发批次（审核中心待审核队列与操作）

- 数据模型补充：`apps/web/src/features/workspace/types.ts` 为 `VideoFilters`、`VideoMaterial` 增加 `reviewStatus`。
- 服务层补齐审核队列操作：
  - `apps/web/src/services/mock-api.ts`：`MockApi.reviews` 增加 `listVideos/approveVideo/rejectVideo/listCampaigns/approveCampaign/rejectCampaign`，mock 队列支持状态流转。
  - `apps/web/src/services/server-api.ts`：`createServerApi` 的 `reviews` 增加对应实现，复用 `/api/v1/video-materials?reviewStatus=pending`、`/api/v1/campaigns` 与 approve/reject 接口。
  - `apps/web/src/services/data/platform-data-client.ts`、`query-hooks.ts`：补齐 `reviewVideos`、`reviewCampaigns` 查询键与 hooks。
- 页面增强：`ReviewCenterPage` 现在展示待审核视频素材、待审核投流计划与 AI 成本汇总；平台管理员可执行通过/驳回，驳回原因通过 `window.prompt` 输入。
- 测试：更新 `ReviewCenterPage.test.tsx`，覆盖待审核队列与空状态。
- 验证：
  - `npm run typecheck:web` 通过。
  - `npm run typecheck:server` 通过。
  - `npm run test:web`：30 files / 130 tests 通过。
  - `git diff --check` 已执行，工作区仍有既有 CRLF 提示。
## 2026-09-16 继续开发批次（工作空间切换前端）

- 数据模型：`apps/web/src/features/workspace/types.ts` 新增 `WorkspaceSummary`。
- 数据层：
  - `apps/web/src/services/mock-api.ts`：新增 `MockApi.workspaces.list/select`。
  - `apps/web/src/services/server-api.ts`：新增 `/api/v1/workspaces` 列表与 `/api/v1/workspaces/:id/select` 映射。
  - `apps/web/src/services/data/platform-data-client.ts`：新增 `workspaces` 资源。
  - `apps/web/src/services/data/query-hooks.ts`：新增 `useWorkspacesQuery` 与 `dataQueryKeys.workspaces`。
- 页面与导航：
  - 新增 `apps/web/src/pages/workspace-switcher/WorkspaceSwitcherPage.tsx`。
  - 新增 `/workspaces` 路由与“工作空间”导航项。
- 测试：
  - 新增 `WorkspaceSwitcherPage.test.tsx`，覆盖空间列表、切换操作与空状态。
- 验证：
  - `npm run typecheck:web` 通过。
  - `npm run typecheck:server` 通过。
  - `npm run test:web`：31 files / 132 tests 通过。
  - `npx tsx --test tests/*.test.mts`：92 tests 通过。
  - `git diff --check` 通过，仅有 CRLF 提示。

## 2026-09-16 继续开发批次（工作空间切换全局联动）

- `WorkspaceSwitcherPage` 接入 `useGlobalStore`：
  - 初次加载工作空间列表时，写入默认/当前工作空间。
  - 切换成功后更新 `currentWorkspace`，并整体 invalidate `platform-data` 查询，触发各页面数据按当前工作空间刷新。
- `AppShell` 侧边栏当前空间展示改为读取 `global-store.currentWorkspace.name`，不再写死“龙道数据集团”。
- 测试：
  - 更新 `WorkspaceSwitcherPage.test.tsx`，验证切换后全局 store 的 `currentWorkspace` 更新。
  - 处理多个同名文本节点导致的断言问题。
- 验证：
  - `npm run typecheck:web` 通过。
  - `npm run typecheck:server` 通过。
  - `npm run test:web`：31 files / 132 tests 通过。
  - `npx tsx --test tests/*.test.mts`：92 tests 通过。
  - `git diff --check` 通过，仅有 CRLF 提示。

## 2026-09-16 继续开发批次（工作空间上下文增强）

- `ServerApiOptions` 新增 `getWorkspaceId`，`createServerApi.request()` 在存在当前工作空间 id 时注入 `x-workspace-id` 请求头。
- `platform-data-client` 在 server mode 创建 API 时从全局 Zustand 读取 `currentWorkspace.id` 作为 workspace id。
- `WorkspaceSwitcherPage` 切换成功后设置 `workspaceDataRefreshing`，刷新完成后复位；`global-store` 新增该状态与 setter。
- `AppShell` 顶栏在数据同步期间显示“当前空间数据同步中”，移除对 `useIsFetching` 的依赖，避免无 QueryClient 场景测试崩溃。
- 测试：`server-api.test.ts` 新增有/无 workspace id 时的请求头断言。
- 验证：
  - `npm run typecheck:web` 通过。
  - `npm run typecheck:server` 通过。
  - `npm run test:web`：31 files / 134 tests 通过。
  - `npx tsx --test tests/*.test.mts`：92 tests 通过。
  - `git diff --check` 通过，仅有 CRLF 提示。

## 2026-09-16 并行开发第二十二批完成（本地 PostgreSQL 环境闭环 + 会话恢复 + RBAC 数据层统一）

- 本地 PostgreSQL 环境闭环：
  - 新增 `apps/server/src/infrastructure/load-env.ts`，用 Node 22 `process.loadEnvFile` 静默加载仓库根 `.env`，仅补充缺失环境变量、不覆盖已存在值。
  - 在 `apps/server/src/index.ts`、`apps/server/src/migrations/run.ts`、`apps/server/src/migrations/seed-local.ts` 顶部调用 `loadRootEnv()`，服务启动、迁移、本地种子均自动读取根 `.env` 的 `DATABASE_URL` 等配置。
  - 未新增 npm 依赖。
- 工作空间会话恢复：
  - 新增 `apps/web/src/services/data/workspace-session-sync.tsx`，在 `AppProviders` 中作为 `PlatformDataProvider` 子节点渲染，返回 null，不产生 UI 且不影响仅渲染 `PlatformDataProvider` 的页面测试。
  - server 模式且认证通过时调用 `client.workspaces.list()`，优先恢复 `session.workspaceId`，否则使用第一个工作空间；仅当全局 store 无 `currentWorkspace` 时写入，并同步恢复 `session.role`。
- RBAC 数据层统一：
  - `apps/web/src/services/mock-api.ts` 新增 `rbac.roles/roleBindings/auditLogs` 及 mock 数据与审计日志分页。
  - `apps/web/src/services/server-api.ts` 新增 `rbac`，映射 `/api/v1/roles`、`/api/v1/role-bindings`、`/api/v1/audit-logs`。
  - `apps/web/src/services/data/platform-data-client.ts` 的 RBAC 访问统一改为 `api.rbac.*`，移除运行时 `createHttpClient` 使用，保留 `httpClient` 选项仅作类型兼容。
- 验证：
  - `npm run typecheck:web` 通过。
  - `npm run typecheck:server` 通过。
  - `npm run test:web`：31 files / 134 tests 通过。
  - `git diff --check` 待复核，既有 CRLF 提示不影响提交。

## 2026-09-16 并行开发第二十三批完成（组织/品牌授权后端 + server-mode 查询参数映射 + 本地 PostgreSQL 快启）

- 组织/品牌授权后端：
  - 新增 `apps/server/migrations/postgres/0024_brand_access_grants.sql`。
  - 新增 `apps/server/src/modules/organizations/index.ts`，并在 `apps/server/src/app.ts` 注册组织模块。
  - 实现 `GET /api/v1/brand-access-grants`、`POST /api/v1/brand-access-grants`、`POST /api/v1/brand-access-grants/:id/revoke`。
  - 增加授权、审计、重叠校验、权限约束等后端逻辑。
- server-mode 前端真实查询参数映射：
  - `apps/web/src/services/server-api.ts` 新增 `toQueryString`，跳过 mock options 和默认占位值。
  - products/videos/campaigns/generationTasks/prompts/analytics views/platformConnections 等列表请求在 server mode 携带真实 query。
  - 更新 `apps/web/src/services/server-api.test.ts`，增加捕获 URL 测试，确认 mock options 不传入后端。
- 本地 PostgreSQL 无密码/连接准备流程：
  - 新增 `scripts/ensure-local-postgres.mjs`。
  - 新增 `docs/local-postgres-quickstart.md`。
  - `package.json` 增加 `db:ensure-local`、`db:migrate:server`、`db:seed:server`。
  - 脚本只检测连接和给出无密码本地开发建议，不修改认证。
- 验证：
  - `npm run typecheck:web` 通过。
  - `npm run typecheck:server` 通过。
  - `npm run test:web`：31 files / 137 tests 通过。
  - `npx tsx --test tests/*.test.mts`：92 tests 通过。

## 2026-09-16 并行开发第二十四批完成（品牌目录前端 + 素材资产生命周期前端接入）

- 品牌目录前端：
  - 新增 `PlatformAssetUploadInput / PlatformAssetUploadUrl / PlatformAssetStatusInput`（brands 相关类型已在上一批完成）。
  - `BrandsPage.tsx` 支持品牌查询与创建，接入 `brands.list / brands.create`。
  - `router.tsx` 增加 `/brands` 路由，`navigation.ts` 增加“品牌目录”入口。
  - 新增 `BrandsPage.test.tsx`（3 tests）。
- 素材资产生命周期前端：
  - `MockApi` / `ServerApi` / `PlatformDataClient` 统一补齐 `assets.uploadUrl` 与 `assets.updateStatus`，映射 `POST /api/v1/assets/upload-url` 与 `PATCH /api/v1/assets/:id/status`。
  - `ResourceCenterPage` 素材资产 tab 新增“申请上传授权”表单与“标记可用/标记失败”行内操作，并在成功后失效刷新 assets 查询。
  - 修复 `mock-api` 中 uploadUrl/updateStatus 误把业务入参当 mock options 传给的类型错误。
  - `ResourceCenterPage.test.tsx` 增加上传授权与状态更新测试（5 tests）。
  - `server-api.test.ts` 增加 asset upload-url / status 请求断言（22 tests）。
- 验证：
  - `npm run typecheck:web` 通过。
  - `npm run typecheck:server` 通过。
  - `npm run test:web`（apps/web）：34 files / 153 tests 通过。
  - `npx tsx --test tests/organization-membership.test.mts`：12 tests 通过。
  - `git diff --check` 待复核，既有 CRLF 提示不影响提交。

## 2026-09-17 并行开发第二十五批完成（核心业务真实现继续推进）

- 修复并确认服务端生成 worker 完整可编译：
  - 排查 `apps/server/src/workers/generation.ts` 半编辑风险，确认无残留 `persistFissionOutputs` 或非法片段。
  - 服务端 `npm run typecheck:server` 通过。
- 内容裂变任务真实落库：
  - `batch-fission` 任务成功后，在 `generation_tasks` 后置事务中按 `parameters.count` 创建多个 `assets`（ready）。
  - 每个资产创建 `video_materials`（review_status=pending），关联任务 `productId` 或 `videoId` 对应商品。
  - 写 `generation_versions`，记录 provider/model/prompt_version、input_asset_ids、output_asset_ids、parameters、cost。
  - 更新首个生成资产的 `generation_tasks.output_asset_id`，使裂变任务结果可被后期素材审核和投流使用。
- 智能投流页面真实计划列表：
  - AdflowPage 在 server 模式启动时调用 `apiClient.campaigns.list({ page: 1, pageSize: 50 })`。
  - 将后端 campaign summary 映射为页面 `AdflowCampaign`，支持真实草稿/待投放/投放中/暂停等状态显示。
  - 保留本地草稿作为服务端拉取失败时的兜底。
- API 类型增强：
  - `MockApi.campaigns.list` 签名增加 `status/page/pageSize` 查询选项，统一 mock/server 调用边界。
- 验证：
  - `npm run typecheck:server` 通过。
  - `npm run typecheck --workspace @longdao/web` 通过。
- 短视频素材后端排序/时长真实过滤：
  - `video-materials` 列表接口支持 `sort`（rank/views/conversion）和 `duration`（15秒以内/15-30秒/30-60秒/60秒以上）。
  - 前端 `server-api.videos.list` 映射 `duration` 查询参数。
  - 修正 `AdflowPage` 在 mock 测试环境不再异步申请广告账户导致测试不稳定；server 模式仍真实拉取。
- 验证补充：
  - `npm run typecheck:server` 通过。
  - `npm run typecheck --workspace @longdao/web` 通过。
  - `npm run test --workspace @longdao/web -- --run src/services/server-api.test.ts` 通过。


## 2026-09-17 并行开发第二十七批完成（核心流程真实联动增强）

- 全量 Web 测试回归：
  - `npm run test:web`：35 files / 156 tests 全部通过。
  - `npm run typecheck:server`、`npm run typecheck --workspace @longdao/web` 通过。
- 内容裂变异步任务轮询真实化：
  - `ContentFissionPage` 在 server 模式提交 `batch-fission` 后，对 `generationTasks.get` 做有上限轮询。
  - 成功时展示“裂变视频 N · 已完成”，失败时抛错，仍进行中时提示前往生成任务中心。
- 智能投流服务端计划刷新闭环：
  - `AdflowPage` 增加 `mapCampaignSummaries` 和 `refreshCampaigns`。
  - 首次进入 server 模式、保存草稿、投放、暂停/恢复后均重新拉取 `/api/v1/campaigns`，避免本地状态与服务端偏差。
  - 新增 `ready` 状态映射为“待投放”。
- 投流真实指标前端展示：
  - `CampaignSummary` 类型扩展 `spend/gmv/roi/targetRoi/startAt/endAt/accountId`。
  - `ServerApi.campaigns.list` 通过 `mapCampaign` 返回真实 `spend`、`roi`、`targetRoi`、`startAt/endAt/accountId`。
  - `AdflowPage` 服务端列表不再把 `spend/roi` 固定归零。
- 验证：
  - `npm run test:web`：35 files / 156 tests 通过。
  - `npm run test --workspace @longdao/web -- --run src/pages/adflow/AdflowPage.test.tsx src/pages/content-fission/ContentFissionPage.test.tsx src/pages/video-materials/VideoMaterialsPage.test.tsx src/pages/product-selection/ProductSelectionPage.test.tsx` 通过。
  - `npm run typecheck:server`、`npm run typecheck --workspace @longdao/web` 通过。

## 2026-09-17 并行开发第二十八批完成（核心闭环继续增强）

- 全量 Web 测试回归：
  - `npm run test:web`：35 files / 156 tests 通过。
  - `npm run typecheck --workspace @longdao/web` 通过。
  - `npm run typecheck:server` 通过。
- 智能投流候选素材服务化：
  - `AdflowPage` 在 server 模式加载 `/api/v1/video-materials?reviewStatus=approved`，将审核通过的短视频材料映射为投流可选项。
  - 服务器模式同时加载真实商品列表，不再只依赖静态 mock 商品。
  - 默认选中逻辑优先保留当前已选，其次匹配工作流中的 `selectedVideoIds/selectedProductIds`，最后使用首个服务端候选。
  - 活动商品和视频标题从服务端候选解析，避免新素材显示为“已选素材”。
- 内容裂变异步任务轮询增强：
  - `ContentFissionPage` 对 server 模式 `batch-fission` 生成任务从单次 `get` 改为上限 20 次轮询。
  - 更稳定地捕获 worker 中快速完成的真实生成任务。
- 真实闭环说明：
  - 内容裂变 worker 产出仍以 `review_status=pending` 进入 `video_materials`。
  - 审核中心通过后，再次进入智能投流页即可在 approved 候选素材中选择，形成“裂变 -> 审核 -> 投流”的可用链路。
- 本轮未新增阻塞项。


## 2026-09-17 并行开发第二十九批完成（投流候选与审核引导增强）

- 全量 Web 测试回归：
  - `npm run test:web`：35 files / 156 tests 全部通过。
  - `npm run typecheck:server`、`npm run typecheck --workspace @longdao/web` 通过。
- 智能投流服务器模式候选提示增强：
  - `AdflowPage` 新增 `candidateLoading` / `candidateLoaded` 状态。
  - 服务器模式加载审核通过素材时显示“正在加载可投放商品与审核通过素材...”。
  - 当服务端没有 `approved` 视频素材时，明确提示“暂无审核通过的视频素材，请先到审核中心通过裂变素材，再返回创建投流计划”，不再静默回退到模拟候选造成误导。
  - 服务器模式 `selectableVideos` 不再因为没有 approved 素材就回退到静态 `campaignVideos`。
- 投流表单空候选体验：
  - `AdflowForm` 商品/视频下拉在服务端候选为空时显示“暂无可投商品/暂无可投视频素材”，避免空 select 无提示。
- 审核中心通过素材去投流引导：
  - `ReviewCenterPage` 在 server 模式使用 `useVideoMaterialsQuery({ reviewStatus: 'approved' })` 加载已通过视频素材。
  - 审核中心新增“已通过视频素材”面板，展示最近 5 条 approved 素材，并提供“去投流选素材”入口。
  - 审核通过/驳回后除刷新审核队列外，同时失效 `platform-data/video-materials`，确保离开审核中心后智能投流可看到最新候选。
- 裂变成功后审核引导：
  - `ContentFissionPage` 在 server 模式裂变任务成功后设置 `pendingReview`。
  - `FissionResults` 新增“到审核中心通过素材后投流”按钮，引导真实链路：裂变生成 -> 素材审核 -> 智能投流。


## 2026-09-17 并行开发第三十批完成（投流闭环状态可读性增强）

- 全量 Web 测试回归：
  - `npm run test:web`：35 files / 156 tests 全部通过。
  - `npm run typecheck --workspace @longdao/web` 通过。
  - `npm run typecheck:server` 通过。
- 投流计划状态展示细化：
  - `apps/web/src/app/types.ts` 的 `CampaignStatus` 新增 `待审核`，持久化迁移同步识别。
  - `apps/web/src/services/server-api.ts` 的 `mapCampaignStatus` 将服务端 `pending_review` 映射为前端 `待审核`，`approved` 仍映射为 `待投放`。
  - `apps/web/src/pages/adflow/AdflowPage.tsx` 的 `campaignStatusFor` 区分 `pending_review` 与 `approved/ready`。
  - `apps/web/src/pages/adflow/AdflowCampaignTable.tsx` 新增待审核状态琥珀色，并显示“审核中，请到审核中心处理”；待投放状态继续提供“投放”操作。
- 审核中心新增“已通过投流计划”面板：`useCampaignsQuery` 加载服务端计划，过滤 `ready` 状态展示最近 5 条，并提供“去投流投放”入口；审核通过/驳回后同步失效 campaigns 查询。
- 闭环可读性提升：
  - 投流页现在能看出草稿、待审核、已通过待投放、投放中/暂停/结束等真实生命周期。
  - 审核中心操作后、投流页刷新后不会再把待审核计划误显示为可直接投放。
- 本轮未新增阻塞项。

## 2026-09-17 并行开发第三十一批完成（内容裂变真实生成闭环强化）

- 内容裂变任务中心真实化分批提交：
  - ContentFissionPage server 模式不再只用前端布尔切换表示分镜/商品视频。
  - FissionTasks 新增 storyboardLoading/videoLoading/error，提交期间显示 loading，并禁止重复点击。
- 服务端生成 worker 通用化落库：
  - pps/server/src/workers/generation.ts 使用 persistGenerationOutputs 统一处理 atch-fission 与 product-video。
  - product-video 成功后创建真实 ssets 与 ideo_materials（pending review），并关联生成版本。
  - rame-analysis/storyboard 不再伪造媒体资产，只写 generation_versions。
- 前端服务层补齐 generationTasks.create：
  - MockApi / ServerApi / PlatformDataClient 均支持 POST /api/v1/generation-tasks。
- 验证：
  - 
pm run typecheck:server 通过。
  - 
pm run typecheck --workspace @longdao/web 通过。
  - 
pm run test:web -- --run：35 files / 156 tests 全部通过。


## 2026-09-17 并行开发第三十二批完成（真实生成/素材清单稳定性修复）

- 全量 Web 测试回归：
  - `npm run test:web -- --run`：35 files / 156 tests 全部通过。
- 无 Redis 同步生成任务修复：
  - `apps/server/src/modules/generation-tasks.ts` 在事务提交后、异步请求但无 Redis 时，事务外执行 `processGenerationJob`，避免 worker 全局连接读不到未提交任务导致任务长期停留在 `queued`。
  - 有 Redis 时保持事务外 `queue.add` 入队。
  - 已验证真实 `POST /api/v1/generation-tasks`，`type=storyboard` + `async=true` 可同步返回 `succeeded/progress 100/provider mock-openai`。
- 视频素材列表 SQL 绑定参数修复：
  - `apps/server/src/modules/video-materials.ts` 将 creatorLevel 空筛选改为 `$9::text IS NULL`，保持 9 个占位符，避免固定 values 数量不匹配导致 `/api/v1/video-materials` 500。
  - 已验证真实列表接口 `GET /api/v1/video-materials?page=1&pageSize=10` 返回 200。
- 内容裂变更接近真实闭环：
  - `apps/web/src/services/server-api.ts` 的 `content.generate` 改为发送 `async: true`，无 Redis 时也能同步完成 batch-fission。
  - `apps/web/src/pages/content-fission/ContentFissionPage.tsx` server 模式要求先有 `productId/videoId`，移除 `'p1'/'v1'` 假 ID。
  - 真实 batch-fission 已生成 `reviewStatus=pending` 的 `video_materials`。
- 审核中心生成任务表增强：
  - `apps/web/src/pages/review-center/ReviewCenterPage.tsx` 待审核生成任务表新增“输出资产、供应商/模型、错误”列，便于从任务维度直接审查生成结果。
- 本轮未新增阻塞项。

## 2026-09-17 并行开发第三十三批完成（投流同步真实指标闭环）

- 智能投流同步落库补强：
  - `apps/server/src/workers/campaign-sync.ts` 在 `upsertCampaignMetrics` 后调用 `updateCampaignFromMetrics`。
  - `apps/server/src/modules/campaign-sync-service.ts` 新增 `updateCampaignFromMetrics`，统一把同步/人工上报 metrics 的 spend/gmv/impressions/clicks 写回 `campaigns`。
  - `campaigns.metadata.sync` 记录 impressions、clicks、spend、gmv、syncedAt，便于前端直接读取曝光和点击。
- 手工指标上传闭环：
  - `apps/server/src/modules/catalog-extended/campaign-finance.ts` 的 `POST /api/v1/campaigns/:id/metrics` 现在同步更新 campaigns，不是只写 `campaign_metrics`。
- 前端投流表曝光展示：
  - `apps/web/src/features/workspace/types.ts` 的 `CampaignSummary` 新增 `views/clicks/conversion`。
  - `apps/web/src/services/server-api.ts` 映射服务端 `metadata.sync.impressions/clicks` 到 `Campaign.views/conversion` 与 `CampaignSummary`。
  - `apps/web/src/pages/adflow/AdflowPage.tsx` 同步计划列表时展示真实曝光/点击，不再固定为 0。
- 验证：
  - `npm run typecheck:server` 通过。
  - `npm run typecheck --workspace @longdao/web` 通过。
  - `npm run test:web -- --run`：35 files / 156 tests 全部通过。
- 本轮未新增阻塞项。


## 2026-09-17 并行开发第三十四批完成（智能投流规则联动 + 裂变元数据可审）

- 全量验证：
  - `npm run typecheck:server` 通过。
  - `npm run typecheck --workspace @longdao/web` 通过。
  - `npm run test:web -- --run`：35 files / 157 tests 全部通过。
- 智能投流规则持久化续接：
  - campaigns 创建接口和前端类型均已支持 `rules`。
  - 修复 `server-api.ts` 缺少 `CampaignRules` import，`mapCampaign` 改为 `rules: rules ?? undefined`。
- 智能投流规则真实规则应用：
  - `apps/server/src/modules/campaign-sync-service.ts` 新增 `applyCampaignRulesFromMetrics`。
  - 同步/上报指标后，仅对 `status='active'` 计划评估规则：
    - 止损：`rules.stopLoss` 开启，且 spend >= stopLossThreshold.spend、ROI < stopLossThreshold.roi 时自动将计划暂停。
    - 放量：`rules.autoScale` 开启，且 ROI >= 目标 ROI * autoScaleThreshold.roiMultiplier 时写入放量提示和允许预算提升比例。
  - 决策结果写入 `campaigns.metadata.sync.decisions`，不破坏后续同步指标写入。
- 内容裂变产物可审可见：
  - `apps/server/src/workers/generation.ts` 已在 batch-fission 落库 `scriptHooks/spokenScript/publishCopy/copyrightHint`。
  - `apps/web/src/features/workspace/types.ts` 的 `VideoMaterial` 扩展可选 `scriptHooks/spokenScript/publishCopy`。
  - `apps/web/src/services/server-api.ts` 的 `mapVideo` 从 `metadata` 映射生成内容摘要字段。
  - 审核中心待审核视频素材列新增“生成内容摘要”，审阅时可直接看到口播脚本、发布文案或钩子摘要。
- 本轮继续聚焦核心主线：选品 -> 短视频素材 -> 内容裂变 -> 智能投流，未扩展次要功能。


## 2026-09-17 并行开发第三十五批完成（核心链路再提速：规则持久化、智能建议、快照直达、草稿编辑）

- 全量验证：
  - `npm run typecheck:server` 通过。
  - `npm run typecheck --workspace @longdao/web` 通过。
  - `npm run test:web -- --run`：35 files / 157 tests 全部通过。
- 智能投流：
  - 新增 `PATCH /api/v1/campaigns/:id`，支持草稿计划更新预算、ROI、时间、视频、广告账户和 `rules`。
  - 新增 `POST /api/v1/campaigns/:id/rules`，支持表格中快速开关止损/放量规则并持久化。
  - `AdflowPage` 编辑草稿后走更新接口，不再重复创建服务端草稿。
  - 选择商品/视频后自动请求 `campaigns.intelligence`，实时刷新受众洞察、预算分配和建议 ROI。
  - 表格规则开关在 server 模式下真实保存，失败会回滚本地状态。
- 内容裂变：
  - `FissionResults` 将生成的口播脚本/发布文案直接显示在裂变结果卡片中，方便从生成结果判断可投放性。
- 短视频素材：
  - `VideoCard` 强化素材评分和版权状态提示，展示版权风险说明，帮助选品时快速判断。
- 商品选品：
  - 选品快照区域新增“进入素材推荐”按钮，点击快照即可载入快照商品并直接进入短视频素材筛选，强化选品到素材链路。
- 临时 `.codex-tmp-*` 补丁脚本已清理，避免污染工作区。
- 继续聚焦：商品选品 -> 短视频素材 -> 内容裂变 -> 智能投流，未扩展次要功能。

## 2026-09-18 并行开发第三十六批完成（核心链路审批直达与裂变刷新）

- 全量验证：
  - `npm run typecheck:server` 通过。
  - `npm run typecheck --workspace @longdao/web` 通过。
  - `npm run test:web -- --run`：35 files / 157 tests 全部通过。
- 短视频素材 -> 智能投流直达：
  - `VideoMaterialsPage` 新增 `approvedOnly` 与 `onUseApprovedForAdflow(videoIds)`，server 模式读取已审核通过素材。
  - 路由 `VideoRoute` 在 server 模式用已审核素材列表，并支持“已通过素材去投流”，自动把审核通过的素材 ID 带入工作流并跳转投流。
- 内容裂变 -> 智能投流真实刷新：
  - `FissionRoute` 修正 pending 素材查询与失效 key，审核通过后裂变结果列表可刷新为真实 `video_materials`。
  - `ContentFissionPage` 生成成功后主动刷新待审核素材；server 模式下只要存在已审核素材即可推送投流，不再卡在本地 `approved=false`。
- 商品选品快照自动加载：
  - `ProductSelectionPage` 进入后自动加载最近 5 条选品快照，减少一次手动点击，强化“选品 -> 素材”效率。
- 本轮未新增阻塞项，继续聚焦选品 -> 短视频素材 -> 内容裂变 -> 智能投流主线。

## 2026-09-18 并行开发第三十七批完成（投流草稿编辑闭环 + 智能建议边界加固 + 投流命令契约测试）

- 全量验证：
  - `npm run typecheck:server` 通过。
  - `npm run typecheck --workspace @longdao/web` 通过。
  - `npm run test:web -- --run`：35 files / 160 tests 全部通过（新增 campaigns.update / updateRules / intelligence 契约测试）。
- 智能投流草稿编辑闭环：
  - 修复 `AdflowPage` 保存草稿后仍停留在编辑态、后续新建草稿会重复更新同一草稿的问题。
  - `AdflowForm` 新增 `editing` 状态：编辑中按钮显示“更新草稿 / 取消编辑”，取消后重置为新建草稿并清空 `editingCampaignId`。
  - 新增 `AdflowPage` 单元测试覆盖“取消编辑返回新建草稿”交互。
- 智能投流建议后端边界加固：
  - `apps/server/src/modules/adflow-intelligence.ts` 查询视频素材时增加 `product_id` 归属校验与 `review_status='approved'` 审核校验。
  - 当传入的视频不属于所选商品或未审核通过时，返回 404 `VIDEO_NOT_FOUND`，避免智能建议静默忽略非法素材。
- 投流命令契约测试补齐：
  - `server-api.test.ts` 新增 `campaigns.update`、`campaigns.updateRules`、`campaigns.intelligence` 的前端契约测试，验证 PATCH/POST/GET 路径、请求体与返回映射。
- 本轮继续聚焦核心主线：选品 -> 短视频素材 -> 内容裂变 -> 智能投流，未扩展次要功能。

## 2026-09-18 选品筛选空数据修复与数据源接口完善

- 修复选品页面筛选后商品列表为空的问题：新增独立的 `product-selection` Provider 层，不再依赖数据库中数量不足的旧商品表。
- 新增 Mock 商品数据源，覆盖主要行业与类目，每个三级叶子类目固定提供 20 条商品、每个主要行业至少 20 条（当前行业约 140 条），并返回 GMV、销量、佣金率、结算金额、转化率、增长率、ROI、综合评分等指标。
- 新增精确筛选无结果时的同类目、同行业、平台热门 fallback 推荐，并在页面明确提示“当前精确条件暂无数据，已展示同类推荐”，不伪装成精确结果。
- 新增后端接口：类目树、筛选项、商品分页查询、数据同步、同步状态；保留短路径 `/api/v1/product-selection` 兼容当前前端。
- 新增巨量百应 Provider 适配边界：未配置时返回明确 `not_configured`，不伪造远端同步成功；后续填入官方接口配置即可联调。
- 选品前端完成行业/一级/二级/三级类目联动、每页 20 条、总数/分页、加载态、错误态、空结果态、fallback 提示和跨页选择。
- 验证结果：服务端 typecheck 通过；前端 typecheck 通过；服务端 build 通过；Web 测试 35 files / 164 tests 全部通过；Web build 通过。
- 下一阶段继续沿核心主线推进：将选品结果与短视频素材真实推荐、素材筛选和后续内容裂变任务进一步打通，并在巨量百应官方协议明确后接入真实同步。
## 2026-09-18 选品 Provider 契约测试补齐

- 新增 `tests/product-selection-provider.test.mts`，使用 Node 原生 `node:test` + `--experimental-strip-types`，不修改前端代码。
- 覆盖 Mock 选品 Provider 的行业筛选、一级类目筛选、叶子类目筛选；每个场景验证首页返回 20 条、总数不少于 20 条、类目归属正确且精确结果 `fallback=false`。
- 覆盖叶子类目下 `0-50K`、`50-200K`、`200-500K`、`500K以上` 四个 GMV 区间，分别验证至少 20 条商品。
- 覆盖 fallback 语义：精确查询有结果时不触发 fallback；人为构造无结果条件时返回 `fallback=true`、原因和同类目推荐。
- 覆盖类目树与筛选项接口非空，确认行业、子类目、叶子类目、周期、榜单、GMV 区间均可供前端选择。
- 覆盖巨量百应 Provider 未配置状态：同步状态为 `not_configured`、数量为 0、同步不伪造成功、搜索明确拒绝。
- 根 `package.json` 新增 `test:product-selection-provider`，并纳入根 `npm test`，便于后续每次改动回归。
- 验证结果：`npm run test:product-selection-provider` 通过，7/7 项测试通过。


## 2026-09-20 选品前端契约测试与文档记录

- 本轮只修改用户指定的测试与文档文件，未修改选品页面、API client 或其他业务实现。
- `apps/web/src/pages/product-selection/ProductFilters.test.tsx`：补充四级联动断言，验证二级类目变化后三级类目只保留当前父级范围，并验证三级类目回调；补充 GMV 五档选项及 `200-500K` 回调。
- `apps/web/src/pages/product-selection/ProductSelectionPage.test.tsx`：补充每页 20 条、`pageSize=20`、GMV 筛选请求参数、总数展示，以及服务端 fallback 推荐提示与 `fallbackReason` 展示。
- `apps/web/src/services/server-api.test.ts`：预留 `GET /api/v1/product-selection/filter-options` 的请求路径和 `value/label/count` 映射契约 todo。由于当前 `server-api.ts` 尚未暴露 `filterOptions` 公共方法，按本轮“不要修改业务实现文件”的约束未强行伪造通过。
- 文档同步：任务看板新增 A13（可用边界测试已完成）与 B23（filter-options client 接入待办），并更新本轮日期和后续顺序。
- 定向验证：Web 选品相关 3 个测试文件共 43 个测试，其中 42 个通过、1 个 filter-options todo；3 个测试文件均通过。
- 下一步：实现 `server-api.ts` 的 `filterOptions` 方法后，删除 todo 并补上真实请求路径、行业/categoryPath 参数和四级筛选项映射断言。


## 2026-09-20 核心主线真实化：真实大模型生成 + 选品 UUID 打通

- 修复 `apps/server/src/workers/generation.ts` 被误截断（256 行）的问题：从完整编译产物 `apps/server/dist/workers/generation.js` 恢复，并重写为类型安全版本（消除全部隐式 any）。
- 真实大模型链路打通（OpenAI 兼容协议）：
  - `prompt-builder.ts` 注入真实商品标题/类目/价格/GMV/销量/佣金/转化/ROI/评分、源视频标题/达人/平台/播放/转化/时长、分析上下文、风格、审核要求与裂变数量；要求严格 JSON 输出并禁止编造商品事实。
  - `openai-compatible.ts` 支持请求超时、网络与 429/5xx 重试、Markdown JSON 代码块清理、结构化 JSON 解析、非 JSON 文本保留、空内容检测；统一错误码 `AI_PROVIDER_TIMEOUT` / `AI_PROVIDER_NETWORK_ERROR` / `AI_PROVIDER_EMPTY_CONTENT` / `AI_PROVIDER_HTTP_ERROR` / `AI_PROVIDER_RETRYABLE_ERROR`；构造函数改为兼容 Node strip-types 的写法。
  - Worker 在调用 Provider 前查询真实商品、最近一期 `product_metrics` 与真实视频上下文，并通过 `buildPromptParameters` 注入提示词，不再只依赖任务参数。
- 结构化 AI 输出优先落库：
  - 新增 `apps/server/src/workers/generation-output.ts` 纯逻辑层（与数据库/BullMQ 解耦，便于契约测试）。
  - `batch-fission` 优先使用模型返回的 `variants[].title` / `scriptHooks` / `spokenScript` / `publishCopy` / `copyrightHint`，数量不足时用规则模板补齐，写入 `video_materials.metadata`。
  - `product-video` 优先使用模型返回的 `title` / `durationSeconds` / `scriptHooks` / `spokenScript` / `publishCopy` / `shots`，缺失字段回退规则模板。
  - `frame-analysis` / `storyboard` 的结构化结果写入 `generation_versions.parameters`（含 `aiStructuredOutput`、`aiText`、`sourceContext`），便于回显与追溯。
- 选品结果物化为真实商品 UUID（核心阻塞解除）：
  - 新增 `apps/server/src/modules/product-selection/persistence.ts`，按 `(workspace_id, external_platform, external_id)` 幂等 upsert 到 `products`，并写入 `product_metrics`（近 30 天口径）。
  - 选品搜索接口返回真实 `products.id`（UUID），同时保留原外部 ID 在 `metadata.externalId`，数组快照、生成任务、素材与投流链路不再依赖 `PRODUCT_SELECTION_PRODUCT_ID_MAP` 临时映射。
  - 未配置数据库时原样返回，保证前端联调与单元测试不受影响。
- 测试补齐：
  - 新增 `tests/ai-generation.test.mts`，覆盖 Prompt Builder 上下文注入与 JSON 约束、自定义提示词追加、Markdown JSON 解析、成功响应 structured/顶层字段、429 可重试错误、空内容、messages 角色顺序，9/9 通过。
  - 新增 `tests/generation-worker.test.mts`，覆盖结构化输出提取、裂变 variants 优先与规则补齐、商品视频字段优先与回退，7/7 通过。
  - `apps/web/src/services/server-api.test.ts` 的 filter-options `it.todo` 替换为正式契约测试，覆盖请求路径、industry/categoryPath 参数与 value/label/count 映射，35 tests 通过。
  - 根 `package.json` 新增 `test:ai-generation`、`test:generation-worker` 并纳入 `npm test`。
- 全量验证：
  - `npm run typecheck:server` 通过；`npm run build:server` 通过。
  - `npm run typecheck:web` 通过；`npm run build:web` 通过。
  - `npm run test:web -- --run`：37 files / 180 tests 全部通过（较上轮新增 7 项）。
  - 服务端契约测试：organization-model 6、authorization-unit 3、campaign-state 4、generation-state 4、product-selection-provider 9、ai-generation 9、generation-worker 7，全部通过。
  - `test:auth` / `test:workspace` / `test:auth-context` 为需要 `LOCAL_AUTH_PASSWORD` 与运行中服务的集成测试，本机未设置该变量故未执行，非代码回归。
- 文档同步：`docs/development-task-board.md` 更新 B23 为 done，新增 B24/B25/B26/B27 并补充本轮验收章节。


## 2026-09-20 内容裂变真实回显与单帧分析入口

- 新增 `GET /api/v1/generation-tasks/:id/versions`（`apps/server/src/modules/generation-tasks.ts`）：校验 generation task 属于当前 workspace，不存在返回 `404 TASK_NOT_FOUND`，按 `version DESC` 返回 `provider/model/promptVersion/inputAssetIds/outputAssetIds/parameters/cost` 等字段，使用统一 `ok(request, data)` envelope。
- 前端数据层补齐 `GenerationVersion` 类型与 `apiClient.generationTasks.versions(id)`：覆盖 `server-api.ts` 真实请求映射、`mock-api.ts` 演示数据（storyboard v2 / frameAnalysis v1，均带 `parameters.aiStructuredOutput`）以及 `platform-data-client.ts`，并在 `server-api.test.ts` 增加契约断言。
- `FissionTasks.tsx` 重写为真实分镜展示：渲染标题、时长、分镜列表（时间区间/画面/口播）、背景音乐建议与发布文案，保留 `data-testid="content.storyboard.detail"`。
- `ContentFissionPage.tsx` 接入真实回显：storyboard 任务成功后调用 `generationTasks.versions(finished.id)`，经 `normalizeStoryboard` 安全收敛后写入 `storyboardDetail` 并传给 `FissionTasks`。
- 新增 AI 单帧分析入口：`FissionAnalysis.tsx` 增加“AI 单帧分析”按钮（`data-testid="content.frame.analyze"`）与加载态；`ContentFissionPage` 新增 `runFrameAnalysis`，创建 `frame-analysis` generation task，成功后经 `normalizeAnalysis` 回填 `scene/person/product/mood/hook/audience/direction/reason`，同步 `savedAnalysis` 并持久化到 `analysisByFrame`。
- 安全降级：空版本、缺失 `aiStructuredOutput` 或读取失败时不崩溃、不写伪造内容，明确提示“未返回结构化内容，请到生成任务中心查看”。
- 素材刷新：分镜、商品视频与批量裂变成功后调用 `onGeneratedMaterialsChange`，失效 `video-materials` 查询以展示真实生成素材。
- 样式补充：`styles.css` 新增 `.storyboard-detail` / `.storyboard-headline` / `.storyboard-shots` 轻量样式。
- 验证：`npm run typecheck:web`、`npm run typecheck:server` 通过；新增 `ContentFissionPage.real.test.tsx` 3 tests 通过；内容裂变目录 2 files / 6 tests 通过（含原有 mock 回归）。


## 2026-09-20 人工微调版本、storyboard 上游串联与分析指标真实化

- 新增迁移 `apps/server/migrations/postgres/0026_generation_version_origin.sql`：
  - `generation_versions` 增加 `origin text NOT NULL DEFAULT 'generated'`，CHECK 限定 `('generated','manual-edit')`，并建立 `generation_versions_origin_idx`。
  - 扩展 `generation_task_events.action` CHECK，支持 `version.created` 事件。
- 新增 `POST /api/v1/generation-tasks/:id/versions`（`apps/server/src/modules/generation-tasks.ts`）：
  - 校验任务属于当前 workspace，不存在返回 404 `TASK_NOT_FOUND`；仅允许 `status='succeeded'` 的任务写人工版本，否则 409 `TASK_NOT_SUCCEEDED`。
  - 版本号取 `max(version)+1`，写 `origin='manual-edit'`、input/output asset ids、parameters、cost，并写 `version.created` 事件与 `task.version.create` 审计。
  - `GET .../versions` 返回新增 `origin` 字段。
- 前端数据层与页面接线：
  - `GenerationVersion` 增加 `origin`，新增 `GenerationVersionCreateInput`（`types.ts`、`packages/contracts/index.ts`）。
  - `server-api.ts`、`mock-api.ts`、`platform-data-client.ts` 补齐 `createVersion` 与 origin 映射。
  - `ContentFissionPage.tsx` 新增 `savedAnalysisTaskId`，`runFrameAnalysis` 成功后记录任务 ID；新增 `saveManualEdit()`，server 模式下真实调用 `createVersion`，失败时明确提示、不静默吞掉。
- storyboard 上游串联：
  - 创建 storyboard 任务时携带 `parameters.analysisTaskId`。
  - `generation.ts` 新增 `loadUpstreamAnalysis(workspaceId, analysisTaskId)`：跨表查询同 workspace、`status='succeeded'` 任务的最新版本，兼容读取 `parameters.aiStructuredOutput` 与人工微调写入的 `parameters.analysis`。
  - `prompt-builder.ts` 解析 `parameters.upstreamAnalysis` 并注入生成提示词；Worker 将本次实际注入的上游分析写回版本 `parameters.upstreamAnalysis`，保证提示词与版本记录一致、可回溯审计。
  - 修复人工微调版本只写 `analysis` 导致上游链路被截断的问题；并修复 PowerShell e2e 脚本中文 JSON 编码问题（改为 UTF-8 bytes 发送），确保验证的是真实中文内容。
- 分析复盘真实指标（`apps/server/src/modules/analytics.ts`）：
  - 新增 `budgetUsageRate`（已消耗/总预算）、`materialOutputEfficiency`（有效素材数/生成任务数）、`contentConversionRate`（订单数/点击基线，点击优先取 `campaign_metrics.metrics->>'clicks'`，缺失回退 `video_materials.views`）。
  - `trafficFunnel` 由真实 `campaign_metrics` 的 impressions/clicks/conversions 生成；无平台回传时保持空数组，不伪造。
  - 前端 `AnalyticsPage.tsx` 新增「内容转化率」「预算使用率」「素材产出效率」指标卡。
- 修复 `apps/server/src/modules/platform-connections.ts` 中 `POST /api/v1/platform-connections/:id/sync` 被上一轮脚本写坏的 SQL 模板结构：改为「只读校验事务（归属 + authorized）→ 事务外平台调用 → 写库/审计事务」，并返回 `{ connection, sync: { products, materials, metrics } }`。
- 真实端到端验证（本地运行中服务 + PostgreSQL）：
  - `frame-analysis`（async:true，无 Redis 内联 fallback）→ succeeded，版本 `origin=generated`，含 `aiStructuredOutput`。
  - `POST .../versions` → `origin=manual-edit`、version=2。
  - `storyboard` 携带 `analysisTaskId` → succeeded，版本 `parameters.upstreamAnalysis.hook` 等于人工微调内容（matches=True）。
  - 投流 launch 边界：未配置巨量引擎凭据时返回 503 `NOT_CONFIGURED`，campaign 保持 `approved`、`sync_status=failed`，未变 active。
- 验证结果：`npm run typecheck:server`、`npm run typecheck:web` 通过；`npm run test:ai-generation` 10/10 通过；加载 .env 后 `npm test` 全部通过；`apps/web` 下 `npx vitest run` 38 files / 184 tests 通过。
- 下一阶段：生成任务中心展示 `origin=manual-edit` 标记；继续沿核心主线补齐真实平台数据回传、投流放量/止损策略与复盘导出。

## 2026-09-20 订单增量同步与自动归因（P1-4）

- 平台适配器订单契约（apps/server/src/infrastructure/platform-adapters/types.ts）
  - 新增 `PlatformOrderRecord` / `PlatformOrderStatus` / `SyncOrdersResult`，金额统一为最小货币单位整数（分），退款金额与状态显式建模。
  - `PlatformAdapter` 新增 `syncOrders(context?)`；`PlatformAdapterContext` 新增 `cursor` / `updatedSince`，支持增量拉取与断点续传。
- Mock 适配器（mock-adapters.ts）：`syncOrders()` 返回 3 条稳定订单，覆盖 paid / refunded / partial_refund，金额与退款金额自洽。
- 巨量引擎真实适配器（douyin-marketing-adapter.ts）
  - `syncOrders()` 调用 `GET /open_api/v3.0/order/get/`，透传 `updated_since` / `cursor`。
  - 解析 `data.list` / `data.rows`，元→分换算、状态白名单校验、缺失订单号或金额不自洽时抛 `502 PLATFORM_INVALID_RESPONSE`；未配置凭据抛 `503 NOT_CONFIGURED`。
  - 契约测试 `tests/platform-adapter-contract.test.mts` 20/20 通过。
- 订单落库与自动归因（apps/server/src/modules/order-sync.ts）
  - 导出纯函数 `resolveAttributionWindow`：点击 7 天优先、曝光 1 天兜底，超出窗口或信号缺失写 `attribution_type='unknown'` 并在 metadata 记录原因，绝不猜测归因对象。
  - `materializeOrdersAndAttribution` 在调用方事务内按 `(workspace_id, platform, external_order_id)` 幂等 upsert 订单；退款金额发生变化才计入 refunds 统计。
  - 归因记录按 `(order_id, attribution_type)` upsert；通过 `products.external_id`、`campaigns.metadata->platform->externalCampaignId`、`video_materials.metadata->externalId` 三个外部 ID 口径匹配内部资源，全部带 workspace 过滤。
  - 归因窗口从 `workspaces.attribution_click_window_days` / `attribution_view_window_days` 读取，默认 7 / 1。
  - 集成测试 `tests/order-sync.test.mts` 5/5 通过（点击命中、曝光命中、超窗 unknown、部分退款幂等、窗口纯函数边界）。
- 订单同步编排（order-sync-service.ts）与 Worker（workers/order-sync.ts）
  - 外部平台调用在事务外，订单落库、游标推进、审计与 Outbox 事件在同一事务内提交；失败时游标不推进，保证可重放。
  - `POST /api/v1/platform-connections/:id/orders/sync`，`async=true` 走 BullMQ `order-sync` 队列，否则同步执行。
- 凭据刷新（platform-credential-refresh.ts）+ 定时调度
  - `FOR UPDATE SKIP LOCKED` 扫描即将过期凭据，提前刷新阈值 `PLATFORM_CREDENTIAL_REFRESH_AHEAD_MINUTES`（默认 120），成功续期并清空 last_error，失败置 `refresh_failed` 且错误脱敏。
  - Worker 注册表每 10 分钟触发一次，不依赖 Redis。测试 `tests/platform-credential-refresh.test.mts` 3/3 通过。
- 迁移 `0031_platform_order_sync.sql`：`platform_connections.order_sync_cursor / order_synced_at` + 索引；`workspaces.attribution_click_window_days / attribution_view_window_days` + CHECK 约束（点击 0-90 天、曝光 0-30 天），已执行 `npm run db:migrate:server` 应用成功。
- 前端接入（apps/web）
  - 新增 `PlatformConnectionOrderSyncResult` 类型，`server-api.ts` / `mock-api.ts` / `platform-data-client.ts` 补齐 `syncOrders`。
  - 平台连接页新增“同步订单”操作，展示接收/新增/更新/归因/未归因/退款变动统计；页面测试 6/6 通过。
- 真实端到端验证（本机 PostgreSQL + mock 适配器）
  - 首次同步：3 单落库、3 条归因、Outbox `orders.synced` 1 条、连接 `order_synced_at` 推进。
  - 二次同步：imported=0、updated=3、refunds=0，订单总数保持 3，验证幂等。
- 验证结果：`npx tsc --noEmit -p apps/server/tsconfig.json` 通过；`npx tsc --noEmit -p apps/web/tsconfig.json` 通过；`tests/order-sync.test.mts` 5/5、`tests/platform-adapter-contract.test.mts` 20/20、`tests/platform-credential-refresh.test.mts` 3/3 通过。
- 下一阶段：P1-5 指标服务化（MetricDefinition → MetricQuery → AggregationResult → ChartView）、P1-6 金额统一 Decimal/最小货币单位。


## 2026-09-20 指标服务化与金额统一（P1-5/P1-6）

- 指标服务化（apps/server/src/modules/metric-query.ts，新增）
  - 调用链：`MetricDefinition` → 静态查询计划（`metricQueryDefinitions`）→ 参数化 SQL 聚合 → `AggregationResult`（含 `rows` / `totalRow` / `warnings` / `generatedAt` / `query` 快照）。
  - 数据源统一收敛到 `sourceTables` 白名单（orders / campaigns / video_materials / generation_tasks），字段表达式与类型（number/text/date/uuid）显式声明，用户输入不参与 SQL 标识符拼接。
  - 过滤值、时间范围、workspaceId、productId、campaignId、connectionId、limit 全部参数化；每条聚合强制追加 `workspace_id` 条件，防止跨 workspace 读取（测试已覆盖隔离）。
  - 错误语义：未知指标 `METRIC_NOT_FOUND`；非法指标 key / 非法 groupBy / 非法字段 / 非法 limit，以及当前无可靠映射的 connectionId 过滤，统一返回 `METRIC_QUERY_INVALID`，不静默忽略。
  - 比率类指标分母为 0 时返回 0 并追加口径 warning，不伪造结果。
- 保存视图执行（apps/server/src/modules/analytics-views.ts）
  - 新增 `GET /api/v1/analytics/views/:id/result`：按 workspace 读取 `chart_views` 后调用 `executeSavedMetricView`，返回 ChartView 所需结构。
  - `POST` / `PUT` 保存视图时调用 `validateSavedMetricViewConfig` 校验指标与配置；非法配置在写库前拒绝。
  - 未新增迁移：仓库当前使用 `metric-definitions.ts` 静态定义，无 `metric_definitions` 表，只读复用既有 `chart_views`。
  - 测试 `tests/metric-query.test.mts` 7/7 通过（真实 PostgreSQL 聚合、未知指标、注入式 groupBy、workspace 隔离、分母为 0、保存视图执行、非法 limit）。
- 金额统一（apps/server/src/modules/money.ts，新增）
  - 采用「最小货币单位 bigint」（人民币=分），避免浮点误差并支持超过 `Number.MAX_SAFE_INTEGER` 的大额 GMV。
  - 提供 `majorUnitsToMinor` / `formatMinorUnits` / `parseMinorUnits` / `tryParseMinorUnits` / `addMinorUnits` / `subtractMinorUnits` / `sumMinorUnits` / `multiplyMinorUnits` / `divideMinorUnits` / `compareMinorUnits` / `percentageFromMinorUnits` / `ratioFromMinorUnits` / `netMinorUnits` / `refundRateFromMinorUnits`；严格接口对非法输入抛 `MoneyError`。
  - `commerce-metrics.ts`、`order-sync.ts` 复用统一工具：移除 `Math.round(x*100)`、`Number((minor/100).toFixed(2))` 与浮点加减；订单金额入库改为固定两位小数字符串；退款差额比较改为 bigint 比较。
  - 保留旧接口 `roundMoney` / `toMinorUnits` / `fromMinorUnits` / `netAmount` / `refundRate`，对 `NaN` / `Infinity` 维持宽容返回 0，保证既有调用方不破坏。
  - 测试 `tests/money.test.mts` 8/8 通过（分↔元往返、0.1+0.2、退款率/ROI、大额超安全整数、非法输入、乘除取整除零、旧接口兼容）。
- 测试脚本：`package.json` 新增 `test:money`、`test:metric-query`，并纳入根 `npm test` 串联（连同 `test:order-sync`、`test:platform-credential-refresh`）。
- 验证结果：`npm test` 全绿；`npm run typecheck:server` / `npm run typecheck:web` 通过；`apps/web` 39 files / 193 tests 通过。
- 当前边界：指标仅四个静态计划，连接级过滤待补齐连接级事实表；`analytics.ts`、`analytics-views.ts` 聚合与 `campaign-sync-service.ts` 仍有少量浮点金额写法，后续逐步迁移到 `money.ts`。
- 下一阶段：沿核心主线补齐真实平台数据回传（巨量百应/巨量引擎凭据联调）、投流放量/止损策略、复盘导出；生成任务中心展示 `origin=manual-edit` 标记；Analytics 图表消费指标服务化结果。

## 2026-09-20 商品选品多级类目恢复与筛选竞态修复

- 修复 `apps/web/src/pages/product-selection/ProductSelectionPage.tsx` 初始筛选竞态：未选择任何类目时不再请求空范围 `filter-options` 覆盖完整类目树，改为优先加载 `/categories` 的完整行业/一级/二级/三级类目。
- 用户实际选择行业或下级类目后，再按当前路径请求 `filter-options`；接口返回空数据时保留上一次有效类目，避免卡片瞬间消失。
- 后端接口验证：`GET /api/v1/product-selection/filter-options` 返回行业类目，`GET /api/v1/product-selection/products?page=1&pageSize=20` 返回 20 条商品；当前数据源明确为 Mock，后续可替换巨量百应适配器。
- 验证结果：`npm run typecheck:web` 通过；商品选品页面测试 4/4 通过。

## 2026-09-20 单超级管理员前端入口整理

- 移除前端导航中的“工作空间”和旧“工作空间成员”入口，避免引导到多工作空间/多成员体系。
- 新增 `apps/web/src/pages/model-config/ModelConfigPage.tsx` 作为明确的模型配置页面，复用现有 OpenAI 兼容协议配置、模型拉取、模型选择与默认模型能力。
- 模型配置仅对 `platform_admin` 显示，并在设置页增加“AI 大模型配置 → 进入配置”入口；旧 `/workspace-members` 链接兼容跳转到 `/model-config`，旧 `/workspaces` 链接跳转总览，不再提供站内切换页面。
- 顶部权限标识改为只读状态，不再作为站内角色切换按钮；账号切换继续通过退出登录后重新登录完成。
- 验证结果：`npm run typecheck --workspace @longdao/web` 通过；导航、设置与主应用测试 10/10 通过。
## 2026-09-20 商品选品类目卡片首屏与账号入口优化

- 将商品选品的行业、一级类目、二级类目、三级类目筛选区提升到“开始选品”入口之前，打开页面即可看到多级类目，不再需要先点击旧分类组或滚动查找。
- 移除选品页旧的“淘宝分类组”重复入口，保留“开始选品分析”说明卡和开始按钮，类目选择统一由卡片筛选区负责。
- 统计周期、榜单类型、GMV 区间继续使用卡片点击选择，并通过 `aria-pressed` 标记当前选项。
- 兼容旧测试/旧调用的原生 select 改为视觉与无障碍隐藏，增加 `tabIndex=-1`，正常用户只能通过卡片交互。
- 保留行业→一级→二级→三级的父子级联和清空逻辑；接口失败时继续显示错误提示与“重新加载”按钮。
- 当前类目和商品数据源仍是 Mock，尚未接入真实巨量百应数据；接口后续可替换为巨量百应适配器。
- 验证结果：`npm run typecheck:web`、`npm run typecheck:server` 通过；选品与主应用测试 14/14 通过；本地页面已验证卡片首屏展示。

## 2026-09-20 选品级联与核心模块卡片化继续开发

- 商品选品页确认并保留行业→一级类目→二级类目→三级类目卡片交互：未选择上级时下级显示明确提示且不可操作，切换上级自动清空下级；兼容 select 仅作为隐藏测试/旧调用入口。
- 投流计划 `apps/web/src/pages/adflow/AdflowCampaignTable.tsx` 从宽表格改为响应式卡片：每张卡片展示计划、关联视频、预算、消耗、曝光、ROI、状态、止损/放量规则和操作按钮，保留原有测试标识与功能。
- 营销分析保存视图从表格改为卡片：展示视图名称、类型、维度、更新时间，并保留查看结果、删除功能。
- `apps/web/src/styles.css` 增加投流计划卡片、分析视图卡片和移动端响应式布局样式。
- 验证结果：`npm run typecheck:web` 通过；投流、分析、选品相关测试 4 个文件共 31 个测试通过（React act 警告为既有测试提示，不影响结果）。
- 当前边界：选品类目/商品数据仍明确为 Mock；真实巨量百应接口接入仍需配置平台凭据和适配器联调。账号权限切换仍按退出当前账号→登录页→登录其他账号执行，不提供站内角色切换。

## 2026-09-20 淘宝分类组卡片恢复与多级类目入口优化

- 恢复商品选品页设计稿中的淘宝分类组快捷入口，新增 11 组分类卡片：促销与榜单、电脑/配件/办公/文具、工业品/商业/农业/定制、家电/手机/通信/数码、家具/家装/家居/厨具、女装/男装/内衣/配饰、美妆/个护/娱乐/图书、食品/鲜花/酒水/健康、母婴/童装/玩具/宠物、女鞋/男鞋/运动/户外、汽车/珠宝/文玩/箱包。
- 分类组卡片内部的行业使用按钮点击，点击行业后自动触发原有行业→一级类目→二级类目→三级类目联动，并清空下级选择；没有引入多行业伪筛选，后端仍按单行业参数工作。
- 顶部显示当前淘宝分类组路径和当前定位状态；下方仍保留完整四级类目卡片作为精确筛选入口，兼容隐藏 select 不变。
- 新增分类组卡片与行业点击测试，`ProductFilters`、`ProductSelectionPage` 共 2 个测试文件 13 个测试通过；`npm run typecheck:web` 通过。

## 2026-09-21 选品类目与账号路由收口、服务重启验证

- 恢复并确认商品选品页的行业→一级类目→二级类目→三级类目级联卡片；后端正式行业列表排除“超级立减、抢省钱补贴、领省钱补贴、热销榜单”四个淘宝快捷入口，避免促销入口混入正式行业并造成行业索引错位。
- 保留淘宝促销/榜单快捷入口作为顶部分类组，不把它们作为正式行业参与类目筛选。
- 新增旧入口兼容重定向：`/workspace-switcher`、`/rbac`、`/role-management` 统一回到设置页；继续禁止平台内直接切换角色、工作空间或成员账号，账号权限仍只从当前登录会话读取。
- 重启本地服务端并确认前端配置 `VITE_API_BASE_URL=http://127.0.0.1:4000` 与运行端口一致；服务健康接口返回数据库 connected。
- 验证通过：`npm run typecheck:web`、`npm run typecheck:server`；选品 Provider 测试 20/20 全部通过，覆盖四级类目链路、GMV 区间、Mock 数据与巨量百应适配器解析/重试。
- 当前仍属于后续阶段：将 Mock 选品数据替换为已配置凭据的巨量百应真实接口，以及真实账号数据/生产环境联调。
