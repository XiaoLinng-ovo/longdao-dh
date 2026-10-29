"""agent-browser 真浏览器封装（技能降级阶梯第 3 级：过 JS 风控）。

curl / WebFetch 没有 JS 引擎，永远停在 byted_acrawler 签名挑战页；
真浏览器天然能执行签名、写 Cookie 并 reload，是拿到页面渲染数据的
唯一手段。退出时必须 close，避免僵尸 daemon。
"""
from __future__ import annotations

import json
import subprocess
import time
from typing import Any


class BrowserError(Exception):
    """浏览器阶段失败（未安装 / 超时 / 页面未出视频等）。"""


def _run(args: list[str], timeout: int = 60) -> subprocess.CompletedProcess:
    try:
        return subprocess.run(
            ["agent-browser", *args], capture_output=True, text=True, timeout=timeout
        )
    except FileNotFoundError as e:
        raise BrowserError(
            "未找到 agent-browser 命令，请先安装该 CLI（技能依赖它执行 JS 风控验证）"
        ) from e
    except subprocess.TimeoutExpired as e:
        raise BrowserError(f"agent-browser 命令超时（{timeout}s）：{' '.join(args)}") from e


def _parse_eval_output(stdout: str) -> Any:
    """eval 的返回值是 JSON 文本（可能被二次编码为 JSON 字符串），逐行从后向前解析。"""
    lines = [ln.strip() for ln in (stdout or "").splitlines() if ln.strip()]
    for ln in reversed(lines):
        try:
            val = json.loads(ln)
        except json.JSONDecodeError:
            continue
        if isinstance(val, str) and val.strip()[:1] in "{[":
            try:
                return json.loads(val)
            except json.JSONDecodeError:
                return val
        return val
    return lines[-1] if lines else ""


class BrowserSession:
    """打开抖音视频页 → 等待加载 → 提供 eval；退出时自动 close。"""

    def __init__(self, url: str, settle_seconds: float = 1.5):
        self.url = url
        self.settle_seconds = settle_seconds

    def __enter__(self) -> "BrowserSession":
        proc = _run(["open", self.url], timeout=90)
        if proc.returncode != 0:
            raise BrowserError(f"打开页面失败：{(proc.stderr or proc.stdout).strip()[:200]}")
        _run(["wait", "--load", "load"], timeout=60)
        self._wait_rendered()
        if self.settle_seconds > 0:
            time.sleep(self.settle_seconds)  # 渲染完成后再等一下，让点赞等互动数据也填充完
        return self

    def _wait_rendered(self, timeout: float = 30.0, interval: float = 1.0) -> None:
        """轮询等待 SPA 数据渲染完成。

        抖音详情页的视频数据是客户端异步拉的（页面会显示"视频数据加载中"），
        固定 sleep 3s 不可靠——实测慢时要 10s+ 才出 h1 和 video 元素。
        改为轮询：h1 有文本且存在 video 元素才算就绪。
        """
        js = (
            'JSON.stringify({h1: (document.querySelector("h1")||{}).textContent||"",'
            ' video: !!document.querySelector("video")})'
        )
        deadline = time.monotonic() + timeout
        while True:
            state = self.eval_js(js)
            h1 = (state.get("h1") or "").strip() if isinstance(state, dict) else ""
            has_video = bool(state.get("video")) if isinstance(state, dict) else False
            if h1 and has_video:
                return
            if time.monotonic() >= deadline:
                raise BrowserError(
                    "页面数据渲染超时（30s 仍停留在「视频数据加载中」，可能是风控或网络抖动，请重试）"
                )
            time.sleep(interval)

    def __exit__(self, *exc) -> None:
        try:
            _run(["close"], timeout=30)
        except BrowserError:
            pass  # 关闭失败不影响已拿到的结果

    def eval_js(self, js: str, timeout: int = 30) -> Any:
        proc = _run(["eval", js], timeout=timeout)
        if proc.returncode != 0:
            raise BrowserError(f"页面脚本执行失败：{(proc.stderr or proc.stdout).strip()[:200]}")
        return _parse_eval_output(proc.stdout)

    def get_video_url(self, retries: int = 2) -> str:
        """从播放器元素取签名流地址；取不到时尝试静音播放一次再取。"""
        for _ in range(max(1, retries)):
            src = self.eval_js(
                'document.querySelector("video") '
                '? (document.querySelector("video").currentSrc '
                '|| document.querySelector("video").src || "") : ""'
            )
            if src:
                return src
            self.eval_js(
                '(() => { const v = document.querySelector("video"); '
                'if (v) { try { v.muted = true; v.play(); } catch (e) {} } return "ok"; })()'
            )
            time.sleep(2)
        raise BrowserError(
            "未能从播放器获取视频流地址（视频可能需要登录，或页面尚未加载完成）"
        )
