"""命令行入口：串起技能的完整流程。

用法：
    python3 main.py "<抖音分享链接或整段分享文本>" [-o 输出目录]
                    [--model medium] [--compute-type int8]
                    [--polish] [--keep-temp]
"""
from __future__ import annotations

import argparse
import sys
import tempfile
import time
from pathlib import Path

from . import __version__
from .asr import ASRError, extract_audio, ffprobe_duration, transcribe
from .browser import BrowserError, BrowserSession
from .compliance import scan
from .downloader import DownloadError, download_video
from .llm import PolishError, polish
from .metadata import fetch_metadata
from .report import build_report, save_report
from .resolver import ResolverError, extract_url, is_douyin_url, resolve


def log(msg: str) -> None:
    print(f"[dyextract] {msg}", flush=True)


class _KeepTemp:
    """--keep-temp：保留中间文件而非自动清理。"""

    def __enter__(self) -> str:
        self.path = tempfile.mkdtemp(prefix="dyextract_keep_")
        return self.path

    def __exit__(self, *exc) -> None:
        log(f"中间文件已保留：{self.path}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="dyextract",
        description="抖音视频口播文案提取——「智能文案提取」技能的代码实现（默认全程本地处理）",
    )
    parser.add_argument("input", help="抖音分享链接或整段分享文本（自动提取其中的链接）")
    parser.add_argument("-o", "--output", default=".", help="成品文件输出目录（默认当前目录）")
    parser.add_argument(
        "--model", default="medium",
        choices=["tiny", "base", "small", "medium", "large-v3"],
        help="Whisper 模型大小（默认 medium，中文质量与速度的平衡点）",
    )
    parser.add_argument("--compute-type", default="int8", help="CTranslate2 计算精度（默认 int8，CPU 可跑）")
    parser.add_argument(
        "--polish", action="store_true",
        help="调用自有 OpenAI 兼容端点生成优化朗读版/精简版（需 OPENAI_API_KEY；默认关闭）",
    )
    parser.add_argument("--keep-temp", action="store_true", help="保留中间文件（视频与音轨）")
    parser.add_argument("--version", action="version", version=f"dyextract {__version__}")
    args = parser.parse_args(argv)

    t0 = time.time()
    try:
        return _run(args, t0)
    except (ResolverError, BrowserError, DownloadError, ASRError, PolishError) as e:
        print(f"\n错误：{e}", file=sys.stderr)
        return 1


def _run(args, t0: float) -> int:
    # 1. 链接校验与短链解析
    url = extract_url(args.input)
    if not url:
        raise ResolverError("输入中未找到抖音链接（支持 v.douyin.com 短链与 douyin.com/video 长链）")
    if not is_douyin_url(url):
        raise ResolverError(f"不是受支持的抖音链接：{url}")
    link = resolve(url)
    log(f"视频 ID：{link.video_id}")

    # 2. 真浏览器过风控，提取元数据与视频流地址
    with BrowserSession(url) as session:
        meta = fetch_metadata(session, link.video_id)
        log(f"标题：{meta.title} ｜ 作者：{meta.author} ｜ 发布：{meta.publish_time}")
        video_url = session.get_video_url()

    tmp_ctx = tempfile.TemporaryDirectory(prefix="dyextract_") if not args.keep_temp else _KeepTemp()
    with tmp_ctx as tmp_name:
        tmp = Path(tmp_name)

        # 3. 下载视频（签名 URL 有时效，立即下载）
        video_path = download_video(video_url, tmp / "video.mp4")
        duration = ffprobe_duration(video_path)
        log(f"视频下载完成：{video_path.stat().st_size / 1048576:.1f} MB，时长 {duration:.1f}s")

        # 4. 提取音轨（16kHz 单声道，ASR 标准输入）
        wav_path = extract_audio(video_path, tmp / "audio_16k.wav")

        # 5. 本地 ASR 转写
        t_asr = time.time()
        transcript = transcribe(wav_path, model_size=args.model, compute_type=args.compute_type)
        log(f"ASR 转写完成（耗时 {time.time() - t_asr:.0f}s，{len(transcript.text)} 字）")

    # 6. 合规扫描 + 成品生成
    findings = scan(transcript.text)
    if findings:
        log(f"违禁扫描发现 {len(findings)} 处待注意表述")
    polished = None
    if args.polish:
        log("调用 LLM 生成优化朗读版 / 精简浓缩版…")
        polished = polish(transcript.text)
    report = build_report(meta, transcript, findings, duration, args.model, polished)
    out_path = save_report(report, Path(args.output), meta)
    log(f"成品已生成：{out_path}（总耗时 {time.time() - t0:.0f}s）")
    return 0
