# 公网生产入口操作说明

本入口把 Vite 生产构建与现有 Fastify API 放在同一域名。它只监听本机 127.0.0.1:4173；Cloudflare Tunnel 指向该端口。原 5173 开发服务和隧道可暂时保留为回退入口。

## 一键托管测试入口

推荐使用以下命令统一管理后端、生产前端和临时隧道：

```powershell
npm run test-site:start       # 检查类型、构建、启动、登记新域名、验证公网入口
npm run test-site:status      # 查看当前域名、运行状态和版本
npm run test-site:update      # 发布修改，保留当前隧道网址
npm run test-site:reconnect   # 重建隧道，自动登记新网址，无需重启后端
npm run test-site:stop        # 等待任务退出，仅关闭该启动器拥有的服务
```

首次迁移时，原先手工启动的后端和公网网关可能仍占用端口。启动器会明确报错并拒绝接管或强杀它们；请先按原启动方式退出这两个本项目服务，再执行 `test-site:start`。不要按进程名称批量结束 Node 或 cloudflared。原手工隧道不会被启动器停止，新托管入口可能得到一个新网址，之后以 `status` 输出为准。

正常更新先完成类型检查和构建，再通过父子进程 IPC 请求后端等待 HTTP、下载和后台任务退出，加载新后端与新前端；90 秒仍未退出时报告失败，不强杀。不要在失败后把它当作更新成功。构建失败不会停止仍运行的旧服务。运行中服务已开始退出后若新进程无法启动，状态会明确标记失败，需要排查日志重试，不承诺运行时失败的自动回滚。

临时域名只由启动器从自己启动的隧道输出中提取，原子写入 `.local/runtime/public-web-origin.json`。后端按请求读取该文件，精确允许当前 HTTPS Quick Tunnel Origin，不使用 `*.trycloudflare.com` 或 `*`；替换或删除登记立即生效。`.env` 中手工配置的 `WEB_ORIGIN` 仍保留，启动器不修改或清理这些来源。新网址仍需重新登录，但不会因换入口而清空数据库资料。

只有公网 API 的数据库连接、实际后端发布编号、前端构建编号以及新域名图片上传预检全部通过，状态才标记为 `ready`。这是部署冒烟检查，不自动进行付费生成或用真实账号上传图片；完整图片上传另有隔离浏览器测试。

控制服务仅监听 `127.0.0.1`，需要本机随机管理令牌，不经过公网网关。管理状态和令牌在 `.local/runtime/public-test-site.json`，日志在同目录的 `public-test-*` 文件夹；不要分享这些文件。默认端口为 API 的 `PORT`（未配置时 4000）、网页 4173、控制 4199，可用 `PUBLIC_TEST_API_PORT`、`PUBLIC_TEST_WEB_PORT`、`PUBLIC_TEST_CONTROL_PORT` 指定；`CLOUDFLARED_PATH` 可指定本机 cloudflared 可执行文件。Windows 子进程以隐藏窗口运行。

## 手工启动方式

在项目根目录执行 npm run build:public-web。脚本使用 server 模式和 same-origin API 配置，写入 .local/public-web-builds/ 中的新版本；只有成功后才更新 .local/public-web-active.json。已运行的网关仍服务于旧版本，重启本项目的网关后才切换。历史版本不自动删除。

确认后端在 127.0.0.1:4000 正常运行，再执行 npm run start:public-web。默认端口是 4173，可用 PUBLIC_WEB_PORT 调整。需要选择旧版本时，可用 PUBLIC_WEB_DIST 指向保留的绝对构建目录，然后启动网关。不要修改或删除工作区中的其他服务。

在另一个后台进程执行 cloudflared tunnel --url http://127.0.0.1:4173 --no-autoupdate。手工模式仍需将新地址作为完整 Origin 加入根目录 `.env` 的 `WEB_ORIGIN` 并重新加载后端；托管模式自动完成域名登记。不要修改 `apps/web/.env.local` 的开发入口配置。Quick Tunnel 地址每次重建可能变化。

Windows 后台启动应使用 Start-Process -WindowStyle Hidden，分别保存标准输出与错误日志。停止或重启前核对端口、PID 与命令行，只操作本项目的 node scripts/serve-public-web.mjs、node --import tsx src/index.ts 和对应 --url http://127.0.0.1:4173 的 cloudflared 进程。不要按进程名批量停止 cloudflared 或 node，其他项目也可能正在使用。

## 验证

- 本地 http://127.0.0.1:4173/ 与公网根路径返回 HTML；公网 /api/health 返回 healthy 且 database 为 connected。
- 未登录访问 /product-selection 应重定向回登录页；登录页不请求 /@vite/client、/src/*.tsx 或大型视频目录。
- /api/不存在的路径应保留后端 JSON 404；/.env、/src/main.tsx、缺失静态资源应为 404。
- 对带哈希的 /assets/ 文件核对长期 immutable 缓存、文本压缩；HTML 可重新验证，API 应 no-store。
- 登录、退出、选品、视频素材、媒体 Range/206 及权限页面应使用测试账号和低副作用请求回归。真实广告、付费生成及第三方同步不属于冒烟测试。

## 回滚

如果新入口有问题，先保持原 5173 开发入口及旧隧道继续工作。核对新网关 PID 与命令行后停止该进程；把 PUBLIC_WEB_DIST 指向前一个 .local/public-web-builds/build-* 版本并重启网关，或退回原入口。重新验证登录与 /api/health。手工模式的新 tunnel 地址需要更新 WEB_ORIGIN，托管模式由 `test-site:reconnect` 自动登记。不要清理数据库、媒体目录或其他未跟踪文件，也不要执行 git reset --hard。

## 商品图片上传与预览

商品参考图使用 `POST /api/v1/assets/images`，由网站后端接收原始图片字节并写入私有对象存储，再登记素材与审计记录。浏览器不再获取或访问 `127.0.0.1:9000` 的存储签名地址，MinIO 端口不需要暴露到公网。图片预览使用鉴权接口 `/api/v1/assets/:id/content`，不重定向到私有存储。

接口在读取图片前验证登录与写权限，保留 Origin/CSRF 和工作空间隔离；限制单张 8MB，支持 PNG、JPEG、WebP，并核对文件头与 MIME 类型。文件大小和 SHA-256 由后端计算，登记失败会尝试清理刚上传的对象。上传日志包含请求 ID、工作空间、类型、字节数和最终素材 ID，不记录图片内容或签名 URL。

更新需要同时重启本项目后端与公网网关以加载代码和新构建，保留现有 Cloudflare 隧道及公网地址。只更新前端、没有加载新后端时，新上传接口尚不可用。旧的通用签名上传接口仍保留，本次调整仅覆盖商品参考图片，不代表所有视频直传已迁移。

回归：`node --env-file=.env --import tsx --test tests/product-image-upload.integration.test.mts tests/media-preview.integration.test.mts tests/public-web-gateway.test.mjs`。浏览器验证使用独立临时数据库和真实存储，需已运行本项目 5173 开发服务；设置 `IMAGE_UPLOAD_BROWSER_TEST=1` 后执行 `node --env-file=.env --import tsx --test tests/product-image-upload.browser.test.mts`，验证期间阻断浏览器访问 9000 端口，并在结束后清理测试数据库和图片。

## 已知边界

Quick Tunnel 和本机服务依赖电脑持续开机且网络可用；当前方案降低前端首屏请求与体积，不消除隧道本身的基础往返延迟。生产网关目前只代理普通 HTTP；如果未来增加 WebSocket 或 SSE，应先添加相应的端到端测试再扩展代理。

