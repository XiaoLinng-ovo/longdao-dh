# 管理后台登录店透视

平台管理员用已绑定专用浏览器的原账号和工作区登录龙道。在「数据选品 → 数据采集」中，若尚未绑定，先通过「登录百应」完成绑定。然后暂停采集或等任务结束，点击「登录店透视」。弹窗显示的是正在供采集使用的 Chromium 完整画面，包括工具栏。打开店透视工具栏图标或在百应页触发店透视原生登录，在原界面完成短信或图形验证；如果原界面提供二维码，可直接扫码。不生成替代二维码、不自动发送短信。建议从有实体键盘的电脑操作。

完成后点击「结束远程操作」。这不会注销百应或店透视，也不会自动继续采集。弹窗显示「专用浏览器已连接」只代表远程画面连接成功，不代表店透视登录成功。

## 一次性部署

先按现有流程发布新版 API 和 Web。已有专用 Chromium 且内部 VNC 仍在运行的环境，在**现有 Compose 部署目录**执行以下命令。`--api` 写 Compose 的服务名（不是容器名），`--port` 写原始 TCP VNC 端口（不是 noVNC 网页端口）。

```sh
node /path/to/longdao-dh/scripts/deploy-buyin-plugin-desktop.mjs check --api=api --port=5900
node /path/to/longdao-dh/scripts/deploy-buyin-plugin-desktop.mjs apply --api=api --port=5900
```

`check` 只读，不重启服务。检查通过后，维护窗口运行 `apply`：检测未完成的运行中任务、防止覆盖已有的不同端口，将端口写入 PostgreSQL，重启现有 API 容器并复查 API 就绪、Chromium 和 VNC。暂停的任务保留，不会被脚本恢复。运行前确认没有待执行的采集安排、没有人在直接操作 VNC，并已核对该 VNC 与采集 Chromium 是同一个显示；探测无法替代这个核对。脚本不替代原有 API、Web 镜像发布，不改网关，不自动启动或替换浏览器。若当前使用自定义 Compose 参数，传入同样的 `--project-dir` 和一个或多个 `--file`（按原顺序）。

若源码与 Compose 在同一目录，也可执行 `npm run deploy:buyin-plugin-desktop -- apply --api=api --port=5900`；`apply` 自带前置检查，不要求先运行 `check`。

### 没有现成的 VNC

可使用仓库的 [`deploy/buyin-plugin-desktop/compose.yaml`](../deploy/buyin-plugin-desktop/compose.yaml) 和 Dockerfile，作为现有 Compose 的最后一个 `-f` 文件。模板只启动 `buyin-desktop-rfb`，不启动第二套 Chromium。原浏览器容器还没有对外部受信容器共享 X11 socket 和 Xauthority 时，需由运维把同一个专用 Xvfb 的 socket 目录和授权文件挂载到宿主机路径后再使用模板。不得以 `xhost +` 代替 Xauthority。

模板中的部署变量：

| 变量 | 用途 |
| --- | --- |
| `BUYIN_DESKTOP_BUILD_CONTEXT` | 此仓库 `deploy/buyin-plugin-desktop` 的绝对路径 |
| `BUYIN_DESKTOP_API_SERVICE`、`BUYIN_DESKTOP_RFB_PORT` | API 服务名、环回端口；默认 `api`、`5900` |
| `BUYIN_BROWSER_UID`、`BUYIN_BROWSER_GID` | 原专用浏览器的非 root UID/GID |
| `BUYIN_XVFB_DISPLAY` | 原专用 Chromium 的 `DISPLAY`，例如 `:99` |
| `BUYIN_X11_SOCKET_DIR`、`BUYIN_XAUTHORITY_FILE` | 原显示共享的宿主机 socket 目录、Xauthority 文件 |

配置后，对包含模板的 Compose 项目执行 `docker compose ... up -d --no-deps --build buyin-desktop-rfb`，再运行上述 `check` 和 `apply`。若生产 API 容器被**重建**（而不是重启），随 API 共用网络的显示服务也应由运维重新接入并复查。所有模板变量是基础设施参数，应用的 VNC 端口仍由 PostgreSQL 管理。

### 手动接入与网关检查

1. 发布新版 API 和 Web，并保留现有百应绑定和专用 Chromium 的持久化用户资料目录。复用已有有界面 Chromium 和 Xvfb，不创建第二套 Chrome。把 VNC 服务接到此 Chromium 的同一个 `DISPLAY`，例如使用 x11vnc 并设置 `-display`、`-localhost`、`-listen 127.0.0.1`、`-rfbport 5900`、`-forever`、`-nosel`。实际显示编号由运维确认。若现有 noVNC 已有 VNC 上游，直接复用其本机 **TCP RFB 端口**，不是 `vnc.html` 或 websockify 端口。
2. VNC 必须能从 API 访问 `127.0.0.1:5900`，在容器部署中可让浏览器和 API 共用网络命名空间。服务支持由 API 做身份验证的内部 RFB 连接，不在网页配置 VNC 密码，不直接发布 VNC、websockify、X11 或 CDP 端口。该网络与显示会话只放受信服务，浏览器以专用非 root 账号运行，不混用日常桌面，不挂载账号密钥、其他业务资料或宿主 Docker socket。不要开放桌面终端入口或启动其他应用；远程控制的是整个专用显示，不能依赖网页遮罩限制其能力。
3. 保留既有 PostgreSQL 插件采集配置 (`BUYIN_COLLECTOR_ENABLED=true`、`BUYIN_COLLECTOR_PLUGIN_DOWNLOADS=true`、`BUYIN_COLLECTOR_HEADLESS=false`、`BUYIN_COLLECTOR_CDP_URL`)，新端口通过运行时配置工具写入生产 PostgreSQL，然后由运维重启 API 载入配置。若端口未配置，接管入口默认不可用。不要改 `.env`，也不要恢复或重复启动暂停的采集任务。

   ```sh
   printf '%s' 5900 | npm run config:set -- --key=BUYIN_PLUGIN_DESKTOP_VNC_PORT
   ```

4. HTTPS 网站应把同源 `/api/v1/buyin-plugin-desktop/*` 交给同一个 API（创建会话和接管连接均走该实例）；启用 WebSocket 升级，保留 `Origin` 和平台会话 Cookie，将正式网站地址纳入 `WEB_ORIGIN`。现有 Caddy 配置如已把 `/api/*` 不改路径直接 `reverse_proxy` 给 API，应沿用该规则，并实测 WS 返回 101。如使用项目自带 `scripts/serve-public-web.mjs`，其代理支持这个升级路径。功能面向一套专用 Chromium 对应一个采集 API 实例；不要让多副本或外部 CDP 客户端同时操控同一浏览器。

## 原视频下载认领

- 使用店透视下载记录补救丢失的 Chrome 回调，需要在 PostgreSQL 运行时配置中设置 `BUYIN_COLLECTOR_PLUGIN_EXTENSION_ID`。未配置时，仍可凭匹配的 Chrome 下载事件或视频 ID 文件名认领；不读取任何扩展下载记录，无凭据的通用文件名不会入库。请在实际运行采集的专用浏览器打开 `chrome://extensions`，开启开发者模式，复制已加载的店透视 ID（32 位 a–p 小写字母）。不要从其他机器或按插件版本推断 ID。停掉所有共用目标库且不认识此键的旧版实例，再使用包含本配置项的新版发布包执行以下命令并启动新版 API。仅改 `.env` 不会覆盖 PostgreSQL 配置。

  ```sh
  printf '%s' '<实际加载的店透视扩展ID>' | npm run config:set -- --key=BUYIN_COLLECTOR_PLUGIN_EXTENSION_ID
  ```

- 先定位商品详情页和视频卡片，每次点击使用独立的 `plugin-downloads/<视频ID>-<随机标识>` 目录。Chrome 保留插件建议的原名，不强制改成无后缀的 GUID。
- 单条下载默认允许连续 40 秒没有字节增长。匹配的 Chrome 下载事件、店透视下载记录或当前独立目录中单个普通文件的字节数增长会重新计时。已有下载证据时再留最多 5 秒核对完成状态，单次点击起累计最多等待 60 分钟，宽限也受此总时限限制。重复进度通知和文件改名不会刷新字节增长计时。整次任务仍受 `BUYIN_COLLECTOR_TIMEOUT_MS` 限制，默认 90 分钟。
- 只接收本次目录里的单个已完成文件。通过配置指定的店透视下载记录、匹配的 Chrome 下载事件，或明确写在文件名前缀中的视频 ID 确认归属。店透视使用 `download.mp4` 等通用名字且无匹配 Chrome 事件时，只能通过指定扩展的已完成下载记录认领，实际路径和字节数必须吻合。不读其他扩展的记录；临时文件、错误 ID 和多个候选不会进入入库目录，也不要手动改名。
- 认领后移入 `plugin-videos/<视频ID>.mp4`，通知 API 按任务、商品 ID 和视频 ID 绑定原素材。浏览器与采集器如果运行在不同容器里，采集任务目录须以**相同的绝对路径**挂载到两个容器，且两个实际进程账号都有对应读写权限。专用浏览器采集时不要手动触发其他下载。
- 验收时逐条区分下载、认领、上传和素材绑定；`stage=archived` 表示本地文件已认领，不代表对象存储或素材绑定已完成。未认领的旧任务文件不会按时间或文件顺序自动补挂。

## 回归与回滚

- 验证同一绑定管理员可以看到 Chrome 工具栏、打开店透视弹窗并输入验证码；连接另一工作区、换账号或同时尝试接管应被拒绝。关闭弹窗后，已登录的插件状态应仍在专用 Chrome；当需要验证持久化时，安排维护窗口重建容器验证资料目录正常挂载。
- 同一时刻仅允许一个控制会话；关闭、断线、最长 15 分钟到期或权限校验失败后释放。远程操作期间手动采集不可开始或继续，定时任务等待下一次调度检查。会话凭据、远程画面和键鼠内容不进入应用数据库、幂等缓存或应用日志；也应在网关/APM 禁止记录这些内容。
- 用一条获得下载授权的素材验收下载、MP4 解码、对象存储回读及原素材播放。打开浏览器画面或登录店透视均不代表这条业务链路已经通过。
- 若回滚到不识别 `BUYIN_COLLECTOR_PLUGIN_EXTENSION_ID` 的旧版本，先备份该配置值，并由运维从 PostgreSQL 运行时配置中移除这一项，再启动旧版 API。置空不等于移除，旧版仍会拒绝未知配置键。
- 回滚时，把 PostgreSQL 的新端口配置设为空（`config:set` 加 `--allow-empty`）并重启 API；如 VNC 服务专为此功能启动，可另行停掉。保留原有百应绑定、扩展和 Chromium 用户资料。
