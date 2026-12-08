# 服务端模式开发上手

> 配置说明已更新：服务不再读取 `.env`。当前初始化和配置管理以 `postgresql-runtime-configuration-2026-12-08.md` 及 `source-distribution.md` 为准。下文保留的环境变量示例仅用于说明配置字段，不是当前启动入口。

## 完整源码开发入口

在仓库根目录执行 `npm run dev`，使用当前工作区源码启动前端、API、队列 Worker 和视频下载 Worker：

- 开发页面：`http://127.0.0.1:5173`，API 通过 Vite 同源代理访问 `4000`。
- 前端使用 Vite 热更新；后端及共享包源码变化后，先通过 IPC 等待旧 API/Worker 退出，再重新加载源码。不会启动 `dist` 或 `.local-release-*`。
- `npm run dev:status` 查询运行状态，`npm run dev:stop` 停止开发进程。
- 修改 PostgreSQL 启动配置后重启服务；新增数据库迁移仍需执行 `npm run db:migrate:server`。不自动执行 seed。

首次切换前执行 `npm run service:stop`，停止旧发布服务，避免新旧 Worker 双开。发布模式的 `4173`/公网入口在此期间不可用。已占用的开发端口不会被启动器强行清理。

PostgreSQL、Redis、MinIO 和语音网关是独立基础服务，应先就绪。可分别使用现有的 `npm run db:ensure-local`、`npm run dev:redis`、`npm run dev:storage` 和 `npm run speech:start`。启动器不重置数据库或重建存储。

## 目标

让前端 `@longdao/web` 从内置 mock 数据切换到真实后端 `@longdao/server`，用于本地联调、功能验收和端到端验证。

前端 API 模式由 `apps/web/src/services/api-client.ts` 决定：

```ts
export const apiMode: ApiMode = import.meta.env.VITE_API_MODE === 'server' ? 'server' : 'mock';
```

只有设置 `VITE_API_MODE=server` 时才使用真实服务端接口，否则继续使用 mock。

服务端认证客户端的基础地址与 API 客户端一致：

```ts
baseUrl: import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:4000'
```

## 整体架构流程

```text
Browser
  └── Vite React App (@longdao/web)
        │  apiMode = server
        │  baseUrl = VITE_API_BASE_URL
        ▼
Fastify API Server (@longdao/server)
        │  PostgreSQL: DATABASE_URL
        │  Redis optional: REDIS_URL / ENABLE_WORKERS
        ▼
PostgreSQL business data / Redis queues
```

前端通过统一 API 边界 `apiClient` 调用服务端，服务端读取 PostgreSQL 返回数据。Redis 未配置时，主 API 服务仍可运行，但与异步队列相关的生成任务和 worker 能力会跳过。

## 必需服务

- **PostgreSQL**：必需。用于 migrations、seed 数据和业务接口查询。
- **Redis**：可选。用于 BullMQ 队列和 worker；不配置时异步生成能力不可用，worker 跳过。

## 后端启动步骤

### 1. 安装依赖

在仓库根目录执行：

```bash
npm install
```

### 2. 准备 PostgreSQL

创建本地数据库，例如 `longdao_commerce`。

示例 `DATABASE_URL`：

```text
postgresql://YOUR_DB_USER:YOUR_URL_ENCODED_PASSWORD@127.0.0.1:5432/YOUR_DATABASE
```

注意：密码中的特殊字符需要 URL 编码，例如 `!` 写为 `%21`。

可以根据平台设置环境变量。例如 PowerShell：

```powershell
$env:DATABASE_URL = 'postgresql://YOUR_DB_USER:YOUR_URL_ENCODED_PASSWORD@127.0.0.1:5432/YOUR_DATABASE'
```

也可以把该值放入根目录 `.env` 中，但不要提交真实凭据。

### 3. 执行数据库迁移

```bash
npm run migrate --workspace @longdao/server
```

该命令运行 `apps/server/src/migrations/run.ts`。

### 4. 写入本地种子数据

```bash
npm run seed:local --workspace @longdao/server
```

该命令运行 `apps/server/src/migrations/seed-local.ts`，会创建演示工作区、平台管理员账号、商品、素材、视频、活动和生成任务等本地演示数据。

### 5. 启动后端开发服务

```bash
npm run dev --workspace @longdao/server
```

默认监听 `http://127.0.0.1:4000`，服务端实际绑定 `0.0.0.0`，端口可通过 `PORT` 覆盖。Web 默认 CORS 允许来源为 `http://127.0.0.1:4174`；如果前端跑在 `http://localhost:5173`，需要设置：

```powershell
$env:WEB_ORIGIN = 'http://localhost:5173'
```

## 前端服务端模式启动步骤

### 1. 创建前端环境配置

先复制示例文件：

```bash
Copy-Item apps/web/.env.server.example apps/web/.env.local
```

如果 Web 服务端地址不是默认值，编辑 `.env.local` 中的 `VITE_API_BASE_URL`。

### 2. 启动前端开发服务

```bash
npm run dev --workspace @longdao/web
```

前端默认由 Vite 启动。初始化后需要确认以下变量已生效：

```text
VITE_API_MODE=server
VITE_API_BASE_URL=http://127.0.0.1:4000
```

## 登录凭据

本地种子账号：

```text
邮箱：admin@longdao.local
密码：admin123
```

在前端登录页使用该账号即可验证服务端会话、workspace 隔离和权限路由。

## Mock 与 Server 模式区别

- **Mock 模式**：前端使用 `apps/web/src/services/api-client.ts` 中的 mock 客户端，不依赖后端、PostgreSQL 或网络，适合纯 UI 开发。
- **Server 模式**：前端使用 `serverApi` 和 `serverAuth`，请求真实 Fastify 服务端，需要后端和 PostgreSQL 正常运行。
- 除 `VITE_API_MODE` 外，认证、业务查询和页面行为由同一 API 边界切换，页面侧无需改代码。
- 服务端模式下，未正确设置 CORS、数据库或环境变量时，会出现 403、503 或接口错误，需要按常见问题排查。

## 健康与系统接口

### 健康检查

```text
GET /api/health
```

返回服务名、数据库状态和整体健康态。数据库不可用时会返回 503。

### 队列系统状态

```text
GET /api/v1/system/queues/status
```

需要平台管理员会话，返回 Redis 配置状态、worker 启用状态和队列名列表。

### Outbox 重放

```text
POST /api/v1/system/outbox/replay
```

用于重放 `outbox_events` 中失败或 dead 状态的事件，需要平台管理员会话，并要求 Redis 和数据库均已配置。

## 验证命令

无需在本任务中全部执行；以下命令用于服务端模式接入后的验证。

### 前后端类型检查

```bash
npm run typecheck --workspace @longdao/web
npm run typecheck --workspace @longdao/server
```

也可以在根目录执行整体类型检查：

```bash
npm run typecheck
```

### Web 单元测试

```bash
npm run test --workspace @longdao/web
```

### Playwright E2E

```bash
npm run test:e2e --workspace @longdao/web
```

Playwright 默认启动 Vite 开发服务到 `http://127.0.0.1:4173`。若要覆盖默认地址可设置 `PLAYWRIGHT_BASE_URL`。

## 常见问题

### CORS / `403 ORIGIN_DENIED`

后端只允许与 `WEB_ORIGIN` 匹配的前端来源。默认值是 `http://127.0.0.1:4174`。

如果前端地址不同，例如 `http://localhost:5173`，需要设置：

```powershell
$env:WEB_ORIGIN = 'http://localhost:5173'
```

再重新启动后端。跨域登录、查询等请求如果来源不匹配会被拦截。

### PostgreSQL 密码编码

`DATABASE_URL` 是标准 PostgreSQL URL。密码里如果包含 `!@#%` 等字符，要把特殊字符进行百分号编码。

例如原密码 `<YOUR_DATABASE_PASSWORD>` 写为：

```text
postgresql://YOUR_DB_USER:YOUR_URL_ENCODED_PASSWORD@127.0.0.1:5432/YOUR_DATABASE
```

如果使用 `.env` 文件，不要提交真实密码。

### Redis 缺失行为

Redis 未配置时，`GET /api/v1/system/queues/status` 会显示 Redis `disabled`。

`ENABLE_WORKERS=true` 但未设置 `REDIS_URL` 时，服务启动会输出：

```text
[workers] Redis is not configured; skipping BullMQ worker registration.
```

这表示：

- 异步生成任务不会被 worker 推进。
- 与队列相关的处理能力不可用。
- 普通 API、数据库查询和登录仍可在 PostgreSQL 正常时工作。

需要启用异步能力时，设置：

```powershell
$env:REDIS_URL = 'redis://127.0.0.1:6379'
$env:ENABLE_WORKERS = 'true'
```

然后重新启动服务端。
