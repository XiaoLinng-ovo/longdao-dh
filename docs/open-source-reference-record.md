# 智能带货平台开放源代码参考/许可记录

> 用途：合规快照，记录本平台在当前设计中引用、借鉴或计划采用的开源项目与技术。
> 依据文档：
> - `2026-09-09-platform-technology-reference-design.md`
> - `docs/development-task-board.md`
> - `docs/implementation-roadmap.md`
>
> 原则：本平台遵循“参考架构、交互和边界，不拼接核心业务代码”的策略。业务模型、接口命名、权限规则和指标口径以本项目设计为准。

## 状态说明

- `实际引入`：当前 workspace 已作为依赖或已有实现路径。
- `计划引入`：设计/规划中明确将采用，但当前可能尚未完整落地。
- `仅借鉴`：未引入完整项目，仅参考架构、交互、模块边界或工程思路。
- `后期评估`：当前不引入，P2/P3 或特定场景下再评估。

许可证结论优先依据当前设计文档与仓库实际文件；本记录不代替正式法务审查，发布前需逐项核实许可证、版本和分发边界。

## 一、前端与技术栈

| 项目/技术 | 状态 | 当前已知用途 | 本项目出现位置 | 预计许可证/许可说明 | 借鉴/使用内容 |
| --- | --- | --- | --- | --- | --- |
| React | 实际引入 | 前端页面与组件渲染 | `apps/web`、`apps/web/src/App.tsx`、`apps/web/src/app/` | MIT；需在产品发布前核实当前版本 | 前端组件模型与页面树 |
| TypeScript | 实际引入 | 前端、服务端和契约类型 | `packages/contracts`、`apps/web/src`、`apps/server/src`、`apps/api/src` | Apache-2.0；需在产品发布前核实当前版本 | 类型系统、严格类型与工程约束 |
| Vite | 实际引入 | 前端开发与构建 | `apps/web/package.json`、`apps/web/vite.config.*`（如存在） | MIT；需在产品发布前核实当前版本 | 构建与开发服务器 |
| React Router | 实际引入 | 受保护页面和路由组织 | `apps/web/src/app/router.tsx`、`apps/web/src/app/routes.tsx` | MIT；需在产品发布前核实当前版本 | 路由、受保护页面和导航结构 |
| TanStack Query | 实际引入 | 服务端数据、缓存、请求状态和失效策略 | `apps/web/src/services/data/query-hooks.ts`、`apps/web/src/app/providers/query-provider.tsx` | MIT；需在产品发布前核实当前版本 | 数据 Provider、Query 缓存和状态失效 |
| TanStack Table | 实际引入 | 高密度表格、分页、排序、筛选 | `apps/web/src/components/tables/TanStackDataTable.tsx` | MIT；需在产品发布前核实当前版本 | 后台型数据表组织方式 |
| Zustand | 实际引入 | 工作流草稿、当前 Workspace、界面级状态 | `apps/web/src/stores/workflow-store.tsx`、`apps/web/src/app/providers/global-store.ts` | MIT；需在产品发布前核实当前版本 | 全局/跨页界面状态管理 |
| React Hook Form | 实际引入 | 表单状态与提交校验 | `apps/web/src/components/forms/SchemaForm.tsx` | MIT；需在产品发布前核实当前版本 | 复杂表单状态管理 |
| Zod | 实际引入 | 表单和边界数据校验 | `apps/web/src/lib/validation.ts`、`apps/web/src/components/forms/SchemaForm.tsx` | MIT；需在产品发布前核实当前版本 | Schema 驱动校验 |
| ECharts | 实际引入 | 经营趋势、漏斗、渠道和 ROI 图表 | `apps/web/src/features/analytics`、`apps/web/src/pages/analytics` | Apache-2.0；需在产品发布前核实当前版本 | 可视化图表实现 |
| Vitest | 实际引入 | 组件与页面测试 | `apps/web/src/**/*.test.tsx`、`apps/web/package.json` | MIT；需在产品发布前核实当前版本 | 单元/组件测试运行器 |
| Testing Library | 实际引入 | 组件与交互测试辅助 | `apps/web/src/test/test-utils.tsx`、相关 `.test.tsx` | MIT；需在产品发布前核实当前版本 | 组件测试 API |
| Playwright | 实际引入 | 关键业务链路 E2E | `apps/web/package.json`、`apps/web/test-results`、Playwright 配置（如 `playwright.config.*`） | Apache-2.0；需在产品发布前核实当前版本 | E2E 自动化方案 |
| Ant Design Pro | 仅借鉴 | 后台布局、菜单、权限路由、用户区模式 | `apps/web/src/layouts/AppShell/`、`apps/web/src/app/router.tsx`；不引入完整 Ant Design Pro 主题和业务页 | 开源参考项目；需在产品发布前核实其许可证和适用条款 | 后台组织、布局与菜单权限模式 |
| Refine | 仅借鉴 | 资源型页面、Provider、列表/筛选/详情边界 | `apps/web/src/services/data/`、`apps/web/src/features/`；架构上参考 Provider 思路，不强制引入完整框架 | MIT；需在产品发布前核实其当前许可证 | Resource/Provider 边界与数据接入层思路 |

## 二、后端与正式业务基础设施

| 项目/技术 | 状态 | 当前已知用途 | 本项目出现位置 | 预计许可证/许可说明 | 借鉴/使用内容 |
| --- | --- | --- | --- | --- | --- |
| NestJS | 计划引入/设计中 | 正式 API 服务模块化边界 | 设计目标 `apps/server`；当前 `apps/server` 为 Fastify/模块化代码，需在发布前确认是否等价替代 NestJS | MIT；需在产品发布前核实当前版本 | 模块化单体、Guard/Service/Repository 分层 |
| Fastify | 实际引入 | 正式 API 服务 HTTP 运行时 | `apps/server/src/app.ts`、`apps/server/src/infrastructure/http.ts`、`apps/server/package.json` | MIT；需在产品发布前核实当前版本 | API 服务、路由与 schema 约束 |
| PostgreSQL | 计划引入/设计中 | 正式业务数据库 | `apps/server/migrations/postgres/`、`apps/server/src/infrastructure/postgres.ts` | PostgreSQL License；需在产品发布前核实当前版本 | 业务表、迁移、租户隔离与事务 |
| Redis | 计划引入/设计中 | 缓存、锁、队列状态和限流 | `apps/server/src/infrastructure/redis.ts`、`apps/server/package.json`（ioredis） | Redis Source Available License（RSALv2/SSPLv1 等需核实当前版本）；需在产品发布前核实适用版本 | 缓存与队列状态基础设施 |
| ioredis | 实际引入 | Redis 客户端 | `apps/server/src/infrastructure/redis.ts`、`apps/server/package.json` | MIT；需在产品发布前核实当前版本 | Redis 访问客户端 |
| BullMQ | 实际引入/计划落地 | 异步任务、Worker、重试、失败重跑 | `apps/server/src/infrastructure/jobs/queues.ts`、`apps/server/src/infrastructure/jobs/outbox.ts`、`apps/server/src/workers/register.ts` | MIT；需在产品发布前核实当前版本 | 队列、Job、重试和延迟任务设计 |
| PostgreSQL Outbox | 计划引入/已落地基础 | 事务性事件投递和失败可恢复 | `apps/server/src/infrastructure/outbox/index.ts`、`apps/server/migrations/postgres/0015_outbox_events.sql` | 自建模式，参考常见开源 Outbox 工程实践；无单一项目绑定；发布前记录具体参考来源 | 事务性 Outbox 模式 |
| MinIO/S3 | 计划引入/部分 SDK 已引入 | 图片、视频、封面和脚本文件对象存储 | `apps/server/src/infrastructure/storage.ts`、`apps/server/package.json` 中 AWS SDK S3 相关依赖 | MinIO AGPLv3/商业许可；AWS SDK 为 Apache-2.0；需在产品发布前核实部署形态和版本 | 对象存储、临时访问 URL、文件上传 |
| AWS SDK v3 S3 | 实际引入 | S3 上传、预签名与文件访问 | `apps/server/package.json`、`apps/server/src/infrastructure/storage.ts` | Apache-2.0；需在产品发布前核实当前版本 | S3 API 客户端与预签名 URL |
| Docker Compose | 计划引入 | 开发、测试和初期部署编排 | 设计文档部署章节；`docs/implementation-roadmap.md` | Docker Compose 许可随 Docker 发行说明；需在产品发布前核实版本和分发边界 | 本地/初期部署编排 |
| Nginx | 计划引入 | HTTPS、反向代理和静态资源服务 | 设计文档部署章节；`docs/implementation-roadmap.md` | BSD-like；需在产品发布前核实当前版本 | 反向代理与静态资源服务 |
| Hono + Cloudflare Workers + D1 | 实际过渡 | 当前认证过渡 API | `apps/api/src/index.ts`、`apps/api/wrangler.toml`、`apps/api/migrations/`；仅为过渡入口，不新增正式业务能力 | 需按各组件逐一核实：Hono（MIT）、Cloudflare Workers/D1 平台条款、Wrangler（MIT/Apache-2.0，待核） | 旧认证兼容层与本地测试 |

## 三、领域模型与产品设计借鉴

| 项目/技术 | 状态 | 当前已知用途 | 本项目出现位置 | 预计许可证/许可说明 | 借鉴/使用内容 |
| --- | --- | --- | --- | --- | --- |
| Medusa | 仅借鉴 | 商品目录、营销活动、领域模块组织 | `apps/server/src/modules/catalog/`、`apps/server/src/modules/campaigns.ts`、`apps/server/src/modules/campaign-state.ts`；不引入购物车、支付和结算 | MIT；需在产品发布前核实当前许可证 | Catalog/Campaign 模块边界与业务建模 |
| Saleor | 仅借鉴 | 多组织、多渠道、团队和 RBAC 模型 | `apps/server/src/modules/rbac/`、`apps/server/src/modules/workspaces/`、`apps/server/migrations/postgres/0010_rbac_audit.sql`；不采用其完整 GraphQL 架构 | BSD-3-Clause；需在产品发布前核实当前许可证 | Workspace、RBAC、组织与权限边界 |
| Apache Superset | 仅借鉴 | 指标、维度、时间筛选和漏斗分析思路 | `apps/server/src/modules/analytics.ts`、`apps/web/src/features/analytics/analytics-data.ts`；不开放任意 SQL | Apache-2.0；需在产品发布前核实当前版本 | 指标定义和聚合分析思路 |
| Metabase | 仅借鉴 | 运营人员易用看板、保存视图、导出报告 | 营销分析、财务看板和报表导出规划 | AGPLv3/open-source 版本差异需核实；当前不嵌入完整 BI 引擎，发布前单独评估部署/分发边界 | 看板与报告交互思路 |
| Dify | 仅借鉴/后期评估 | Prompt 版本、AI 编排、人工审核节点 | `apps/server/src/modules/workflows.ts`、`apps/server/src/modules/generation-tasks.ts`、`apps/server/src/modules/reviews.ts`；不作为核心业务状态源 | Dify 开源版许可证需核实；不嵌入为核心业务平台，若未来部署需单独评估 | 生成编排、审核节点与工作流状态思路 |
| ComfyUI | 后期评估 | 可组合图像/视频生成节点 | 设计文档 P2 评估项；当前不强依赖 | GPL 类或项目当前许可证需核实；如引入需单独评估是否只作为外部执行引擎、不在产品中分发 | 可选 AI 执行引擎 |
| Temporal | 后期评估 | 长流程恢复、补偿和复杂编排 | 设计文档 P2/P3 评估项 | 项目当前许可证需核实；当前不引入 | 长流程编排能力评估 |

## 四、许可核实待办

发布或正式部署前至少需要完成：

1. 对每个“实际引入”/“计划引入”项目固定版本，并记录许可证全文和适用条款。
2. 对 `Redis`、`MinIO`、`Metabase`、`Dify`、`ComfyUI`、`Temporal` 等可能存在源码可用许可证限制或 AGPL/SSPL/RSAL 边界的项目，单独记录部署形态、是否网络服务、是否复制源代码、是否捆绑分发。
3. 对“仅借鉴”项目补录参考仓库 URL、参考日期、未复制代码声明和替代方案。
4. 如发现从 AGPL/GPL 项目复制代码、配置或算法，在合并前停止并转法务审查。
5. 每次依赖升级后同步更新本记录中的版本和许可证结论。
