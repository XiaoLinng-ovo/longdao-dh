"""视频下载（技能阶梯第 3 级的后半段：签名流地址 → 本地文件）。

签名 URL 有时效性（约数分钟），取到后立即下载；请求必须带浏览器
UA + Referer，否则 CDN 拒绝。下载后校验 MP4 魔数，防止拿到错误页。
"""
from __future__ import annotations

import subprocess
from pathlib import Path

from .resolver import USER_AGENT


class DownloadError(Exception):
    """下载失败。"""


def download_video(video_url: str, dest: Path, timeout: int = 180) -> Path:
    dest.parent.mkdir(parents=True, exist_ok=True)
    proc = subprocess.run(
        [
            "curl", "-sS", "--max-time", str(timeout), "-A", USER_AGENT,
            "-H", "Referer: https://www.douyin.com/",
            "-o", str(dest), "-w", "%{http_code} %{size_download}", video_url,
        ],
        capture_output=True, text=True,
    )
    parts = (proc.stdout or "").strip().split()
    code = parts[0] if parts else "000"
    size = int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else 0
    if code != "200" or not dest.exists() or dest.stat().st_size < 1024:
        raise DownloadError(f"视频下载失败（HTTP {code}，{size} 字节）：{video_url[:80]}")
    with open(dest, "rb") as f:
        head = f.read(32)
    if b"ftyp" not in head:
        raise DownloadError("下载内容不是有效 MP4（签名 URL 可能已过期，请重跑一次）")
    return dest
