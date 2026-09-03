# 智能带货平台 Demo

## 文件

- `D:\work\智能带货平台\demo\index.html`：纯前端单页 Demo，无需安装依赖。
- `D:\work\智能带货平台\docs\智能带货平台开发需求文档.docx`：正式开发需求文档。
- `D:\work\智能带货平台\docs\智能带货平台开发需求文档.pdf`：便于预览和评审的 PDF 版。

## 启动

在 PowerShell 中执行：

```powershell
python -m http.server 4173 --directory "D:\work\智能带货平台\demo"
```

然后打开 `http://127.0.0.1:4173`。

## Demo 交互

- 左侧导航切换工作台、自动选品、爆款视频、AI 创作台、智能投流和营销分析。
- 自动选品支持商品搜索与加入项目反馈。
- 爆款视频支持收藏反馈。
- AI 创作台支持脚本编辑、模拟上传和生成任务反馈。
- 智能投流支持规则开关、创建计划和止损反馈。
- 营销分析支持采纳放量建议反馈。

Demo 使用模拟数据，不调用真实平台 API。

## 正式工程初始化（Phase 1）

本项目目前同时保留两部分：

- `demo/`：现有产品原型和回归参考，继续保持原样，不作为正式系统代码继续堆叠。
- `apps/web/`：未来正式前端，当前为 React + TypeScript + Vite 的最小工程骨架。
- `apps/api/`：未来正式后端，当前为 Cloudflare Workers + Hono + TypeScript 的最小 API 骨架。
- `packages/contracts/`：未来存放前后端共享的 API 契约和类型。
- `packages/domain/`：未来存放稳定的领域模型和业务规则。
- `scripts/`：工程脚本目录。
- `tests/`：测试目录。

本轮完成的是 **Phase 1-01：工程初始化与版本控制基础**，没有迁移或修改现有 Demo，也没有连接数据库、实现认证或部署 Cloudflare。

### 本地开发

在项目根目录执行：

```powershell
npm install
npm run dev:web
```

正式前端默认由 Vite 提供本地开发服务。API 骨架可以在另一个终端执行：

```powershell
npm run dev:api
```

API 健康检查地址：`http://127.0.0.1:8787/api/health`。

### 基础验证

```powershell
npm run typecheck
npm run build:web
npm run build:api
```

其中 `build:api` 使用 Wrangler 的 `--dry-run` 进行本地打包检查，不会部署到 Cloudflare。

### Demo 与正式系统的关系

`demo/index.html` 及其配套资源是产品原型和视觉/交互回归参考；`apps/web` 和 `apps/api` 是后续逐步建设的正式系统入口。两者在当前阶段刻意隔离，以降低工程化初始化对现有 Demo 的影响。

### 当前 Phase 1 开发计划

1. **Phase 1-01：工程初始化与版本控制基础**（本轮）
2. Phase 1-02：用户、登录/退出、Session 与基础权限模型
3. Phase 1-03：数据库迁移、基础业务实体和后端 API
4. Phase 1-04：正式前端 App Shell、基础页面和 API 接入
5. Phase 1-05：基础业务工作流、异常处理、日志与测试

当前阶段暂不实现 RAG、MCP、Agent、A2A、BI、复杂 AI 能力或大模型业务能力。

### 本地 D1 基础设施

本阶段为 `apps/api` 配置了本地 D1 binding：

- binding：`DB`
- 本地数据库名：`longdao-dev`
- migration 目录：`apps/api/migrations/`
- 开发 seed：`scripts/seed-auth.sql`

Wrangler 配置中的全零 UUID 是仅供本地开发使用的占位值，本轮没有创建或访问远程 D1 数据库。

从项目根目录执行：

```powershell
npm run db:migrate:local --workspace @longdao/api
npm run db:seed:local --workspace @longdao/api
```

也可以直接运行：

```powershell
cd apps/api
npx wrangler d1 migrations apply longdao-dev --local
npx wrangler d1 execute longdao-dev --local --file ../../scripts/seed-auth.sql --yes
```

`/api/health` 会执行最小数据库连通性检查：本地 D1 可用时返回 `database: "connected"`；没有绑定或检查失败时返回 `database: "unavailable"`，不会泄露数据库内部错误。
