# AI_DH · 智能带货平台

面向品牌、电商运营和内容团队的智能带货协作平台，覆盖商品选品、内容裂变、视频素材、投流管理、数据分析、工作流审核和 AI 生成任务等核心场景。

本仓库同时保留产品原型和正式工程：`demo/` 用于快速体验与视觉回归，`apps/web/`、`apps/server/` 和共享包用于持续建设可维护的正式系统。

> 当前项目处于持续开发阶段。部分平台连接、AI 模型和对象存储能力需要配置真实服务后才能使用；未配置凭据时，开发环境会优先使用明确标记的 Mock 数据，不会伪造真实平台结果。

## 主要能力

- **工作区与权限**：组织、工作区、成员、角色、品牌授权和审计日志。
- **商品与选品**：商品目录、分类、渠道、达人、选品快照及可扩展的数据源适配器。
- **内容与素材**：视频素材、素材处理、内容裂变、AI 生成任务和生成版本管理。
- **投流与营销**：广告账户、投流计划、预算、规则和平台指标同步。
- **工作流与审核**：工作流编排、步骤执行、审核中心和任务状态跟踪。
- **经营分析**：经营概览、财务、活动表现、平台指标、导出和 AI 成本分析。
- **基础设施**：PostgreSQL、Redis/BullMQ、Outbox 事件、S3 兼容对象存储和平台适配器。

## 技术栈

- **前端**：React 19、TypeScript、Vite、React Router、TanStack Query/Table、Zustand、React Hook Form、Zod、ECharts。
- **正式后端**：Node.js 22.12+、TypeScript、Fastify、PostgreSQL、Redis、BullMQ、AWS SDK S3。
- **兼容 API 层**：Cloudflare Workers、Hono、D1、Wrangler。
- **测试**：Vitest、Testing Library、Playwright、Node.js Test Runner。
- **工程管理**：npm workspaces、共享 TypeScript contracts/domain 包。

## 项目结构

```text
.
├─ apps/
│  ├─ web/                 # React + Vite 正式前端
│  ├─ server/              # Fastify 正式业务后端
│  └─ api/                 # Cloudflare Workers/Hono 兼容 API 层
├─ packages/
│  ├─ contracts/           # 前后端共享 API 契约和类型
│  └─ domain/              # 领域模型与业务规则
├─ demo/                   # 纯前端产品原型和交互参考
├─ tests/                  # 后端、领域和跨模块测试
├─ scripts/                # 数据库、认证和本地开发辅助脚本
├─ 爬取抖音百应/           # 百应采集器源码、依赖和测试，不含登录态与采集产物
├─ douyin-text-extract/     # 抖音视频提取工具源码，不含本机输出
├─ docs/                   # 需求、架构、开发、部署和维护文档
├─ .env.example            # 仅旧环境一次性导入模板，不参与服务启动
└─ package.json            # Workspace 根配置和常用命令
```

## 环境要求

独立部署与采集脚本交付边界见 [源码交付与独立部署](docs/source-distribution.md)。拉取源码不包含原部署者的数据库、密钥、登录态或采集数据，必须配置自己的服务和账号。

- Node.js `>= 22.12.0`
- npm `11.x`（项目使用 npm workspaces）
- 正式后端本地开发：PostgreSQL
- 异步任务：Redis
- 图片/视频资产：MinIO 或其他 S3 兼容对象存储（可选）
- Cloudflare API 层开发：Wrangler 及对应 Cloudflare 资源（可选）

## 快速开始

### 1. 安装依赖

```bash
npm install
```

### 2. 初始化 PostgreSQL 配置

应用配置不再从 ".env" 或 Vite 环境文件读取。首次部署前，通过受信任的密钥管理器把配置以 JSON 写入标准输入，再执行一次导入：

```powershell
Get-Content .\secure-config-export.json -Raw | npm run config:import -- --from=-
```

导入数据中的 "DATABASE_URL" 和 "SETTINGS_ENCRYPTION_KEY" 用于建立受 ACL 保护的本机 bootstrap 文件；其余应用配置加密后写入 PostgreSQL。导入完成后，删除自行导出的临时明文文件，并用 "npm run config:list" 仅查看配置键名和更新时间。后续修改用 "npm run config:set -- --key=配置键名"，值通过标准输入传入；修改后重启服务。

迁移旧环境时可显式运行 "npm run config:import -- --from=.env"。这只是一次性迁移入口，服务启动、开发服务器和前端构建都不会读取 ".env"。PostgreSQL 连接地址、配置解密主密钥及独立账号恢复材料必须留在数据库之外的受保护 bootstrap/密钥管理器中，否则数据库不可用时无法连接，数据库单独泄露时也无法解密配置。

### 3. 启动前端

```bash
npm run dev:web
```

### 4. 启动正式后端

先准备 PostgreSQL，然后执行迁移和本地种子：

```bash
npm run db:ensure-local
npm run db:migrate:server
npm run db:seed:server
npm run dev:server
```

本机已有 MinIO 数据时，后端启动会自动检查存储；也可以单独检查：

```bash
npm run dev:storage
```

后端从 PostgreSQL 读取平台存储凭据，固定使用原有 `.local/minio/data` 目录，并在监听端口前校验存储桶。服务未启动时自动启动；本项目的 MinIO 凭据不匹配时自动重启并保留数据；运行中短暂断连时合并恢复请求并重试。不会管理其他项目或远程存储，也不会创建空素材库。使用 `LOCAL_STORAGE_AUTO_START=false` 可关闭自动管理，单独执行 `npm run dev:storage` 仅检查或启动，不自动修正已运行服务。

素材封面使用带工作区鉴权的固定地址，每次访问获取新签名，不依赖持久化的临时链接。播放器在签名到期前自动续期，保留播放进度；加载失败有有限自动重试，并在网络恢复或返回页面时重新检查。真实文件缺失与存储暂时不可达分别报错，不会把存储故障描述成需要重新上传。

### 5. 启动兼容 API 层（可选）

```bash
npm run dev:api
```

### 6. 体验产品原型（可选）

`demo/` 不依赖正式后端，可直接启动静态服务器：

```bash
python -m http.server 4173 --directory demo
```

然后访问 `http://127.0.0.1:4173`。

## 常用命令

```bash
# 构建全部工作区
npm run build

# 分别构建
npm run build:web
npm run build:server
npm run build:api

# 类型检查
npm run typecheck
npm run typecheck:web
npm run typecheck:server

# 前端单元测试和 E2E 测试
npm run test:web
npm run test:e2e

# 运行后端与跨模块测试
npm test
```

集成测试需要隔离 PostgreSQL、Redis 或外部服务；不得将测试指向正式业务数据库。首次运行前请先阅读 `docs/local-postgres-quickstart.md` 和相关测试说明。

## 数据库与服务模式

正式业务数据由 `apps/server/` 管理，PostgreSQL 迁移文件位于：

```text
apps/server/migrations/postgres/
```

推荐的本地初始化流程：

```bash
npm run db:ensure-local
npm run db:migrate:server
npm run db:seed:server
```

开发环境中的选品数据源可以通过以下变量控制：

```dotenv
PRODUCT_SELECTION_DEFAULT_SOURCE=mock
JULIANG_BAIYING_ENABLED=false
```

平台适配器默认使用真实模式；仅在本地演示或自动化测试中，才建议显式设置：

```dotenv
PLATFORM_ADAPTER_MODE=mock
```

## 安全说明

- `.env`、`.env.*`、`.local/`、数据库文件、日志、私钥、证书和本地数据文件已加入 `.gitignore`。
- `.env.example` 仅供旧环境一次性导入使用，不是服务运行配置文件。
- 不要将平台 Access Token、AI API Key、数据库密码、S3 密钥或用户数据写入源码、测试快照和文档。
- 如果凭据曾经被提交到 Git，应立即撤销并重新生成；仅删除工作区文件不能清除 Git 历史中的泄露。

## 文档索引

- [开发任务看板](docs/development-task-board.md)
- [实现路线图](docs/implementation-roadmap.md)
- [开发进度与技术栈汇总](docs/项目开发进度与技术栈汇总.md)
- [Server 模式开发说明](docs/server-mode-development.md)
- [本地 PostgreSQL 快速启动](docs/local-postgres-quickstart.md)
- [数据库与存储决策](docs/database-storage-decision.md)
- [维护记录](docs/maintenance-log.md)
- [技术参考设计评审](docs/technology-reference-design-review.md)

## 开发状态

项目正在持续迭代中。提交功能代码时，请同步更新必要的数据库迁移、共享契约、测试和开发文档，并确认未将任何本地凭据或业务数据加入提交。

## License

当前仓库尚未声明开源许可证，未经项目维护者授权请勿将其作为开源项目再分发。
