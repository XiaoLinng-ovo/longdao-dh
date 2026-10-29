# 本地语音网关部署与使用

核验日期：2026-10-21。

网关已在本机运行，使用本地开源模型，不调用外部计费语音接口。

## 当前配置

| 能力 | 配置 |
| --- | --- |
| 网关 | http://127.0.0.1:8001/v1 |
| 转写 | faster-whisper-large-v3-turbo，多语言，CPU/int8 |
| 中文配音 | kokoro-zh，sherpa-onnx，Kokoro v1.1 int8 |
| 默认音色 | zf_001（女声） |
| 可选音色 | 女声 zf_001、zf_002、zf_003；男声 zm_009、zm_010 |
| 字幕 OCR | RapidOCR，模型标识 rapidocr-zh |
| 推理并发 | ASR、OCR、TTS 共用单任务锁；CPU 4 线程 |

平台入口：裂变短视频 → 口播与镜头 → 语音模型配置。“检查连接”查询真实就绪状态；“测试转写与配音试听”会实际合成并转写短音频。配置修改后先保存再测试。此测试仅允许本机网关。网关连接独立于聊天模型，不会更改工作区其他模型配置。

## 转写、字幕与确认

处理视频时优先提取可用的中文内嵌字幕轨道；单条轨道解析失败会继续尝试其他轨道。没有可用轨道时使用 RapidOCR 对画面采样识别烧录字幕。ASR 口播转写与字幕作为独立证据保留并对照，差异供人工复核，不会静默覆盖。

转写文字和时间戳可编辑、增删片段、定位播放原视频，也可采用字幕文字校对。必须人工确认后才能继续生成分镜；确认后再编辑会使旧分镜失效，重新分析会清理旧确认和下游关联。字幕可能是商品标签而非口播，OCR 也可能漏字或误读。字幕与 ASR 都不是商品事实来源，商品名、规格、价格、效果仍须按真实商品资料核查。

没有音轨但有可用字幕时可以形成待确认草稿；两种证据都缺失时明确失败。

## 部署命令

在项目根目录运行：

~~~powershell
npm run speech:start
npm run speech:status
npm run speech:stop
~~~

首次部署另一台 Windows 机器时：

~~~powershell
npm run speech:setup -- -UvPath D:/hermes/bin/uv.exe
npm run speech:start
npm run speech:configure
npm run speech:verify
~~~

setup 准备专用 Python 3.11 环境、锁定依赖和模型；正式推理不会下载模型。更新环境前先停止服务。configure 会备份原语音配置并更新所选工作区；多工作区时必须明确目标，不要重复配置当前部署。verify 经真实平台适配器运行本地男女声合成、转写和错误输入检查，不调用付费接口。

## 本地文件与安全

- 服务：services/speech-gateway/gateway.py；模型准备：services/speech-gateway/prepare.py。
- 依赖锁：services/speech-gateway/requirements.lock.txt。
- 虚拟环境、权重、日志、验证报告及配置备份位于 .local/speech-gateway/。
- Bearer 密钥位于 .local/speech-gateway/gateway-token.key；不要输出、公开或提交。
- 只监听 127.0.0.1。/health 只表示进程存活；受鉴权的 /ready 检查模型是否就绪。
- Windows espeak-ng 不兼容中文路径；网关会在 TEMP 建立并校验 ASCII 路径联接。TEMP/TMP 含中文时需给进程设置 ASCII 临时目录。

## 固定模型

- ASR：dropbox-dash/faster-whisper-large-v3-turbo，revision 0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf。
- ASR model.bin SHA256：e76620f83d5f5b69efd3d87e3dc180c1bd21df9fbebacfd4335e5e1efcc018da。
- Kokoro：sherpa-onnx 官方 tts-models 的 kokoro-int8-multi-lang-v1_1.tar.bz2；SHA256 a1e94694776049035c4f2c6529f003aaece993c76aae9a78995831c3c4dcafc6。
- zf_001 映射到模型包内 speaker 3；升级模型后重新试听。许可材料位于 .local/speech-gateway/licenses/，评估见 open-source-speech-integration.md。

## 实测与限制

2026-10-21 最近一次本机探测：zf_001 生成 11.316 秒 WAV 耗时 21.087 秒；zm_009 生成 11.210 秒耗时 21.190 秒；约 11 秒测试音频 ASR 推理耗时 13.141 秒。报告为 .local/speech-gateway/verification/report.json。这是合成语音往返测试，不是带背景音乐的真实视频准确率评测；样例仍有同音误识别，商品名、规格和价格必须人工复核。分段时间戳不是逐字强制对齐，Kokoro 不支持克隆声音或精细情绪控制。

| 能力 | 限制 |
| --- | --- |
| 转写 | 文件 32MB、解码后 600 秒；请求超时 15 分钟 |
| 字幕 OCR | 视频 250MB；采样间隔 0.5–2 秒；超时 10 分钟 |
| 配音 | 文本 1200 字符、输出 16MB；超时 120 秒 |

ASR、OCR、TTS 共用单任务锁，并行调用会返回繁忙。大小上限不保证长输入能快速完成。

## 验证范围

本机已完成依赖和模型准备、就绪探测、男女声 WAV、FFprobe、测试 MP4 音轨提取和转写。最近回归通过：后端转写证据/语音相关 8 项，前端确认流程 18 项，原创流程隔离集成 1 项、原素材裂变隔离集成 1 项。隔离集成中的 ASR/TTS/视觉/视频模型响应为模拟；没有调用付费视频生成接口，实际 AI 新镜头需要另行配置并验证视频模型。
