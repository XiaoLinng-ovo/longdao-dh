# AI_DH · 智能带货平台

AI_DH 是一个面向品牌、电商运营和内容团队的智能带货协作平台，覆盖商品选品、百应素材采集、视频下载与归档、内容裂变、创作记录、投流管理、经营分析和平台管理。

仓库包含：

- `apps/web/`：React + Vite 前端
- `apps/server/`：Fastify + PostgreSQL 正式后端与异步 Worker
- `apps/api/`：Cloudflare Workers/Hono 兼容 API（可选）
- `packages/`：共享契约、领域模型和运行时配置
- `爬取抖音百应/`：百应浏览器采集器
- `deploy/local-linux/`：Linux Docker 一体化部署环境
- `docs/`：架构、开发、运维和专项发布说明

## 当前能力

### 业务功能

- 组织、工作区、成员、角色、品牌授权和审计日志
- 商品选品、选品快照、榜单筛选和商品详情
- 百应商品、视频清单、原始 MP4 下载、封面和对象存储归档
- 视频素材库、收藏、下载任务和资源中心
- 内容裂变、视频/图片复刻、生成任务和创作记录
- 投流计划、预算、活动表现和平台指标同步
- 订阅、计费、申诉、消息和平台管理
- PostgreSQL 业务数据库、Redis 队列、Outbox 事件和 S3 兼容存储

### 百应采集链路

当前稳定链路为：

```text
管理员登录专用浏览器
→ 打开百应商品详情
→ 捕获页面自身返回的视频清单
→ 保存视频 ID、原页链接和签名 MP4 地址
→ 使用页面自己的浏览器请求栈即时下载 MP4
→ ffprobe 校验
→ 上传 S3 兼容对象存储
→ 写入 assets 和 video_materials
→ 前端播放和后续内容创作
```

说明：

- 百应网页登录态仍需要专用 Chromium。
- 正常情况下不再依赖店透视按钮下载。
- 店透视只作为清单缺少媒体地址或直链失败时的备用通道。
- `10001010A` 或“环境存在风险”会触发风控冷却，不能在冷却期间连续重试。
- 签名媒体地址有效期很短，必须在拿到清单后立即下载，不能延迟补抓。

## 技术栈

- Node.js `>= 22.12.0`，npm workspaces
- React 19、TypeScript、Vite、React Router、TanStack Query、Zustand
- Fastify、PostgreSQL、Redis、BullMQ、AWS SDK S3
- Playwright + Python 3 采集桥接
- FFmpeg / FFprobe
- Vitest、Testing Library、Node.js Test Runner、Playwright E2E

## 项目结构

```text
.
├─ apps/
│  ├─ web/                     # 正式前端
│  ├─ server/                  # 正式后端、迁移、Worker
│  └─ api/                     # 可选 Cloudflare 兼容 API
├─ packages/
│  ├─ contracts/               # 前后端共享契约
│  ├─ domain/                  # 领域规则
│  └─ runtime-config/          # PostgreSQL 运行时配置
├─ deploy/
│  └─ local-linux/             # Linux Docker 一体化部署
├─ scripts/                    # 开发、迁移、导入、运维脚本
├─ 爬取抖音百应/               # 百应采集器及 Python 测试
├─ tests/                      # 后端和跨模块测试
└─ docs/                       # 详细文档
```

## 配置原则

项目正式服务不读取 `.env` 作为启动配置。运行时配置分为两层：

1. **Bootstrap 配置**：PostgreSQL 连接和配置解密主密钥，保存在 `.local/bootstrap/connection.json` 或外部密钥管理器。
2. **业务运行时配置**：加密写入 PostgreSQL `commerce.runtime_configuration`，通过 `npm run config:import` / `npm run config:set` 管理。

本地 Docker 验收环境会在首次启动时自动生成 bootstrap 和演示配置；生产环境禁止直接复用这套固定密码和固定密钥。

---

## 方式一：本地源码开发

适合在本机修改代码、调试前后端和运行测试。

### 1. 环境要求

- Node.js `>= 22.12.0`
- npm 11.x
- PostgreSQL 15+
- Redis 7+（需要 Worker、下载任务和异步生成时）
- S3 兼容对象存储（素材入库、封面和视频播放时需要）
- FFmpeg / FFprobe（视频校验、封面提取和媒体处理时需要）
- Python 3.11+（百应采集桥接时需要）

> 如果只想最快看到界面并确认项目可用，优先使用下面的 **方式二：本地 Linux Docker 部署**。方式一需要自己准备 PostgreSQL、Redis、对象存储和采集浏览器。

### 2. 安装依赖

```bash
npm install
```

### 3. 准备运行时配置

准备一个只在本机临时存在的 JSON 文件，例如 `secure-config-export.json`：

```json
{
  "DATABASE_URL": "postgresql://YOUR_USER:YOUR_PASSWORD@127.0.0.1:5432/YOUR_DATABASE",
  "SETTINGS_ENCRYPTION_KEY": "至少32字节的高强度随机值",
  "REDIS_URL": "redis://127.0.0.1:6379/0",
  "ENABLE_WORKERS": "true",
  "ENABLE_VIDEO_DOWNLOADS": "true",
  "WEB_ORIGIN": "http://127.0.0.1:5173",
  "API_BASE_URL": "same-origin",
  "STORAGE_PROVIDER": "minio",
  "STORAGE_ENDPOINT": "http://127.0.0.1:9000",
  "STORAGE_BUCKET": "longdao-assets",
  "STORAGE_REGION": "us-east-1",
  "STORAGE_ACCESS_KEY": "YOUR_ACCESS_KEY",
  "STORAGE_SECRET_KEY": "YOUR_SECRET_KEY"
}
```

首次导入：

```powershell
Get-Content .\secure-config-export.json -Raw | npm run config:import -- --from=-
```

导入后删除临时明文文件。查看已配置键：

```bash
npm run config:list
```

单项修改示例：

```bash
printf '%s' 'http://127.0.0.1:5173' | npm run config:set -- --key=WEB_ORIGIN
```

配置修改后重启服务。

### 4. 数据库迁移和本地种子

如果已经通过 `config:import` 导入配置，迁移通常已经随首次导入执行；显式重跑迁移是安全的：

```bash
npm run db:migrate:server
```

本地演示数据库再执行：

```bash
npm run db:seed:server
```

`db:seed:server` 只适用于本地演示数据库，会创建演示工作区、商品、素材和本地管理员。正式服务器不要执行演示种子。

> 说明：`db:seed:server` 会写入可登录的平台管理员演示账号；如果生产部署选择不执行该命令，需先按自己的管理员开户流程创建首个可登录账号，再按平台管理员授权流程授予平台管理身份，不能将演示账号直接用于公网。

本地默认账号：

```text
admin@longdao.local
admin123
```

该账号只能用于本地验收，上线前必须创建正式管理员并停用或删除演示账号。

### 5. 启动完整开发环境

```bash
npm run dev
```

默认地址：

- Web：`http://127.0.0.1:5173`
- API：`http://127.0.0.1:4000`

常用管理命令：

```bash
npm run dev:status
npm run dev:stop
```

### 6. 本地 Object Storage

可以使用 MinIO、RustFS 或其他 S3 兼容服务。必须保证：

- bucket 已创建
- `STORAGE_ENDPOINT` 可从 API 容器/进程访问
- Access Key 有读写对象权限
- bucket 的 CORS 或同源代理满足播放器访问要求

### 7. 本地百应采集

需要：

- 有界面 Chromium / Chrome
- 保持百应登录态
- Playwright Python 依赖
- FFmpeg / FFprobe
- 可用对象存储
- 专用浏览器 CDP 地址，例如 `http://127.0.0.1:9223`

建议先只采集 1 个商品、20 条视频验证完整链路，再进行更大范围采集。

### 8. 测试与构建

```bash
npm run typecheck
npm run test:web
npm run build
```

Python 采集器测试：

```powershell
cd .\爬取抖音百应
py -m unittest discover -s tests -p "test_*.py"
```

---

## 方式二：本地 Linux Docker 部署

适合 Windows/macOS 开发机用 Linux 容器复现服务器环境，也是第一次体验项目的推荐方式。它会启动 PostgreSQL、Redis、RustFS、API、Web、Chromium 和 Python 采集环境。

### 1. 准备本地文件

在仓库根目录创建：

```text
.local/docker/diantoushi.crx
```

该文件可选，只在需要店透视备用下载通道时使用。不要提交到 Git。

创建存储凭据：

```powershell
Copy-Item deploy/local-linux/storage.env.example deploy/local-linux/storage.env
```

编辑 `storage.env`，设置随机的 RustFS/S3 Access Key 和 Secret Key。该文件已被 `.gitignore` 忽略，不能提交。

### 2. 启动

```powershell
docker compose -f deploy/local-linux/compose.yaml up -d --build
docker compose -f deploy/local-linux/compose.yaml ps
```

默认访问地址：

- 管理平台：`http://127.0.0.1:4173/`
- 健康检查：`http://127.0.0.1:4173/api/health`
- 就绪检查：`http://127.0.0.1:4173/api/ready`
- 专用浏览器 VNC：`127.0.0.1:5900`（仅本机映射，无密码，禁止暴露公网）

当前 Compose 包含：

- PostgreSQL
- Redis
- RustFS
- App（API + Web + Xvfb + Chromium + x11vnc + Python 采集环境）

### 3. 首次登录和采集

1. 使用本地演示管理员登录：
   - 邮箱：`admin@longdao.local`
   - 密码：`admin123`
2. 打开“数据选品”中的百应登录入口，完成扫码。
3. 选择一个行业和一个二级类目。
4. 先运行 1 个商品、20 条视频的小规模采集。
5. 检查 `pluginReady`、素材状态、MP4 下载和播放是否正常。
6. 验证后再启用每日采集。

> 本地 Compose 使用独立的命名卷和演示凭据。不要把这个数据库或浏览器登录态复制到正式服务器。

### 4. 本地数据保留

Compose 使用命名卷保存：

- PostgreSQL
- Redis
- RustFS 对象
- 应用 bootstrap
- 百应采集运行目录
- Chromium 登录态

停止服务：

```powershell
docker compose -f deploy/local-linux/compose.yaml down
```

不要加 `-v`，除非明确要清空数据库、对象存储和浏览器登录态。

---

## 方式三：服务器部署

以下以 Linux 服务器和 Docker Compose 为例。生产环境必须使用独立随机密钥、强密码、HTTPS 和至少一个反向代理。

### 1. 服务器要求

最低建议：

- 4 vCPU
- 8 GB RAM（百应采集、Chromium、FFmpeg 建议 12 GB 以上）
- 至少 50 GB 可用磁盘
- Docker Engine 24+ 和 Compose v2
- 可以访问 Docker Hub、ghcr.io、Debian 软件源和百应/抖音 CDN
- 固定公网入口域名和 HTTPS 证书

安全要求：

- 不要向公网开放 PostgreSQL、Redis、RustFS 管理端口
- 不要把 VNC `5900` 和 Chromium CDP `9223` 暴露到公网
- 不要使用仓库里的本地默认密码和固定密钥
- 不要复制其他环境的 `.local`、数据库卷或 Chromium profile

### 2. 拉取代码并切换分支

```bash
git clone https://github.com/XiaoLinng-ovo/longdao-dh.git
cd longdao-dh
git checkout adapt
```

如已经部署过：

```bash
git fetch origin
git checkout adapt
git pull --ff-only origin adapt
```

### 3. 准备环境文件

复制存储凭据模板：

```bash
cp deploy/local-linux/storage.env.example deploy/local-linux/storage.env
```

生成随机凭据：

```bash
openssl rand -hex 32
```

把两个不同的随机值写入：

```dotenv
RUSTFS_ACCESS_KEY=...
RUSTFS_SECRET_KEY=...
```

不要提交 `storage.env`。

### 4. 生产配置：必须在首次启动前修改

`deploy/local-linux/entrypoint.sh` 当前包含本地演示密码和固定密钥，仅供本机验收。**服务器上不要在未修改这些值的情况下首次启动。**

当前 Compose 的 `entrypoint.sh` 会写入固定演示凭据并执行 `db:seed:server`。为保证能直接首次启动，生产服务器目前仍需先修改该脚本：

- `DATABASE_URL`：改成强密码
- `SETTINGS_ENCRYPTION_KEY`：改成至少 32 字节随机值
- `WEB_ORIGIN`：改成正式 HTTPS 域名
- `STORAGE_ACCESS_KEY` / `STORAGE_SECRET_KEY`：改成 `storage.env` 中的随机值
- 演示种子：正式环境不要执行 `db:seed:server`

直接编辑 `deploy/local-linux/entrypoint.sh` 中的 bootstrap JSON 和启动配置。不要把修改后的真实密钥再提交回 Git。

若正式环境改为不执行 `db:seed:server`，首次启动后不能直接复用本地演示管理员；应先在空库中创建自己的正式账号、授予平台管理员身份，再关闭演示种子入口并重启验证。

生成随机值：

```bash
openssl rand -hex 32
```

生产配置示例：

```text
WEB_ORIGIN=https://your-domain.example
DATABASE_URL=postgresql://longdao:STRONG_PASSWORD@postgres:5432/longdao
SETTINGS_ENCRYPTION_KEY=<至少32字节随机值>
```

另外，正式服务器需要在首次登录前准备自己的管理员账号。不要继续使用演示账号：

```text
admin@longdao.local / admin123
```

### 5. 启动

确认配置已经修改后执行：

```bash
docker compose -f deploy/local-linux/compose.yaml up -d --build
docker compose -f deploy/local-linux/compose.yaml ps
```

首次启动会：

- 创建 PostgreSQL、Redis、RustFS 和 App
- 执行数据库迁移
- 导入运行时配置
- 启动 API、Web、Worker、Xvfb、Chromium 和 VNC
- 执行健康检查

如果启动失败，先看：

```bash
docker compose -f deploy/local-linux/compose.yaml logs app
```

### 6. 反向代理

推荐拓扑：

```text
Internet
  → HTTPS 反向代理（Caddy/Nginx）
  → 127.0.0.1:4173
  → App
      → API 127.0.0.1:4000
      → PostgreSQL / Redis / RustFS
```

反向代理要求：

- 强制 HTTPS
- 保留同源 `/api/*`
- 支持 WebSocket 升级
- 不缓存登录、任务、视频和下载接口
- 不记录 Cookie、Authorization、视频签名 URL
- 限制上传体积和请求超时

Nginx 核心代理示例：

```nginx
server {
    listen 443 ssl http2;
    server_name your-domain.example;

    client_max_body_size 300m;

    location / {
        proxy_pass http://127.0.0.1:4173;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 300s;
    }
}
```

如果使用项目自带的 `scripts/serve-public-web.mjs`，它已经代理 `/api/*` 和专用浏览器 WebSocket。不要在反向代理中改写 `/api` 路径。

### 7. 首次服务器初始化

1. 使用修改后的正式管理员账号登录；若演示账号仍在，立即修改密码或停用。
2. 在后台配置自己的 AI、存储、邮件和平台连接。
3. 打开百应登录入口并扫码。
4. 用 1 个商品、20 条视频完成真实采集验收。
5. 检查 MP4 下载、ffprobe 校验、对象存储回读和前端播放。
6. 确认没有问题后再启用每日采集和正式用户。

### 8. 新手最短验收路径

如果你只想确认项目是否可用，建议按下面顺序操作：

1. 启动本地 Linux Docker。
2. 登录演示管理员。
3. 打开数据选品，选择一个行业和一个二级类目。
4. 只采集 1 个商品，视频数填 20。
5. 等待任务从“采集中”变成“成功”。
6. 进入短视频素材筛选，选择该商品，周期选“全部周期”。
7. 确认 20 条视频显示为“已入库，可播放”。
8. 抽查几条视频播放和封面。
9. 只有以上步骤都通过，才算真实采集链路可用；仅容器 healthy 不算通过。

### 9. 备份

必须分别备份：

- PostgreSQL 数据库
- RustFS/S3 对象存储
- `.local/bootstrap/connection.json` 或其外部密钥管理器副本
- 百应 Chromium 持久化目录
- 采集运行目录
- 反向代理和证书配置

不要把 bootstrap、数据库备份和对象存储放在同一块磁盘且只保留一份。

### 10. 升级

```bash
git fetch origin
git checkout adapt
git pull --ff-only origin adapt
docker compose -f deploy/local-linux/compose.yaml build app
docker compose -f deploy/local-linux/compose.yaml up -d --no-deps app
docker compose -f deploy/local-linux/compose.yaml ps
```

升级前先备份数据库和对象存储。不要使用 `docker compose down -v` 清理命名卷。

---

## 常用运维命令

```bash
# 查看全部服务
docker compose -f deploy/local-linux/compose.yaml ps

# 查看应用日志
docker compose -f deploy/local-linux/compose.yaml logs -f app

# 重启应用
docker compose -f deploy/local-linux/compose.yaml restart app

# 只重建应用
docker compose -f deploy/local-linux/compose.yaml up -d --no-deps --build app

# 停止但不删除数据卷
docker compose -f deploy/local-linux/compose.yaml down
```

## 百应采集排障

### `10001010A` / 环境存在风险

说明百应详情接口触发风控。正确做法：

1. 停止当前采集任务。
2. 进入专用 Chromium 完成登录/验证。
3. 等待冷却时间结束。
4. 先用 1 个商品、20 条视频做小样本验证。
5. 不要连续快速点击“继续采集”。

### 视频只有链接、没有 MP4

检查：

- 采集清单是否拿到 `media_info.video_url`
- 是否在拿到签名地址后立即下载
- FFmpeg / FFprobe 是否可用
- 对象存储是否配置正确
- `pluginReady` 是否等于 `committedVideos`

### 页面一直自动刷新

检查浏览器是否仍在运行旧前端构建，强制刷新一次；同时确认没有旧的未完成下载任务不断轮询。素材页会在存在待入库素材时定期刷新状态，这是正常行为，但不应该整页重载。

## 安全

- `.env`、`.local/`、数据库 dump、浏览器 profile、Cookies、storage state、日志和采集产物不得提交。
- 真实密钥只能通过密钥管理器和 PostgreSQL 运行时配置管理。
- 如果凭据曾进入 Git，必须立即轮换，不能只删除工作区文件。
- 演示账号、默认密码和固定密钥不得用于生产。

## 相关文档

- [零基础用户操作手册](docs/user-operation-manual.md)

- [源码交付与独立部署](docs/source-distribution.md)
- [Server 模式开发说明](docs/server-mode-development.md)
- [本地 PostgreSQL 快速启动](docs/local-postgres-quickstart.md)
- [公开 Web 运维](docs/public-web-operation.md)
- [店透视远程操作](docs/buyin-plugin-desktop.md)
- [百应 Web 登录](docs/buyin-web-login.md)
- [维护记录](docs/maintenance-log.md)

## License

当前仓库尚未声明开源许可证，未经项目维护者授权请勿再分发。
