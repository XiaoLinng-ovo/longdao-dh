# 本地 PostgreSQL 快速启动

本说明仅用于独立的本地开发环境。不要复用其他部署者的数据库账号、密码、加密密钥或业务数据。

## 1. 准备数据库

安装并启动 PostgreSQL，创建自己的数据库和专用账号，保留密码认证。Windows 可检查服务：

```powershell
Get-Service *postgres*
```

数据库连接格式如下，所有占位内容都必须替换，不提供可复用的真实密码：

```text
postgresql://YOUR_DB_USER:YOUR_URL_ENCODED_PASSWORD@127.0.0.1:5432/YOUR_DATABASE
```

不要关闭认证，也不要把数据库端口直接暴露到公网。

## 2. 首次初始化

安装项目依赖后，按照 `source-distribution.md` 准备自己的配置，通过标准输入执行：

```powershell
npm install
Get-Content .\secure-config-export.json -Raw | npm run config:import -- --from=-
```

首次导入创建受权限保护的 `.local/bootstrap/connection.json`，自动执行数据库迁移，并把业务运行配置加密写入 PostgreSQL。服务不会自动读取 `.env`。临时配置文件包含明文敏感值，导入后应删除，且不得加入 Git。

## 3. 检查并启动

```powershell
npm run db:ensure-local
npm run db:migrate:server
npm run config:list
npm run dev
```

只有隔离的本地演示环境才执行 `npm run db:seed:server`；不要将演示种子当作正式环境初始化。启用队列和素材存储前，还需准备自己的 Redis 和 S3/MinIO。

## 连接失败排查

检查 PostgreSQL 是否启动、数据库是否存在、账号权限和连接信息是否正确。密码中的特殊字符需要 URL 编码。连接根信息保存在受保护的 bootstrap 文件，而不是业务配置表；不要通过提交该文件求助，也不要在日志或截图中公开连接串。

配置来源、备份和重启规则详见 `postgresql-runtime-configuration-2026-12-08.md`。
