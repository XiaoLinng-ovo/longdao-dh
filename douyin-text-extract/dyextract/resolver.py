"""链接校验与短链解析（技能流程第 1 步：链接校验 → 平台识别）。

用户粘贴的通常是整段分享文本，先从中提取链接；再用 curl 跟随 302
跳转拿到真实视频 ID。注意：抖音对匿名请求会返回 byted_acrawler JS
挑战页（无正文），但短链跳转本身仍能拿到视频 ID——这正是降级设计
的关键判据：解析失败才说明链接真的失效。
"""
from __future__ import annotations

import re
import subprocess
import tempfile
from dataclasses import dataclass
from urllib.parse import urlparse

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)
DOUYIN_DOMAINS = ("douyin.com", "v.douyin.com", "www.douyin.com", "m.douyin.com")

# 从整段分享文本中提取链接（兼容 "xxx https://v.douyin.com/abc/ 08/13 ..." 形态）
_LINK_RE = re.compile(
    r"https?://[A-Za-z0-9.-]*douyin\.com/[^\s，。；、！？\"'）)》]+", re.IGNORECASE
)


class ResolverError(Exception):
    """链接校验或解析失败。"""


@dataclass
class ResolvedLink:
    video_id: str
    final_url: str


def extract_url(text: str) -> str | None:
    """从任意分享文本中提取抖音链接。"""
    m = _LINK_RE.search(text or "")
    return m.group(0) if m else None


def is_douyin_url(url: str) -> bool:
    host = urlparse(url).netloc.lower()
    return any(host == d or host.endswith("." + d) for d in DOUYIN_DOMAINS)


def resolve(url: str, timeout: int = 30) -> ResolvedLink:
    """跟随 302 跳转，从最终 URL / 页面内容中解析视频 ID。"""
    if not is_douyin_url(url):
        raise ResolverError(f"不是受支持的抖音链接：{url}")
    with tempfile.NamedTemporaryFile(suffix=".html") as tf:
        proc = subprocess.run(
            [
                "curl", "-sSL", "--max-time", str(timeout), "-A", USER_AGENT,
                "-H", "Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                "-H", "Accept-Language: zh-CN,zh;q=0.9",
                "-o", tf.name, "-w", "%{http_code} %{url_effective}", url,
            ],
            capture_output=True, text=True,
        )
        page_text = ""
        try:
            with open(tf.name, encoding="utf-8", errors="ignore") as f:
                page_text = f.read(200_000)
        except OSError:
            pass
    parts = (proc.stdout or "").strip().split()
    http_code = parts[0] if parts else "000"
    final_url = parts[1] if len(parts) > 1 else url
    video_id = _find_video_id(final_url) or _find_video_id(page_text)
    if not video_id:
        raise ResolverError(
            f"未能解析出视频 ID（HTTP {http_code}，链接可能失效或需要登录）：{url}"
        )
    return ResolvedLink(video_id=video_id, final_url=final_url)


def _find_video_id(text: str) -> str | None:
    for pattern in (r"/video/(\d{15,})", r"modal_id=(\d{15,})", r"aweme_id[\"']?\s*[:=]\s*[\"'](\d{15,})"):
        m = re.search(pattern, text)
        if m:
            return m.group(1)
    return None
