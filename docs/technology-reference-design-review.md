# 技术参考设计审查

审查对象：`2026-09-09-platform-technology-reference-design.md`

## 结论

设计总体合理，适合作为“模块化单体 + 自有服务器”的长期基线。核心链路、领域边界、租户隔离、异步任务、审计和逐阶段迁移方向都成立，尤其是暂不拆微服务、不把 Cloudflare 作为正式运行时、先完成 React 可演示闭环的取舍是正确的。

但文档把 P0、P1、P2 的目标混在同一份最终架构中。若一次性按全文实施，会过早引入太多基础设施和状态方案，增加迁移风险。当前最需要修正的是实施顺序和契约边界，而不是继续增加技术栈。

## 生产化结论（2026-09-09）

这份设计可以作为完整智能带货平台的生产基线，但它描述的是目标架构，不是当前完成度。当前仓库已经具备 React 页面、工作流状态、Mock service、操作日志和认证/租户研究代码；生产业务仍缺少以下可上线前置条件：

| 领域 | 当前状态 | 生产化门槛 |
| --- | --- | --- |
| Web | React/Vite 页面闭环，Mock API | API adapter 可切换真实服务，TanStack Query 管服务端数据，关键链路 Playwright E2E |
| API | Hono/Workers/D1 认证过渡层 | 自有服务器 NestJS/Fastify 模块化单体，统一 `/api/v1`、OpenAPI、错误结构、分页和幂等 |
| 数据库 | D1 认证表，MySQL 仅有认证迁移 | PostgreSQL 业务表和 migration，所有业务记录带 `workspace_id`，JSONB/指标索引、备份和回滚演练 |
| 租户/RBAC | 有认证上下文和隔离研究，前端仍是演示角色 | Workspace、Membership、RoleBinding、Brand 授权、reviewer 角色和后端资源级校验 |
| 任务 | 页面内 Mock 异步状态 | 持久化 generation task、幂等键、重试/超时/取消、BullMQ + outbox、失败重跑 |
| 资产 | 固定 Mock URL | MinIO/S3 临时 URL、权限、转码状态、生命周期和清理策略 |
| 平台接入 | Mock 数据 | 官方授权 Adapter、token 加密、回调、限流、同步延迟和失败补偿 |
| 审计 | 浏览器 localStorage 操作日志 | 服务端不可变 audit log，记录主体、Workspace、资源、命令、结果和 requestId |

因此当前项目可以称为“可演示的 React 产品骨架”，不能称为“已完成的完整平台”。完成 P0 只能证明流程可验收；至少完成 P1 的真实 API、租户隔离、数据库、任务可靠性和审计后，才适合进入内部试用；真实平台 Adapter、AI Provider 和运营自动化属于 P2。

## 应保留的设计

- 采用模块化单体，按 `catalog`、`video-materials`、`content-generation`、`campaigns`、`analytics`、`finance`、`assets`、`organizations`、`rbac`、`audit` 划分边界。
- 前端页面只负责编排，业务数据通过 service，跨页状态通过统一 store；这与当前 React 拆分方向一致。
- 正式业务使用自有服务器，NestJS/Fastify、PostgreSQL、Redis、BullMQ、MinIO/S3 和 Nginx 作为后续阶段目标，不应反向污染当前 Mock 前端。
- 所有业务数据带 `workspace_id`，后端 Guard、Service、Repository 三层都做租户校验。
- 生成任务使用统一状态、幂等键、超时、重试、失败原因和成本记录；投流状态通过后端命令变更，前端不能直接写任意状态。
- 金额使用 Decimal 或最小货币单位整数，数据库时间使用 UTC，审计日志不可变更。
- 保留 Demo 作为不可变的视觉和交互回归基准。

## 需要调整的地方

### 1. 前端状态不要同时引入三套方案

文档同时提出 TanStack Query、Zustand、React Hook Form/Zod，而当前仓库使用自定义 `PlatformStateProvider`、Mock API 和受控表单。建议按边界引入：

- P0 继续使用当前 Provider 和 service，先完成页面拆分与功能回归。
- P1 真实 API 接入时引入 TanStack Query，负责服务端列表、缓存和失效。
- 只有跨页面的工作空间、工作流草稿和角色状态才使用 Zustand，避免把所有本地状态搬进全局。
- 复杂投流表单达到真实字段规模后再引入 React Hook Form + Zod；当前简单表单不需要提前增加依赖。
- TanStack Table 只用于商品、素材、投流和财务的高密度数据表，不要为了当前几列演示表引入。

### 2. 领域类型需要先统一

当前代码同时存在 `PersistedWorkflow`、`WorkflowState`、`AdflowCampaign` 和 `CampaignSummary`，且状态值有中文展示状态与英文领域状态两套表达。应尽快建立：

- 领域状态：`draft | pending_review | approved | active | paused | completed | failed | rejected`。
- 页面展示状态：只在 adapter 或组件中映射为中文。
- `Campaign`、`CampaignDraft`、`CampaignSummary` 的单向转换函数。
- 裂变任务、投流计划和审核动作的命令类型。

在统一前不要继续向页面增加状态字段，否则会扩大迁移成本。

### 3. 角色模型和当前实现有差距

设计新增 `reviewer`，当前前端角色只有四类。需要先决定 reviewer 是独立登录角色、临时能力，还是平台管理员的受控权限；建议作为独立角色保留，并在权限矩阵、导航、动作权限和后端 Guard 中同时落地。前端路由守卫只能改善体验，不能承担安全边界。

### 4. 异步任务设计要分阶段实现

P0 使用 Mock Repository + 定时器模拟任务是合理的，但必须把任务接口固定为 `create/get/retry/cancel`，页面不要依赖定时器。P1 再接 BullMQ，并通过 outbox 解决业务事务提交成功但队列消息丢失的问题。Temporal 和 ComfyUI 不应在 P1 前进入核心路径。

### 5. 多租户必须早于真实业务数据

当前 React 主要是单工作空间演示。进入后端开发前应先完成 Workspace、Membership、RoleBinding、Brand 授权和当前 Workspace 会话上下文，否则后续给每张业务表补租户字段会产生大规模返工。

### 6. 文档中的部署部分不属于当前拆分任务

PostgreSQL、Redis、MinIO/S3、Docker Compose 和 Nginx 是自有服务器阶段的目标方案。图片和视频二进制不进入 PostgreSQL，`assets` 只保存对象键、校验和、尺寸、时长、处理状态与权限所属。当前前端拆分不应修改 Cloudflare 过渡 API，也不应因为目标架构提前引入服务器依赖。

## GitHub 项目借鉴建议

下表按“借鉴边界”评估，许可证和仓库版本在真正引入前仍需重新核验。

| 项目 | 适合借鉴 | 不建议直接引入 | 许可证关注 |
| --- | --- | --- | --- |
| Ant Design Pro | 后台布局、菜单、权限路由、用户区 | 不替换现有品牌 UI，不复制整套业务页面 | MIT，适合作为交互参考 |
| Refine | 资源列表、筛选/详情边界、数据 Provider 思路 | 当前项目不需要完整框架和资源约定 | MIT，适合参考 service 边界 |
| Medusa | 商品目录、领域模块和营销活动拆分 | 不需要商城购物车、支付、结算 | MIT，适合参考 catalog/campaigns |
| Saleor | 组织、渠道、团队和 RBAC 模型 | 不采用完整 GraphQL 和电商后台 | BSD-3-Clause，适合参考租户模型 |
| Apache Superset | 指标、维度、时间筛选和聚合思路 | 不开放任意 SQL，不嵌入完整 BI | Apache-2.0，适合参考 analytics model |
| Metabase | 运营看板、保存视图、导出体验 | 不作为平台内嵌 BI 引擎 | AGPL-3.0，部署和分发前需单独评估 |
| BullMQ | 队列、重试、延迟、进度和失败重跑 | 不让 HTTP 请求同步等待任务 | MIT，适合 P1 Worker |
| MinIO | 对象存储、分片上传、临时 URL | 不把视频二进制写入 MySQL | 服务端许可证需按采用版本核验 |
| Dify | Prompt 版本、模型编排、人工审核节点 | 不嵌入为核心业务平台 | Apache-2.0，适合参考 content-generation |
| ComfyUI | 可组合生成节点和模型工作流 | 不作为主 API、主数据库或业务状态源 | GPL-3.0，集成和分发边界需谨慎 |
| Temporal | 长流程恢复、补偿和复杂编排 | 第一阶段不引入，避免重复建设任务系统 | MIT，后期按任务复杂度评估 |

推荐优先级是：先参考 Refine/Medusa/Saleor 的边界，再实现自有 service 和权限；P1 使用 BullMQ；只有指标复杂度明显上升时再参考 Superset/Metabase；AI 生成流程稳定后再评估 Dify/ComfyUI/Temporal。

## 当前仓库差距

- React 页面拆分已基本完成，但 `ProductSelectionPage`、`VideoMaterialsPage`、`ContentFissionPage` 和 `AdflowPage` 仍需要继续收紧领域类型。
- 当前 Mock API 已有 products、videos、content、campaigns、analytics 接口，但还没有统一的分页响应、requestId、业务错误结构和 Idempotency-Key。
- 当前前端有工作流本地持久化和操作日志，但还没有 Workspace、Membership、审核角色、后端审计和资源级授权。
- 当前投流演示状态仍是中文状态转换，尚未实现设计文档中的 `pending_review -> approved -> active` 状态机。
- 当前分析页面已有展示组件，但指标服务、数据更新时间、币种、归因窗口、退款处理和成本明细还未形成正式契约。
- 当前 `apps/api` 仍为 Cloudflare/Hono/D1 过渡实现，这与设计文档一致，不应被误认为最终后端。
- 文档中的 P0 验收包含两个 Workspace 隔离夹具，但当前前端只有单一演示 Workspace 和角色切换，尚未满足该验收条件。
- 当前 `apiClient` 仍直接导出 Mock API，尚未具备按环境变量切换 Mock/Server、统一 requestId 和业务错误的 adapter。
- 当前操作日志写入浏览器 localStorage，只适合维护和演示追踪，不能替代服务端审计，也不能作为合规或安全证据。

## 建议实施顺序

1. 完成当前 React 页面拆分、类型收敛、Mock service 契约和完整 Vitest/Playwright 回归。
2. 建立 `packages/contracts` 的 Workspace、Campaign、GenerationTask、AnalyticsReport 和错误响应类型。
3. 在自有服务器建立 NestJS 模块化单体，先实现 auth、workspace、rbac 和 catalog。
4. 接入 PostgreSQL 后先完成租户字段、Membership、审计和会话 Workspace 上下文。
5. 接入 campaigns、content-generation、analytics；前端通过 API adapter 切换 Mock/Server。
6. 再引入 Redis、BullMQ、对象存储和 outbox，替换进程内任务模拟。
7. 最后按真实平台授权情况增加 Adapter，不把爬虫或未授权接口作为正式依赖。

上线前增加一条硬门槛：必须用两个 Workspace 的真实数据库夹具跑通登录、商品列表、内容任务、审核和投流主链路，并证明跨 Workspace 读取被拒绝、过期授权被拒绝、失败任务可以重试、审计记录可追溯；仅通过前端测试或 Mock API 不算完成。

这个顺序能保留现有 UI 和页面调用边界，同时让后续服务器建设不需要重写 React 页面。
