# 智能带货平台 Demo

## 项目说明

本仓库包含智能带货平台的产品原型 Demo 和逐步建设中的正式工程。当前正式工程处于 Phase 1，优先建立可维护的基础架构，再逐步迁移业务能力。

## 当前 Demo 说明

- `D:\work\智能带货平台\demo\index.html`：现有纯前端单页 Demo，无需安装依赖。
- `D:\work\智能带货平台\docs\智能带货平台开发需求文档.docx`：正式开发需求文档。
- `D:\work\智能带货平台\docs\智能带货平台开发需求文档.pdf`：便于预览和评审的 PDF 版。

启动 Demo：

```powershell
python -m http.server 4173 --directory "D:\work\智能带货平台\demo"
```

然后打开 `http://127.0.0.1:4173`。Demo 使用模拟数据，不调用真实平台 API；它是产品原型和视觉/交互回归参考，不能替代正式系统。
Demo 交互包括：

- 左侧导航切换工作台、自动选品、爆款视频、AI 创作台、智能投流和营销分析。
- 自动选品支持商品搜索与加入项目反馈。
- 爆款视频支持收藏反馈。
- AI 创作台支持脚本编辑、模拟上传和生成任务反馈。
- 智能投流支持规则开关、创建计划和止损反馈。
- 营销分析支持采纳放量建议反馈。

## 正式工程目录

- `apps/web/`：未来正式前端，React + TypeScript + Vite。
- `apps/api/`：未来正式后端，Cloudflare Workers + Hono + TypeScript。
- `apps/api/migrations/`：Cloudflare D1 migration。
- `packages/contracts/`：前后端共享 API 契约和类型。
- `packages/domain/`：稳定的领域模型和业务规则。
- `scripts/`：本地开发与工程脚本。
- `tests/`：自动化测试。
- `demo/`：产品原型和回归参考，保持与正式系统隔离。

## 本地开发方式

安装依赖：

```powershell
npm install
```

启动正式前端：

```powershell
npm run dev:web
```

启动正式 API（另一个终端）：

```powershell
npm run dev:api
```

API 健康检查地址：`http://127.0.0.1:8787/api/health`。

### 本地 D1

当前只允许使用本地 D1，不连接生产数据库：

```powershell
npm run db:migrate:local --workspace @longdao/api
npm run db:seed:local --workspace @longdao/api
```

Wrangler 配置中的全零 UUID 是仅供本地开发使用的占位值，本项目当前未创建或访问远程 D1。

### 正式 MySQL 数据库（Phase 1-04A）

正式业务数据库目标为 `smart_commerce`。MySQL 配置只通过环境变量提供，模板见 `.env.example`；真实 `.env`、密码和完整连接字符串不会提交到 Git。当前 API 运行目标仍是 Cloudflare Workers，项目已建立不绑定具体驱动的 Database Adapter / Repository 边界和独立的 MySQL migration 目录，但当前没有配置可供 Workers 使用的 MySQL HTTP/HTTPS transport，因此不会伪造 MySQL 连接，也不会把 D1 伪装成 MySQL。

本地 Node.js 检查和 migration 命令：

```powershell
npm run db:check:mysql
npm run db:migrate:mysql
```

当 `DB_HOST`、`DB_USER`、`DB_PASSWORD` 未配置时，连接检查会安全跳过；配置齐全且本地安装了可选的 `mysql2` 驱动后，才会执行真实 MySQL 查询。上述脚本不会输出密码，也不会默认猜测账号。`apps/api/migrations/mysql/` 与历史 `apps/api/migrations/`（D1）分开维护，使用 `schema_migrations` 按版本记录已应用的 MySQL migration。
### 本地认证用户

认证集成测试和手工登录验证需要通过环境变量显式提供本地密码。密码不会写入仓库、README 或数据库明文：

```powershell
$env:LOCAL_AUTH_PASSWORD = '<仅本地临时密码>'
npm run db:create-local-user
```

该脚本仅创建或更新本地 `dev_admin` 用户，并将 PBKDF2 密码哈希写入本地 D1。完成验证后可清理本地数据库状态；不要将此密码用于生产。

## Demo 与正式系统的关系

`demo/index.html` 及配套资源是产品原型和视觉/交互回归参照。`apps/web` 和 `apps/api` 是后续逐步建设的正式系统入口。工程化改造不得以重写 Demo 为代价；当前认证 API 也不会修改 Demo 的业务逻辑。

## 验证命令

```powershell
npm run typecheck
npm run build:web
npm run build:api
$env:LOCAL_AUTH_PASSWORD = '<仅本地临时密码>'
npm test
```

`build:api` 使用 Wrangler 的 `--dry-run` 进行本地打包检查，不会部署到 Cloudflare。认证集成测试使用 `wrangler dev --local` 和本地 D1，不使用 `--remote`，也不会部署生产环境。

## 当前 Phase 1 开发计划

1. **Phase 1-01：工程初始化与版本控制基础**（已完成）
2. **Phase 1-02：D1 数据库基础设施与认证基础数据模型**（已完成）
3. **Phase 1-03：认证业务实现（Login / Logout / Me / Session）**（已完成）
4. **Phase 1-04A：正式 MySQL 数据库接入准备**（当前阶段）
5. Phase 1-04：用户、角色、权限管理与 RBAC middleware
6. Phase 1-05：正式前端 App Shell、登录页和 API 接入
7. Phase 1-06：基础业务实体、业务工作流、异常处理、日志和测试完善

当前阶段不实现 RAG、MCP、Agent、A2A、BI、复杂 AI 能力、大模型业务能力、商品/视频业务 API 或真实投放接口。
