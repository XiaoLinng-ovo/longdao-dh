# dyextract — 抖音口播文案提取（技能「智能文案提取」代码实现）

把技能 SKILL.md 中验证过的抖音口播提取流程，落成了可直接运行的 Python CLI。
**默认全程本地处理**：不依赖任何第三方文本接口，不上传数据（除非显式开启 `--polish`）。

## 能力映射（技能降级阶梯 → 代码模块）

| 技能流程 | 代码实现 |
|---|---|
| 链接校验 / 平台识别 / 短链解析 | `dyextract/resolver.py`：curl 跟随 302 拿视频 ID；支持从整段分享文本中提取链接 |
| 第 3 级：真浏览器过 JS 风控 | `dyextract/browser.py`：封装 agent-browser（open → wait → eval → close） |
| L0 页面元数据（标题/作者/时间/互动数） | `dyextract/metadata.py`：按 data-e2e DOM 标记提取（2026-10 实测稳定） |
| 签名流地址 → 本地视频 | `dyextract/downloader.py`：UA + Referer，立即下载，校验 MP4 魔数 |
| 音轨提取 + 本地 ASR（L3 保底） | `dyextract/asr.py`：ffmpeg 提 16k 单声道 → faster-whisper medium int8，CPU 可跑 |
| 违禁 / 敏感词扫描 | `dyextract/compliance.py`：规则引擎，仅供参考 |
| 六区块成品报告 | `dyextract/report.py` |
| 优化朗读版 / 精简浓缩版 | `dyextract/llm.py`：可选，默认关闭 |

**未单独实现 L1「AI 章节要点」**：它是平台对音轨的摘要，而本地 ASR 直接产出逐字稿，信息完整度更高，代码路径上已被 ASR 覆盖。**L2「字幕文本」**网页版不暴露，无可实现路径。

## 环境依赖

1. Python 3.10+
2. ffmpeg（音轨提取）：`brew install ffmpeg`
3. agent-browser CLI（JS 风控验证，本环境已验证可用）
4. faster-whisper：`pip install -r requirements.txt`

本机已验证环境（模型已缓存约 1.5GB，免重复下载）：

```bash
/Users/mac/.workbuddy/binaries/python/envs/default/bin/python3 main.py "<分享文本>" -o <输出目录>
```

## 使用

```bash
python3 main.py "<抖音分享链接或整段分享文本>" [选项]
```

示例（直接粘贴带杂质的分享文本，自动提取链接）：

```bash
python3 main.py "0.74 复制打开抖音，看看【科技大观的作品】高科技智能跟随拉杆箱# 科技 https://v.douyin.com/aQ8pp4ACl8A/ 08/13 cNj:/ :1pm w@S.yT" -o .
```

输出：`抖音文案_{作者}_{标题}.md`，含技能固定的六个区块 + 文案时长参考。

## 参数

| 参数 | 说明 |
|---|---|
| `input` | 分享链接或整段分享文本（自动提取其中的链接） |
| `-o / --output` | 成品输出目录，默认当前目录 |
| `--model` | `tiny` / `base` / `small` / `medium` / `large-v3`，默认 `medium` |
| `--compute-type` | CTranslate2 精度，默认 `int8`（CPU）；有 GPU 可试 `float16` |
| `--polish` | 启用 LLM 生成优化/精简版，需 `OPENAI_API_KEY`（可选 `OPENAI_BASE_URL` / `OPENAI_MODEL`） |
| `--keep-temp` | 保留中间文件（视频与音轨），便于排查 |
| `--version` | 查看版本 |

## 隐私说明

- 默认全本地：视频下载、音轨提取、ASR 转写、报告生成均在本机完成。
- `--polish` 会把口播原文发送到**你自配的** OpenAI 兼容端点（可指向本地模型服务）；不配置则对应区块输出占位说明，数据不外发。

## 已知局限

- 需登录才能观看的视频无法处理（脚本明确报错，不绕过登录墙）。
- 签名流地址有时效（约数分钟），下载失败时重跑一次即可。
- CPU 转写速度参考：28 秒音频约 40 秒；4 分钟音频约 15–20 分钟（建议后台跑）。
- 违禁词扫描为关键词规则，可能存在误报 / 漏报，仅作通用合规参考，不代表平台官方审核意见。
- 转写稿按「只校正、不润色」原则处理；个别同音误识别需人工复核（如「减速带」可能被误识）。
