# 开源语音转写与配音集成评估

评估日期：2026-10-20。当前状态：推荐方案已完成本机部署和工作区连接，实际转写与中文配音测试通过。部署、重启与实测限制见 [本地语音网关使用说明](local-speech-gateway.md)。

下文保留部署前的候选评估与设计依据；其中“建议”“尚未验证”等表述是调研时状态，当前实施状态以上述使用说明为准。

## 建议

针对当前 Windows、i5-12500H、约 16GB 内存、RTX 3050 Laptop 4GB 显存的环境，建议先使用：

- ASR：faster-whisper，多语言 small 模型，CPU/int8、单并发起步。
- TTS：sherpa-onnx 运行中文 Kokoro ONNX，优先评估 kokoro-int8-multi-lang-v1_1。
- 适配层：独立 Python HTTP 服务，向现有 Node 服务提供兼容的两个语音端点。
- 现成服务备选：Speaches。接口适配最少，但当前主分支锁定 Python 3.12，依赖包含 Gradio、pyannote、Piper、WebRTC 等；Windows 实际安装与中文发音依赖仍需验证。
- 表现力升级候选：CosyVoice。先对真实脚本试听，验证资源占用后再决定，不把 4GB 显存视为已满足部署要求。

这里的免费指使用本地开源组件和可获得的模型进行推理，不依赖按次付费的语音 API；仍有设备、存储、电力和维护成本。不能由此推导整个 AI 视频生成链路免费。

本报告未对这台电脑执行模型推理，速度、中文准确率和音质尚无实测结论。

## 候选项目与来源

1. [faster-whisper](https://github.com/SYSTRAN/faster-whisper)：MIT 代码，支持 CPU/int8，返回分段时间戳。它本身是推理库，需要 HTTP 服务。所选 [Systran/faster-whisper-small](https://huggingface.co/Systran/faster-whisper-small) 模型卡也标记 MIT。应选多语言 small，不能选仅英文的 small.en。GPU 路线须匹配 CTranslate2、CUDA、cuDNN 和驱动。
2. [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)：Apache-2.0 代码，支持 Windows 离线语音推理。官方 [Kokoro 文档](https://k2-fsa.github.io/sherpa/onnx/tts/pretrained_models/kokoro.html) 列出中英双语 v1_1、103 个音色及 int8 包。
3. [Kokoro](https://github.com/hexgrad/kokoro)：轻量 TTS 模型系列。中文 [Kokoro-82M-v1.1-zh 模型卡](https://huggingface.co/hexgrad/Kokoro-82M-v1.1-zh) 标记 Apache-2.0。ONNX 转换包、中文词典、发音前端及其他随附资源应逐项保留其许可和来源，不能用模型许可替代整套分发包许可。
4. [Speaches](https://github.com/speaches-ai/speaches)：MIT 代码，现成的兼容语音服务。已核对 [ASR 路由](https://github.com/speaches-ai/speaches/blob/master/src/speaches/routers/stt.py) 接受 verbose_json、timestamp_granularities[]；[TTS 路由](https://github.com/speaches-ai/speaches/blob/master/src/speaches/routers/speech.py) 接受 WAV；[Kokoro 执行器](https://github.com/speaches-ai/speaches/blob/master/src/speaches/executors/kokoro.py) 包含中文音色 zf_xiaobei、zm_yunxi 等，并按音色选择 zh。文档给出的 TTS 模型为 speaches-ai/Kokoro-82M-v1.0-ONNX；不要直接把 v1.1 原始模型 ID 填入该执行器。适配器的声音列表、模型格式和模型注册标签必须匹配。
5. [CosyVoice](https://github.com/QwenAudio/CosyVoice)：Apache-2.0 代码；官方 Fun-CosyVoice3-0.5B-2512 模型卡也标记 Apache-2.0。支持中文、指令控制等能力，有原生 FastAPI 服务，但需要适配现有请求和 WAV 返回。现有 voice 字符串配置不足以表达情绪指令、参考声音等扩展参数。
6. [FunASR](https://github.com/modelscope/FunASR)：MIT 工具箱，适合作为后续中文转写候选；当前提供兼容服务入口，但时间戳能力取决于具体模型与运行路径。可评估 Paraformer 的时间戳路线。毫秒时间戳需转换为秒，补齐分段结构；工具箱许可与具体权重许可分别核对。

这些是官方项目、源码或作者模型卡。未使用第三方排行榜推定本机效果，未把第三方免费演示站当作稳定接口。

## 当前项目的真实接口要求

相关文件：

- `apps/server/src/infrastructure/ai-providers/speech.ts`
- `apps/server/src/modules/fission-pipeline.ts`
- `apps/server/src/infrastructure/speech-media.ts`
- `apps/server/src/infrastructure/original-renderer.ts`
- `apps/server/src/workers/generation.ts`
- `apps/web/src/pages/content-fission/FissionPipelinePanel.tsx`

现有语音连接由 configId 选择 ai_model_configs，转写、配音共用一个 Base URL 和密钥。Base URL 无 /v1 时会补齐。请求必须有非空密钥，本地服务可使用自设 token，无须购买外部 API 密钥。

转写：POST /v1/audio/transcriptions，multipart 上传 source.mp3，model、response_format=verbose_json、timestamp_granularities[]=segment。平台要求返回 segments，每项包含以秒计的 start、end、text，最多 500 项，不能存在明显重叠或超出原片时长。当前输入是 FFmpeg 提取的 16kHz 单声道 MP3；网关应接受该格式，内部解码。

配音：POST /v1/audio/speech，JSON 包含 model、voice、input、response_format=wav。平台检查 RIFF/WAVE，随后 FFprobe 校验音轨、时长；不能把原始 PCM 或 MP3 冒充 WAV。当前单镜头口播最多 1200 字符，合成音频最多 16MiB。渲染器要求音频不少于 0.3 秒，且不超过规划镜头时长两倍。

当前语音 HTTP 超时为 120 秒；字幕属于 sentence-estimated，按句估时。模型配置页面目前只保存配置，没有实际转写/试听验证。

## 建议的最小部署结构

```text
平台 Node API / generation worker
    |
    +--> 本地语音网关（建议仅监听 127.0.0.1:8001）
           |
           +-- /v1/audio/transcriptions --> faster-whisper small/int8
           |
           +-- /v1/audio/speech ---------> sherpa-onnx + 中文 Kokoro
```

这里的 8001 是建议端口，不代表服务已经启动。平台后端与网关同机时才使用 127.0.0.1；若以后容器化或分机部署，需要改为后端能够访问的服务地址。

建议网关新增 /health、/ready、/v1/models 和音色列表接口。health 仅表示进程存活，ready 表示对应模型已可推理，不能混为一谈。

配置可使用自定义别名 faster-whisper-small、kokoro-zh，具体引擎、权重文件、模型版本和中文音色 ID 在网关内映射。它们是拟设计的网关别名，不是当前平台已可用的模型，也不是 Speaches 已注册的 ID。建议将音色映射固定到模型版本，升级模型时不静默更换声音。

若采用 Speaches：可使用官方模型 ID Systran/faster-whisper-small、speaches-ai/Kokoro-82M-v1.0-ONNX，以及 zf_xiaobei 或 zm_yunxi 等中文音色。仍需下载、注册、预热并实际测试，不能仅保存名称就宣称成功。现有 alloy 默认值不应直接沿用；源码可能把不支持的通用音色替换成默认声音。

## 集成工作范围

1. 独立服务与启动：放入隔离 Python 环境，不借用其他工具现有 venv。固定依赖与模型版本，提供 Windows 启动/停止脚本、模型目录和预热步骤。模型首次下载不放入用户正式生成请求。
2. 接口适配：沿用现有两个端点和返回约定；初期同一网关即可复用一个 configId。若后续独立选择 ASR 和 TTS 服务，再添加 transcriptionConfigId/speechConfigId，并兼容旧 configId。
3. 请求参数：转写增加可选中文语言与商品名提示；配音增加可选语速，先检查所选引擎实际支持。避免凭空把情绪描述传给不支持的轻量 TTS。
4. 任务控制：单并发起步；模型预热；语音超时独立可配，并与整任务 timeout_seconds 协调。长音频按需分块，必须恢复全局时间偏移，保留真实停顿，不能随意拼接时间戳。繁忙队列与连接故障分别显示，失败后不得伪造成功或静默跳过配音。
5. 配置界面：展示服务状态、模型与中文音色选择，增加短音频转写测试及短文本配音试听。分别记录转写可用、TTS 可用、首次加载耗时及推理耗时；不能用聊天接口通过代替语音验收。
6. 成片衔接：参考片转写用于拆解表达方法，新口播使用新脚本。沿用已有音频入库、商品关联、FFmpeg 合成和审核流程。后续可对新配音重新转写校时，或引入强制对齐，改善按句估时字幕；ASR 时间戳本身不等于字级强制对齐。

## 验收建议

先挑 3 条 30–60 秒真实带货视频，包含商品名、价格、单位、背景音乐，人工对照转写。记录本机耗时、内存/显存和失败情况，不套用项目在其他机器上的性能表。

配音使用 3 段真实改编脚本，检查商品名、多音字、金额、单位、中英混读和句间停顿；至少对比一男一女中文音色。使用 FFprobe 校验 WAV 音轨与时长，并通过现有平台校验。

最后跑一条真实原创链路：参考片 -> 带时间戳口播 -> 新脚本/分镜 -> 新配音 -> AI 新镜头 -> MP4 预览审核。断开语音服务和模拟排队超时，验证提示、重试及商品素材关联。涉及外部付费视频生成时，应单独安排真实验证；本次调研没有触发调用。

语音落地可以替换当前不提供 audio 路由的网关，但 AI 视频生成接口仍需独立可用。语音服务不会下载抖音网页里的原视频，也不会替代原视频文件入库。
