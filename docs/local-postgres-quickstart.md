# 本地 PostgreSQL 快速启动

本文档只说明本地开发环境下的 PostgreSQL 准备方式。文件不承诺、也不会要求修改任何正式环境的数据库认证策略。

## 用途

当前本地开发环境使用 PostgreSQL 保存服务端业务数据，主要用于：

- 执行本地迁移，验证 schema 变更。
- 写入本地种子数据，方便开发调试。
- 启动 `apps/server` 服务并连接本地数据库。

根目录 `.env` 已包含：

```dotenv
DATABASE_URL=postgresql://postgres:1qaz%21QAZ@127.0.0.1:5432/longdao_commerce
```

密码 `1qaz!QAZ` 已在当前本地环境验证可连接。这只是本地开发密码，不要复制到正式环境。

## 推荐启动流程

在项目根目录执行：

```bash
npm run db:ensure-local
npm run db:migrate:server
npm run db:seed:server
```

作用：

- `db:ensure-local`：检查 `.env` 中的 PostgreSQL 是否可连通；连接成功后会在 postgres 用户下可选输出数据库列表和当前 schema 表数量。
- `db:migrate:server`：执行 `apps/server` 的迁移脚本。
- `db:seed:server`：执行 `apps/server` 的本地种子脚本。

## 如果连接失败

先运行：

```bash
npm run db:ensure-local
```

脚本会给出可读提示。常见原因：

1. PostgreSQL 尚未安装。
2. PostgreSQL 服务未启动。
3. `DATABASE_URL` 中密码、端口或数据库名不正确。
4. 数据库 `longdao_commerce` 尚未创建。

Windows 本地可以检查服务：

```powershell
Get-Service *postgres*
Start-Service postgresql-x64-17  # 根据实际版本调整
```

如果未安装，可尝试：

```powershell
winget install PostgreSQL.PostgreSQL
```

安装后确认 `127.0.0.1:5432` 可访问，再重新运行：

```bash
npm run db:ensure-local
```

## 本地无密码模式（可选，仅本机开发）

`db:ensure-local` 支持读取 `LOCAL_PG_NO_PASSWORD=1`，但它不会修改 PostgreSQL 认证。它只输出下面这类建议。

如果确实希望本地 `127.0.0.1/32` 连接免密，可手动编辑 PostgreSQL 数据目录下的 `pg_hba.conf`。Windows 常见路径示例：

```text
C:\Program Files\PostgreSQL\17\data\pg_hba.conf
```

找到类似如下行：

```text
host    all             all             127.0.0.1/32            scram-sha-256
```

将 `METHOD` 改为 `trust`：

```text
host    all             all             127.0.0.1/32            trust
```

然后重启 PostgreSQL 服务：

```powershell
Restart-Service postgresql-x64-17  # 根据实际版本调整
```

再修改根目录 `.env`，去掉密码：

```dotenv
DATABASE_URL=postgresql://postgres@127.0.0.1:5432/longdao_commerce
```

验证：

```bash
LOCAL_PG_NO_PASSWORD=1 npm run db:ensure-local
```

> 注意：`trust` 只应在仅本机调试时使用。正式环境、公网可访问环境必须保持密码认证和更严格的 `pg_hba.conf` 规则。
