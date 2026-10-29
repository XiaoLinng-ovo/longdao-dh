---
name: "douyin-text-extract"
display_name: "抖音文案提取（代码版）"
display_name_en: "Douyin Text Extract"
description: "抖音口播文案本地全自动提取的代码实现。用户粘贴抖音分享链接（v.douyin.com 短链或 douyin.com/video 长链）后，一条命令跑完整流程：短链解析 → 真浏览器过 JS 风控 → 元数据与视频流提取 → 下载 → 音轨提取 → 本地 faster-whisper 转写 → 违禁词扫描 → 生成 Markdown 成品报告。当用户要求「跑代码提取抖音文案」「批量提取」「自动提取抖音口播」「一键提取抖音视频文案」，或需要以代码方式复现智能文案提取流程时使用。默认全程本地处理，不上传任何数据。"
description_zh: "抖音口播文案本地全自动提取的代码实现：真浏览器过风控 + 本地 Whisper 转写 + 违禁词扫描 + Markdown 报告，默认全程本地处理。"
description_en: "Local, fully automated Douyin video copy-text extraction pipeline: real-browser anti-crawl bypass, local faster-whisper ASR, compliance scan, Markdown report."
category: "writing"
version: "1.0.0"
author: "星华智联"
---

# 抖音文案提取（代码版）

「智能文案提取」技能的**本地代码实现**：把指令版的提取流程固化为一条 Python 命令，端到端自动完成，无需逐步手动执行。

**与 `ixhlink-skills-text-extract` 的分工**：那个是指令版（按 Phase 手动执行，适合需要人工判断的精细提取）；本技能是代码版（一键跑完，适合全自动、重复提取）。用户给抖音链接要文案时，优先用本技能跑代码；代码环境不全时再回退指令版。

---

## 何时使用

- 用户粘贴抖音分享链接，要求提取口播文案 / 视频文案 / 文案转写
- 用户明确要求「用代码跑」「自动提取」「批量提取」
- 需要可复现、可脚本化的提取流程（定时任务、批量处理）

不适用：快手 / 小红书 / 视频号链接（用 `ixhlink-skills-text-extract` 指令版）；未公开（需登录）的视频。

---

## 一键运行

```bash
/Users/mac/.workbuddy/binaries/python/envs/default/bin/python3 \
  <SKILL_DIR>/main.py "<抖音分享链接或整段分享文本>" [-o 输出目录] [选项]
```

`<SKILL_DIR>` 为本技能目录（即本 SKILL.md 所在目录）。输入可以是纯链接，也可以是「0.23 复制打开抖音，看看【…的作品】… https://v.douyin.com/xxxx 」这类整段分享文本，程序会自动提取其中的链接。

**参数：**

| 参数 | 默认 | 说明 |
|------|------|------|
| `-o, --output` | 当前目录 | 成品 Markdown 的输出目录 |
| `--model` | medium | Whisper 模型：tiny/base/small/medium/large-v3。medium 是中文质量与速度的平衡点 |
| `--compute-type` | int8 | CTranslate2 精度，CPU 可跑 |
| `--polish` | 关 | 调用自有 OpenAI 兼容端点生成优化朗读版/精简版（需 `OPENAI_API_KEY`） |
| `--keep-temp` | 关 | 保留中间文件（视频 mp4 与 16k 音轨 wav），便于排查 |

**耗时参考**：28 秒视频约 90 秒（首次运行需确认模型已缓存，medium 约 1.5GB）。

---

## 环境依赖（运行前自检）

三个外部依赖，缺任何一个都会在对应阶段报错：

| 依赖 | 用途 | 自检命令 |
|------|------|----------|
| faster-whisper | 本地 ASR 转写 | `/Users/mac/.workbuddy/binaries/python/envs/default/bin/python3 -c "import faster_whisper"` |
| ffmpeg + ffprobe | 音轨提取、时长探测 | `ffmpeg -version && ffprobe -version` |
| agent-browser CLI | 真浏览器过 `byted_acrawler` JS 风控 | `agent-browser --version` |

缺失时：faster-whisper 用 `/Users/mac/.workbuddy/binaries/python/envs/default/bin/pip install faster-whisper` 补装；ffmpeg 用 `brew install ffmpeg`；agent-browser 是 WorkBuddy 内置技能 CLI，确认 `agent-browser` 在 PATH 中。模型缓存用 `HF_ENDPOINT=https://hf-mirror.com` 加速（代码不内置该变量，命中不了镜像时在命令前加）。

---

## 流程与降级阶梯（代码模块映射）

```
链接校验 → 短链解析 → 真浏览器过风控 → 元数据 + 视频流地址
   → 下载视频 → 提取 16kHz 单声道音轨 → 本地 ASR 转写
   → 违禁词扫描 → （可选 LLM 润色）→ Markdown 报告
```

| 阶段 | 模块 | 要点 |
|------|------|------|
| 链接校验与短链解析 | `resolver.py` | 从整段分享文本中正则提取链接；UA 请求解析 302 拿 video_id |
| 真浏览器会话 | `browser.py` | `open → wait load → settle 3s → eval → close`；退出必须 close，防僵尸 daemon |
| 元数据提取 | `metadata.py` | **只认 `data-e2e` DOM 标记**（见下方坑位①） |
| 视频下载 | `downloader.py` | 签名 URL 有时效，**拿到立即下载**；校验 UA/Referer + MP4 magic number |
| 音轨提取 | `asr.py` | ffmpeg 转 16kHz 单声道 PCM |
| 本地转写 | `asr.py` | faster-whisper medium/int8，VAD + `initial_prompt`（见坑位②） |
| 合规扫描 | `compliance.py` | 医疗健康功效 / 绝对化夸大用语 / 金融收益承诺三类规则，**只提醒不改原文** |
| LLM 润色（可选） | `llm.py` | 仅设了 `OPENAI_API_KEY` 且加 `--polish` 才外发 |
| 报告生成 | `report.py` | 输出 `抖音文案_{作者}_{标题}.md` |

**为什么必须真浏览器**：curl / WebFetch 没有 JS 引擎，永远停在 `byted_acrawler` 签名挑战页；真浏览器天然能执行签名、写 Cookie 并 reload，是拿到渲染后页面数据的唯一手段。物理降级底线：只要视频能播放，音轨就一定存在——下载后走本地 ASR，不依赖任何平台接口。

---

## 关键坑位（改代码前必读）

1. **元数据只能从 `data-e2e` DOM 标记取**。抖音网页是 SPA 客户端渲染，SSR JSON（`_ROUTER_DATA` / `RENDER_DATA`）拿不到 `item_list`（RENDER_DATA 只是 DOM 元素）。可靠标记：`h1`（标题）、`[data-e2e="detail-video-publish-time"]`、`[data-e2e="user-info"]`、`[data-e2e="video-player-digg"]` 等。改选择器前先在浏览器里实测。
2. **medium 模型在本机默认不输出中文标点**（2026-10 实测，开/关 VAD、多轮验证均不输出）。已在 `asr.py` 用 `INITIAL_PROMPT` 修复——它同时负责保持阿拉伯数字风格（"4枚"而非"四枚"）。**更换模型后必须重新验证标点与数字格式**，失效就改 `INITIAL_PROMPT` 的示例文本。
3. **视频流是签名 URL，有时效**：浏览器会话内拿到地址后要立即下载，不要落地传输给别的流程后再下。
4. **对同一文件的多次编辑必须串行**：并行下发会互相覆盖（后写者赢），曾因此丢失 `INITIAL_PROMPT` 常量定义导致 `NameError`。
5. **等 SPA 渲染必须轮询，不能固定 sleep**：抖音详情页数据客户端异步加载（页面停留"视频数据加载中"），实测 3s 不够、慢时要 10s+ 才出 h1 和 video 元素；固定 sleep 会间歇性拿到空元数据 + 假流地址（0.2MB/2.6s 的无音轨文件）。`browser.py` 已改为轮询「h1 有文本且存在 video」才算就绪（30s 超时），渲染后再 settle 1.5s 让互动数据填充。
6. **模型可能输出竖排变体标点**（如 `﹑` 而非 `、`）：`initial_prompt` 引导后仍可能出现，`asr.py` 内置归一化映射表统一修回标准中文标点。

---

## 隐私边界

- **默认全程本地**：解析、下载、转写、扫描全部在本机完成，不上传任何数据。
- **`--polish` 是唯一外发路径**：只有显式加 `--polish` 且设置了 `OPENAI_API_KEY` 时，原文字口播才会发送到自有 OpenAI 兼容端点。用户介意时必须明确告知并征得同意。
- 只处理用户主动提供的公开分享链接；不登录、不爬私密内容。

---

## 失败处理对照

| 报错关键词 | 原因 | 处理 |
|------------|------|------|
| `输入中未找到抖音链接` | 粘贴内容里没有 douyin 链接 | 请用户重新提供分享文本 |
| `未找到 agent-browser 命令` | CLI 不在 PATH | 按上文自检补装 |
| `打开页面失败` / `未能从播放器获取视频流地址` | 风控升级或视频需登录 | 重试一次；仍失败则回退 `ixhlink-skills-text-extract` 指令版手动提取 |
| `页面数据渲染超时` | SPA 数据加载异常慢 / 网络抖动 | 直接重试；连续失败检查网络或回退指令版 |
| 下载到几百 KB 的"视频"、ffmpeg 报无音轨 | 拿到的是占位假流（渲染未完成就取了 video 地址） | 确认 `_wait_rendered` 轮询生效；不要跳过渲染等待 |
| `ASR 转写` 相关异常 | 模型未下载 / ffmpeg 缺失 | 按自检表补齐；首次跑确认模型缓存落盘 |
| 输出全文无标点 | 换了模型且 initial_prompt 失效 | 按坑位②调整 `INITIAL_PROMPT` |

---

## 输出说明

成品为 Markdown 报告，包含：视频元数据（标题 / 作者 / 发布时间 / 点赞评论收藏分享）、原版口播全文（带时间戳分段）、违禁词提醒（如有）、口播时长参考；加 `--polish` 时附优化朗读版与精简浓缩版。文件名：`抖音文案_{作者}_{标题}.md`，保存在 `-o` 指定目录。
