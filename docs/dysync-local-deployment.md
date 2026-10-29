# dysync 本机部署

部署日期：2026-10-16。固定上游提交：`50a8676ce2f0c0a28b9bd131323ea1f94fe7c1aa`。

## 入口与登录

- 管理页面：<http://127.0.0.1:10101/>。
- 用户名：`douyin`。
- 随机密码在本机 `.local/dysync/admin-credentials.json`，没有写入 Git，也不使用上游默认密码。
- 这只是 dysync 管理员登录。抖音账号须由操作者自行授权，本次部署不读取现有浏览器 Cookie，不代替扫码，不启动下载。

## 运行

在平台项目根目录执行：

```powershell
npm run dysync:start
npm run dysync:status
npm run dysync:stop
```

启动器在后台运行，不弹终端窗口。停止命令只终止 PID、可执行文件路径、程序集路径均与本部署匹配的进程，不删除数据库或视频，不触碰平台的 4000、5173 端口。未设置开机自动启动，重启电脑后需要手动启动。

## 持久化目录

| 相对项目根目录 | 用途 |
| --- | --- |
| `.local/dysync/dotnet/` | 独立 .NET SDK 6.0.428 / Runtime 6.0.36，不改系统安装 |
| `.local/dysync/source/` | 校验过的上游源码及本机补丁 |
| `.local/dysync/publish/` | 后端与 Vue 正式发布文件 |
| `.local/dysync/data/db/dy.sqlite` | 独立 SQLite 数据库 |
| `.local/dysync/data/db/database.json` | 数据库选择配置 |
| `.local/dysync/data/db/jwt.key` | 持久化 JWT 签名密钥 |
| `.local/dysync/data/pwd.txt` | 首次启动的临时密码重置文件，消费后删除 |
| `.local/dysync/logs/` | 每次启动的标准输出与错误日志 |
| `.local/dysync/publish/logs/` | 上游自身的应用日志 |
| `.local/dysync/downloads/collect/` | 建议的收藏视频下载位置 |
| `.local/dysync/downloads/favorite/` | 建议的喜欢视频下载位置 |
| `.local/dysync/downloads/uper/` | 建议的作者视频下载位置 |
| `.local/dysync/downloads/mix/`、`series/` | 建议的合集、短剧位置 |

以上路径位于 Git 忽略目录。密码和 JWT 密钥需按本机敏感文件保管，不要公开分享整个 `.local/dysync`。备份数据库前先停止服务，并保留同目录其他配置和 JWT 密钥。视频文件需要另行备份。

## 本机适配与复现

将上游 `Program.cs` 中 `http://*:10101` 改为 `http://127.0.0.1:10101`，补丁保留在 `scripts/dysync-loopback.patch`。另在 Windows 部署模式复用上游默认账号初始化逻辑：创建 `local-pending-authorization` 空账号，保持空 Cookie、关闭同步，默认指向本机 `downloads/collect`、`favorite`、`uper`。不调用抖音登录或同步接口。不能仅依赖 `ASPNETCORE_URLS`，上游会在代码中覆盖监听地址。本部署不添加防火墙规则，不开放局域网或公网访问。

`.NET 6` 已结束官方支持，本部署仅作为本机辅助工具，不视为生产环境安全加固。上游依赖的版本与安全问题未在本次任务中全面升级。上游 LICENSE 与 README 对商业使用的表述存在差异，带货用途应另行确认许可和素材授权。

`scripts/download-dysync-source.mjs` 从 GitHub 固定提交获取 256 个构建所需文件，逐个按 Git blob SHA-1 校验，跳过文档图片、独立 Cookie 工具、字体包、测试及历史构建缓存。已修改的本地源码不会被它覆盖。源码首次获取命令：

```powershell
node scripts/download-dysync-source.mjs
```

官方 SDK 下载地址和 SHA-512：

```text
https://builds.dotnet.microsoft.com/dotnet/Sdk/6.0.428/dotnet-sdk-6.0.428-win-x64.zip
c027cb47b264a13e529f8c7f3ba33ac91152b56749c8681fede1d6cd48723ae1e5f04a43bac1302ee81e35a5383f3e169654e5bb7c1d331dc11cce5a95052e32
```

源码内 `global.json` 固定 SDK 为 6.0.428；`appsettings.json` 使用 `deploy=windows`、`dbtype=Sqlite`、空 `dbconn`，扫码浏览器路径为本机 Chrome。默认的待授权账号仅是本地配置记录，不代表已登录抖音；避免使用上游 Docker 默认的 `/app/...` 路径。

前端使用 `pnpm@9.15.9`。上游 `pnpm-lock.yaml` 与 `package.json` 不一致，冻结安装失败；本次安装采用 `--no-frozen-lockfile` 并在本地保留生成后的锁文件。后续同目录重建应使用冻结安装，避免继续漂移：

```powershell
cd .local/dysync/source/app
npx --yes pnpm@9.15.9 install --frozen-lockfile
npx --yes pnpm@9.15.9 run build
```

后端构建、发布时使用独立 SDK，不调用系统 `dotnet`：

```powershell
cd .local/dysync/source
$env:DOTNET_ROOT = (Resolve-Path ../dotnet).Path
$env:DOTNET_MULTILEVEL_LOOKUP = '0'
$env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
../dotnet/dotnet.exe restore dy.net.csproj
../dotnet/dotnet.exe publish dy.net.csproj -c Release --no-restore -o ../publish
```

首次启动前运行 `node scripts/initialize-dysync.mjs` 生成目录和随机密码。脚本发现已有数据库时不会自动重置密码。若用户以后在页面修改密码，凭据文件中的初始密码不会自动更新。手动重置遵循上游逻辑：停止服务，在 `.local/dysync/data/pwd.txt` 写入新密码，重新启动；文件消费后会删除。不要放入 `data/db/pwd.txt`，命令行数据目录模式下上游读取的是 `data/pwd.txt`。

## 后续平台衔接

服务启动不等于已下载商品视频。先自行登录 dysync 并授权抖音账号，再按需同步合法可用的素材。该工具原生围绕喜欢、收藏、作者、合集同步，不会自动导入百应 CSV 的全部视频链接。

平台已有按商品归档的桥接脚本，见 [dysync-product-video-archive.md](dysync-product-video-archive.md)。桥接支持从 `DYSYNC_TOKEN` 读取可选的管理员 JWT，不使用抖音 Cookie；令牌不得写入清单或源码。当前固定版本的视频列表、播放接口允许匿名访问，受保护的配置接口需要 JWT，不能把后台登录误认为所有接口都有鉴权；因此本部署严格保留本机监听，不应直接开放公网。也可以通过 `--local-root` 读取以完整视频 ID 命名的下载文件。

只有真实视频文件经过校验并上传后，平台原素材卡片才能小窗播放。本次部署本身不修改商品或素材记录。

## 部署验证

2026-10-16 已完成：

- Vue 类型检查和正式构建通过；后端 Release 发布成功，0 错误，上游有 906 条构建警告，未在本次部署中逐条修复。
- 浏览器实际登录成功，数据看板、抖音授权入口可打开，未发现页面运行错误；SQLite 选择已通过页面确认。
- 停止再启动后，原管理员密码仍可登录，数据库选择、JWT 签名密钥、待授权账号和下载目录保持不变；重复启动不会多开服务。
- 服务只监听 `127.0.0.1:10101`，HTTP 返回 200；原平台 4000、5173 端口的进程保持运行。
- 受保护的数据库配置接口匿名请求返回 401。平台实际 `createDysyncClient(...).list()` 联调通过，返回空视频列表。

2026-10-16 用户已更新该账号授权，管理 API 核对已保存授权非空、账号状态码为 0，所有同步选项仍关闭。账号显示名仍为 `local-pending-authorization`，不据此判断授权失败。原生视频列表仍为空，实际抖音视频下载数及本次业务上传数均为 0；详情样本请求返回 HTTP 403。此处不输出授权内容，也不把已保存授权或空列表联调当成完整视频链路验证。

## 单次原生样本验证

2026-10-16 后续实际调用原生收藏同步：收藏列表请求成功，业务状态码为 `0`，返回 2 条内容。但两条内容均为图文：`7638697615114581477` 有 7 张图片，`7616301293476566777` 有 8 张图片，视频码率列表均为空；两者也均不在平台 2,292 个商品视频 ID 内。因此没有可供下载的原视频，已下载列表仍为 0，没有进行业务上传。此结果与此前单条详情请求 HTTP 403 是不同接口的实测，不应混为授权整体失效。

为避免上游“立即执行”同时启动关注列表同步，新增本机管理员接口 `POST /api/native-collect-sample`。源码保存在 `scripts/dysync-native-sample/NativeCollectSampleController.cs`，已复制到本机部署的 `Controllers/` 并发布。该入口复用原生 `DouyinCollectSyncJob`、收藏请求、下载及记录保存逻辑，仅以内存快照把成功下载上限设为 1、分页限制为收藏首页，并禁用图文合成。它不保存 Cookie、不改变账号开关或全局配置、不创建 Quartz 定时任务。

请求体为 `{ "accountId": "实际账号ID", "awemeIds": ["已采集视频ID"] }`，视频 ID 最多 5,000 个且必须为完整数字字符串；默认只选择清单中有真实视频流的内容。可显式设置 `allowUnmatchedNativeSample: true` 下载一条清单外原生视频以单独验证下载，但这不授权关联或上传到不匹配的商品。响应只含列表状态、视频 ID、图片及视频码率数量，不返回 Cookie 或带签名的媒体地址。未登录返回 `401`，无效视频 ID 返回 `400`，账号定时同步未关闭时拒绝运行。

同步请求和下载 HTTP 客户端已恢复操作系统标准 TLS 证书校验，不再接受任意服务器证书。可复现补丁在 `scripts/dysync-tls-validation.patch`；重建部署时先在源码根目录应用此补丁，再复制上述控制器，并按本文发布命令重建。不要在证书错误时重新关闭校验。

本次后端发布成功，0 错误；匿名及无效 ID 拒绝行为已实测。账号全部同步开关仍关闭，全局 `BatchCount=18`、`OnlySyncNew=true` 保持原值。继续真实链路验证前，需由操作者将一个已采集的普通短视频收藏到当前授权账号，使它出现在最新收藏首页。
