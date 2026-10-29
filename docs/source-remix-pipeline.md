# 原素材口播裂变链路

更新日期：2026-10-20。

## 当前状态

已接入真实原视频读取、口播转写、画面采样与卖点匹配、脚本改写、合成配音、原素材剪辑、字幕烧录、成片预览与人工审核。服务端真实模式使用 `renderMode: source-remix`，不会在失败时用无声文字演示视频冒充成片。

当前工作区网关的转写 `/v1/audio/transcriptions` 和配音 `/v1/audio/speech` 实测均返回 HTTP 404。聊天模型可用不代表支持语音接口；必须先补充兼容语音连接，才能处理用户真实视频。已有端到端验证使用本地 ASR/TTS/模型响应，调用真实队列、FFmpeg、存储和审核接口，不代表外部语音服务已跑通。

## 使用步骤

1. 在短视频素材中准备可读取的原视频文件，并完成原素材审核。只有抖音网页链接的素材不能直接剪辑，也不需要接入 RPA。
2. 在模型配置中添加可用连接；画面分析需要支持图像输入的聊天模型。语音连接必须同时支持下面约定的 ASR/TTS 接口。
3. 进入“裂变短视频”，展开“口播与镜头 → 语音模型配置”，选择连接、转写模型、配音模型和音色，再保存。密钥复用工作区模型配置，仅保留在服务端。
4. 点击“口播转写与镜头匹配”，查看原口播分段时间戳、画面依据和对应卖点。转写音频与采样画面会发送给所配置的服务商，使用前确认素材授权及服务商数据处理约定。
5. 生成并查看 AI 分镜脚本。脚本包含原片起止时间、卖点和新口播；单条生成直接执行已保存的脚本，不会再悄悄改写一次。
6. 生成单条视频，或选择裂变数量生成不同版本。成功后展示真实 MP4，可以播放、下载并进入审核中心；只有审核通过的成片才能推送投流。

重新分析原片或重新生成分镜，会清除下游旧任务关联，避免混用不同来源的结果。任务 ID、输入商品和素材关系保存在工作流中，返回页面可恢复；服务端仍重新核验工作区、原素材和分析结果的对应关系。

## 语音接口约定

| 用途 | 路径与格式 | 必需能力 |
| --- | --- | --- |
| 转写 | `POST /v1/audio/transcriptions`，multipart 文件、`response_format=verbose_json`、分段时间戳 | 返回非空 `segments`，每段包含合法的 `start`、`end`、`text` |
| 配音 | `POST /v1/audio/speech`，JSON，`response_format=wav` | 根据新口播返回可解码 WAV；支持配置中的模型和音色 |

默认模型名为 `whisper-1`、`tts-1`，默认音色为 `alloy`，只是配置初始值，不保证任意网关都支持。服务基址可以包含或不包含 `/v1`；请求超时为 120 秒，接口拒绝、超时、非法时间戳或无效音频会明确报错，不伪造转写或配音。

语音公开配置通过 `GET /api/v1/fission-pipeline/config` 读取，仅平台管理员可通过 `PUT` 修改。保存位置为工作区设置 `api-credentials.providers.fission_audio.publicConfig`，不覆盖其他供应商设置。

## 合成与审核边界

- 运行环境需要 PostgreSQL、对象存储、FFmpeg/FFprobe；异步工作流应保持 Redis 与 generation worker 正常运行。FFmpeg 需要 H.264/AAC 编码和 ASS 字幕滤镜，中文字体使用 Microsoft YaHei。
- 原视频最长约 10 分钟，宽高均不超过 4096；转写提取单声道 16kHz MP3。没有音轨时明确失败，不猜测口播。
- 当前视觉分析使用 4 张真实采样帧，不是逐帧镜头切分。无法从采样画面核实的商品功效、价格和承诺，仍需人工核对。
- 每版允许 1 至 12 个原片镜头，最短 0.4 秒；单镜头新口播不超过 180 字符、合成音频不超过 30 秒，成片不超过 120 秒。配音长于选定片段时会循环该片段。
- 成片输出 720×1280、24fps 的 MP4，保留原片比例并留边，替换原始音轨，不克隆人物声音，也不自动做口型同步、去除原片内嵌字幕或添加背景音乐。
- 字幕来自新口播，按句分配估算时间，记录 `subtitleTiming: sentence-estimated`，不是逐字强制对齐。必须预览审核字幕、音画节奏、原片内嵌字幕和人物口型冲突。
- 成片关联原商品、原视频、原资产、分析任务、输出剪辑时间线和语音配置。合成完成后再次核验原素材仍可用且审核通过；生成中归档或撤回原素材会停止保存。
- 批量模型必须返回约定数量且不完全重复的剪辑方案，否则失败，不用模板补齐。成片初始状态为待审核，不自动投放。

## 已有验证

- 后端聚焦测试：31 项，包含时间戳与边界校验、真实源画面保留、中文字幕像素、替换音轨、文件可解码性及错误脱敏。
- 前端聚焦测试：5 个文件、21 项，覆盖真实任务门禁、分析恢复、配置保存、单条/批量预览任务关联和持久化。
- 隔离队列集成测试：1 项，真实 API → 队列 → FFmpeg → 存储 → 预览与审核；ASR/TTS/聊天响应使用本地测试服务。创建 3 条可预览成片，检查审核通过/拒绝、重复脚本、越界镜头、跨商品/工作区限制和生成中归档边界，最后清理隔离数据。
- 浏览器：1440px 桌面及 390px 手机布局，时间戳和镜头表可见、预览实际播放、视频画面像素非空；手机成片区自适应单列。
- 全仓类型检查、Web 与 Server 构建通过。未运行会访问用户数据和真实付费接口的全量测试。

### 复验命令

在项目根目录运行后端聚焦测试：

```powershell
node --env-file=.env --import tsx --test tests/speech-remix.test.mts tests/ai-generation.test.mts tests/generation-worker.test.mts tests/video-frame-analysis.test.mts tests/media-rendering.test.mts
node --env-file=.env --import tsx --test tests/fission-pipeline.integration.test.mts
```

队列集成测试需要本地 Redis、数据库、存储和运行中的 generation worker；使用独立临时工作区，不修改现有业务数据。

在 `apps/web` 目录运行前端聚焦测试：

```powershell
npx --no-install vitest run src/pages/content-fission/ContentFissionPage.real.test.tsx src/pages/content-fission/ContentFissionPage.test.tsx src/pages/content-fission/FissionPipelinePanel.test.tsx src/app/routes.fission.test.tsx src/app/types.fission.test.ts
```
