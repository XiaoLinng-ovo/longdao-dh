"""音轨提取与本地 ASR 转写（技能 L3 保底层：音轨物理可达）。

核心认知：视频只要能播放，音轨就一定存在，不需要平台提供任何文本
接口。流程：ffmpeg 提取 16kHz 单声道 PCM → faster-whisper
（CTranslate2 int8 量化，CPU 可跑，medium 模型是中文质量与速度平衡点）。
"""
from __future__ import annotations

import os
import shutil
import subprocess
from dataclasses import dataclass, field
from pathlib import Path


class ASRError(Exception):
    """音频提取或转写失败。"""


# 本机 medium 模型默认不输出中文标点（2026-10 实测，开/关 VAD 均不输出），
# 用 initial_prompt 引导恢复标点并保持阿拉伯数字风格，实测有效。
INITIAL_PROMPT = (
    "以下是简体中文口语转写：它内置4枚摄像头，续航20公里，价格2899元。"
    "句号断句，逗号停顿，数字用阿拉伯数字。"
)

# 竖排变体标点归一化：initial_prompt 引导后模型偶尔仍输出竖排形式标点
# （实测出现过 ﹑ 而非 、），统一映射回标准中文标点。
_PUNCT_NORMALIZE = {
    "﹑": "、", "﹐": "，", "﹔": "；", "﹕": "：", "﹖": "？",
    "﹗": "！", "﹘": "·", "﹙": "（", "﹚": "）", "﹛": "{",
    "﹜": "}", "﹝": "[", "﹞": "]",
}


def _normalize_text(text: str) -> str:
    for src, dst in _PUNCT_NORMALIZE.items():
        text = text.replace(src, dst)
    return text


@dataclass
class Transcript:
    text: str  # 合并后的完整口播文本
    segments: list = field(default_factory=list)  # [(start, end, text)]


def ffprobe_duration(video_path: Path) -> float:
    proc = subprocess.run(
        [
            "ffprobe", "-v", "error", "-show_entries", "format=duration",
            "-of", "default=noprint_wrappers=1", str(video_path),
        ],
        capture_output=True, text=True,
    )
    try:
        return float(proc.stdout.strip().split("=")[1])
    except (IndexError, ValueError) as e:
        raise ASRError("无法读取视频时长（ffprobe 执行失败）") from e


def extract_audio(video_path: Path, wav_path: Path) -> Path:
    if not shutil.which("ffmpeg"):
        raise ASRError("未找到 ffmpeg，请先安装（macOS：brew install ffmpeg）")
    proc = subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error", "-i", str(video_path),
            "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(wav_path),
        ],
        capture_output=True, text=True,
    )
    if proc.returncode != 0 or not wav_path.exists():
        raise ASRError(f"音轨提取失败：{(proc.stderr or '').strip()[:200]}")
    return wav_path


def transcribe(
    wav_path: Path,
    model_size: str = "medium",
    compute_type: str = "int8",
    device: str = "cpu",
) -> Transcript:
    os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")  # 国内镜像下载模型更快
    try:
        from faster_whisper import WhisperModel
    except ImportError as e:
        raise ASRError(
            "未安装 faster-whisper，请先执行：pip install faster-whisper\n"
            "（本机已验证环境：/Users/mac/.workbuddy/binaries/python/envs/default/bin/python3）"
        ) from e
    try:
        model = WhisperModel(model_size, device=device, compute_type=compute_type)
    except Exception as e:
        raise ASRError(f"模型加载失败（{model_size}）：{e}") from e
    segments, _info = model.transcribe(
        str(wav_path),
        language="zh",
        beam_size=5,
        vad_filter=True,
        initial_prompt=INITIAL_PROMPT,
    )
    seg_list, texts = [], []
    for seg in segments:
        seg_text = _normalize_text(seg.text.strip())
        seg_list.append((seg.start, seg.end, seg_text))
        texts.append(seg_text)
    return Transcript(text=_normalize_text("".join(texts)), segments=seg_list)
