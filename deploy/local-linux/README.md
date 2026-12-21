# 本地 Linux Docker 验收环境

此环境用于 Windows 开发机上以 Linux 容器启动应用，和其它 Docker 项目使用独立的 Compose project、网络及数据卷。所有服务仅绑定到 `127.0.0.1`。

## 1. 准备存储凭据

```powershell
Copy-Item deploy/local-linux/storage.env.example deploy/local-linux/storage.env
```

把 `storage.env` 中两个占位值替换为随机生成的强凭据。该文件已被 `.gitignore` 忽略，不得提交。

## 2. 启动

从仓库根目录执行：

```powershell
docker compose -f deploy/local-linux/compose.yaml up -d --build
docker compose -f deploy/local-linux/compose.yaml ps
```

查看启动失败原因：

```powershell
docker compose -f deploy/local-linux/compose.yaml logs app
```

访问：

- 管理后台：<http://127.0.0.1:4173/>
- 容器内运行状态：`http://127.0.0.1:4173/api/health` 和 `/api/ready`
- 本地虚拟桌面（需要时）：`127.0.0.1:5900`，密码为空，仅映射本机

本地 seed 管理员：`admin@longdao.local` / `admin123`。这组账号仅适用于本地演示数据库；部署到其他环境时必须换成正式管理员凭据。

## 首次启用百应采集

1. 管理员登录后台，在“选品/百应采集”打开登录入口并扫码。百应登录状态保存在专用 Chromium profile（Docker 持久卷）中；应用重启后管理员需重新打开“登录百应”完成状态核验，只有平台登录失效时才需要重新扫码。删除浏览器持久卷或更换服务器时需要重新扫码。
2. 选择一个百应行业和二级类目，先用少量商品/视频运行一次手动采集，确认返回的是账号实际可见数据。
3. 结果正确后，在同一页面启用每日采集并选择运行时间。调度器由 Server worker 执行，不需要保持管理页面打开。
4. 这里启用的是商品及视频资料采集。店透视 CRX 已从本机 `.local/docker/diantoushi.crx` 加载到专用 Chromium；插件下载视频文件和将视频文件归档到对象存储是独立功能，本地配置默认关闭，避免在授权/存储未配置时擅自下载。

仅有 Docker 服务健康或 mock 测试通过，不能证明百应真实账号已授权或真实采集成功。须完成扫码和一次小范围真实采集，再检查运行记录及数据库结果。

## 换机器/服务器部署

1. 安装 Docker Engine/Desktop 和 Compose v2，确保可以访问 Docker Hub（Node 官方镜像）及 Debian 软件源。
2. 将项目复制到目标主机。需要店透视的 Linux Chromium 扩展时，将 CRX 文件安全地放到 `.local/docker/diantoushi.crx`；该目录已从 Git 和 Docker build context 排除。
3. 审核 `deploy/local-linux/compose.yaml` 的端口绑定、PostgreSQL 密码和卷备份策略。正式环境应改用独立强密码、HTTPS 反向代理和正式密钥；本配置默认账号密码只供本地验收。
4. 执行上述 Compose 启动命令。不要把 `.local/bootstrap/connection.json`、数据库卷或浏览器 profile 提交到 Git。

### 生产服务器强制修改项

当前 `entrypoint.sh` 是为本地验收准备的一键启动脚本，包含固定演示密码和固定密钥。**服务器首次启动前**必须至少替换：

- `DATABASE_URL` 的 PostgreSQL 密码
- `SETTINGS_ENCRYPTION_KEY`
- `WEB_ORIGIN` 为正式 HTTPS 域名
- RustFS/S3 Access Key 与 Secret Key
- 管理员账号与演示种子

不要把本地默认账号 `admin@longdao.local / admin123` 用于公网。生产环境还必须在 `127.0.0.1:4173` 前配置 HTTPS 反向代理，不能直接暴露 4173、4000、5432、6379、9000、9001、5900、9223。

完整服务器部署、Nginx 示例、备份和升级步骤见仓库根目录 [README.md](../../README.md)。
5. 登录、重新扫码，选择目标行业/二级类目并设置调度。换环境不会复制百应的有效登录状态。

## 常用运维命令

```powershell
docker compose -f deploy/local-linux/compose.yaml logs -f app
docker compose -f deploy/local-linux/compose.yaml restart app
docker compose -f deploy/local-linux/compose.yaml down
```

`down` 不删除命名卷；不要加 `-v`，除非明确要清空本项目数据库、浏览器登录状态和采集输出。
