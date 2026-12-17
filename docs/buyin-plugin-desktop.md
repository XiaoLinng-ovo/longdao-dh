# 管理后台登录店透视

平台管理员用已绑定专用浏览器的原账号和工作区登录龙道。在「数据选品 → 数据采集」中，若尚未绑定，先通过「登录百应」完成绑定。然后暂停采集或等任务结束，点击「登录店透视」。弹窗显示的是正在供采集使用的 Chromium 完整画面，包括工具栏。打开店透视工具栏图标或在百应页触发店透视原生登录，在原界面完成短信或图形验证；如果原界面提供二维码，可直接扫码。不生成替代二维码、不自动发送短信。建议从有实体键盘的电脑操作。

完成后点击「结束远程操作」。这不会注销百应或店透视，也不会自动继续采集。弹窗显示「专用浏览器已连接」只代表远程画面连接成功，不代表店透视登录成功。

## 一次性部署

1. 发布新版 API 和 Web，并保留现有百应绑定和专用 Chromium 的持久化用户资料目录。复用已有有界面 Chromium 和 Xvfb，不创建第二套 Chrome。把 VNC 服务接到此 Chromium 的同一个 `DISPLAY`，例如使用 x11vnc 并设置 `-display`、`-localhost`、`-listen 127.0.0.1`、`-rfbport 5900`、`-forever`、`-nosel`。实际显示编号由运维确认。若现有 noVNC 已有 VNC 上游，直接复用其本机 **TCP RFB 端口**，不是 `vnc.html` 或 websockify 端口。
2. VNC 必须能从 API 访问 `127.0.0.1:5900`，在容器部署中可让浏览器和 API 共用网络命名空间。服务支持由 API 做身份验证的内部 RFB 连接，不在网页配置 VNC 密码，不直接发布 VNC、websockify、X11 或 CDP 端口。该网络与显示会话只放受信服务，浏览器以专用非 root 账号运行，不混用日常桌面，不挂载账号密钥、其他业务资料或宿主 Docker socket。不要开放桌面终端入口或启动其他应用；远程控制的是整个专用显示，不能依赖网页遮罩限制其能力。
3. 保留既有 PostgreSQL 插件采集配置 (`BUYIN_COLLECTOR_ENABLED=true`、`BUYIN_COLLECTOR_PLUGIN_DOWNLOADS=true`、`BUYIN_COLLECTOR_HEADLESS=false`、`BUYIN_COLLECTOR_CDP_URL`)，新端口通过运行时配置工具写入生产 PostgreSQL，然后由运维重启 API 载入配置。若端口未配置，接管入口默认不可用。不要改 `.env`，也不要恢复或重复启动暂停的采集任务。

   ```sh
   printf '%s' 5900 | npm run config:set -- --key=BUYIN_PLUGIN_DESKTOP_VNC_PORT
   ```

4. HTTPS 网站应把同源 `/api/v1/buyin-plugin-desktop/*` 交给同一个 API（创建会话和接管连接均走该实例）；启用 WebSocket 升级，保留 `Origin` 和平台会话 Cookie，将正式网站地址纳入 `WEB_ORIGIN`。现有 Caddy 配置如已把 `/api/*` 不改路径直接 `reverse_proxy` 给 API，应沿用该规则，并实测 WS 返回 101。如使用项目自带 `scripts/serve-public-web.mjs`，其代理支持这个升级路径。功能面向一套专用 Chromium 对应一个采集 API 实例；不要让多副本或外部 CDP 客户端同时操控同一浏览器。

## 回归与回滚

- 验证同一绑定管理员可以看到 Chrome 工具栏、打开店透视弹窗并输入验证码；连接另一工作区、换账号或同时尝试接管应被拒绝。关闭弹窗后，已登录的插件状态应仍在专用 Chrome；当需要验证持久化时，安排维护窗口重建容器验证资料目录正常挂载。
- 同一时刻仅允许一个控制会话；关闭、断线、最长 15 分钟到期或权限校验失败后释放。远程操作期间手动采集不可开始或继续，定时任务等待下一次调度检查。会话凭据、远程画面和键鼠内容不进入应用数据库、幂等缓存或应用日志；也应在网关/APM 禁止记录这些内容。
- 用一条获得下载授权的素材验收下载、MP4 解码、对象存储回读及原素材播放。打开浏览器画面或登录店透视均不代表这条业务链路已经通过。
- 回滚时，把 PostgreSQL 的新端口配置设为空（`config:set` 加 `--allow-empty`）并重启 API；如 VNC 服务专为此功能启动，可另行停掉。保留原有百应绑定、扩展和 Chromium 用户资料。
