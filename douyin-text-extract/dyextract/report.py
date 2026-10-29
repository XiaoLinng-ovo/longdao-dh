"""六区块成品报告生成（技能固定输出格式）。"""
from __future__ import annotations

import re
from datetime import datetime
from pathlib import Path

from .asr import Transcript
from .compliance import Finding
from .metadata import VideoMetadata

PLACEHOLDER = (
    "（需 LLM 生成：脚本默认全程本地处理，不调用在线服务。可将上方「原版提取」原文"
    "交给任意大模型，按「只改断句和气口、不新增事实」生成；或运行时加 --polish "
    "接入自有 OpenAI 兼容端点自动生成。）"
)


def _fmt_duration(seconds: float) -> str:
    total = int(round(seconds))
    return f"{total // 60:02d}:{total % 60:02d}"


def _safe_name(text: str, limit: int = 24) -> str:
    return re.sub(r"[\\/:*?\"<>|#\s]+", "", text or "")[:limit] or "未命名"


def build_report(
    meta: VideoMetadata,
    transcript: Transcript,
    findings: list[Finding],
    duration_sec: float,
    model_size: str,
    polished: tuple[str, str] | None = None,
) -> str:
    char_count = len(re.sub(r"\s", "", transcript.text))
    st = meta.statistics
    lines = [
        f"# 抖音口播文案提取：{meta.title or _safe_name(meta.aweme_id)}",
        "",
        f"> 视频 ID：{meta.aweme_id} ｜ 提取时间：{datetime.now():%Y-%m-%d %H:%M}",
        "",
        "【标题】",
        meta.title or "（未获取到标题）",
        "",
        "【简介】",
        "未检测到独立简介（标题即文案主体）",
        f"作者：{meta.author} ｜ 发布时间：{meta.publish_time} ｜ 视频时长：{_fmt_duration(duration_sec)}",
        f"互动数据：{st.get('digg', 0)} 赞 ｜ {st.get('comment', 0)} 评论"
        f" ｜ {st.get('collect', 0)} 收藏 ｜ {st.get('share', 0)} 分享",
        "",
        "【口播文案 · 原版提取】",
        f"（本地 ASR 转写稿，faster-whisper {model_size} 模型；按语义合并转写分段，未做任何润色）",
        "",
        transcript.text or "（转写结果为空）",
        "",
        "【违禁 / 敏感词提醒】",
    ]
    if findings:
        lines.append(f"检测到 {len(findings)} 处需要注意的表述：")
        lines.extend(f"- [{f.category}]「{f.phrase}」：…{f.context}…" for f in findings)
    else:
        lines.append("未检测到明显违禁 / 敏感词汇。")
    lines += [
        "备注：本提醒为通用合规参考，不代表任何平台官方审核意见。",
        "",
        "【口播文案 · 优化朗读版】",
        (polished[0] if polished and polished[0] else PLACEHOLDER),
        "",
        "【口播文案 · 精简浓缩版】",
        (polished[1] if polished and polished[1] else PLACEHOLDER),
        "",
        "【文案时长参考】",
        f"口播原文总字数：{char_count} 字（含标点）",
        f"建议口播时长：约 {round(char_count / 4)} 秒",
        f"参考：视频实际时长 {_fmt_duration(duration_sec)}（{duration_sec:.1f} 秒）",
        "",
    ]
    return "\n".join(lines)


def save_report(content: str, out_dir: Path, meta: VideoMetadata) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    path = out_dir / f"抖音文案_{_safe_name(meta.author)}_{_safe_name(meta.title)}.md"
    path.write_text(content, encoding="utf-8")
    return path
