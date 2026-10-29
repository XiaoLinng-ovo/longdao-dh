"""页面元数据提取（技能 L0：标题 / 作者 / 发布时间 / 互动数据）。

抖音网页版是客户端渲染的 SPA，script 标签内没有结构化 JSON
（2026-10 实测 _ROUTER_DATA / RENDER_DATA 均不可用），但渲染后的
DOM 带有稳定的 data-e2e 标记，按标记提取即可（已实测验证）。
"""
from __future__ import annotations

from dataclasses import dataclass

from .browser import BrowserError, BrowserSession

METADATA_JS = r"""(() => {
  const q = (sel) => document.querySelector(sel);
  const text = (el) => (el && el.textContent ? el.textContent.replace(/\s+/g, " ").trim() : "");
  const num = (sel) => {
    const s = text(q(sel));
    const m = s.match(/([\d.]+)\s*(万|亿)?/);
    if (!m) return 0;
    let n = parseFloat(m[1]);
    if (m[2] === "\u4e07") n *= 1e4;
    if (m[2] === "\u4ebf") n *= 1e8;
    return Math.round(n);
  };
  const out = {};
  out.title = text(q("h1")) || (document.title || "").replace(/\s*-\s*\u6296\u97f3\s*$/, "");
  const t = text(q("[data-e2e=\"detail-video-publish-time\"]"));
  const tm = t.match(/\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2})?/);
  out.publishTime = tm ? tm[0] : "";
  const ui = text(q("[data-e2e=\"user-info\"]"));
  const am = ui.match(/^(.*?)\s*\u7c89\u4e1d/);
  out.author = am ? am[1].trim() : "";
  out.digg = num("[data-e2e=\"video-player-digg\"]");
  out.comment = num("[data-e2e=\"feed-comment-icon\"]");
  out.collect = num("[data-e2e=\"video-player-collect\"]");
  out.share = num("[data-e2e=\"video-player-share\"]");
  const v = q("video");
  out.videoSrc = v ? (v.currentSrc || v.src || "") : "";
  out.videoDuration = v && isFinite(v.duration) ? v.duration : null;
  return JSON.stringify(out);
})()"""


@dataclass
class VideoMetadata:
    aweme_id: str
    title: str
    author: str
    publish_time: str
    statistics: dict  # digg / comment / collect / share


def fetch_metadata(session: BrowserSession, video_id: str) -> VideoMetadata:
    raw = session.eval_js(METADATA_JS)
    if not isinstance(raw, dict):
        raise BrowserError(f"页面元数据提取失败（页面可能未加载完成）：{raw!r}")
    return VideoMetadata(
        aweme_id=video_id,
        title=(raw.get("title") or "").strip(),
        author=(raw.get("author") or "").strip() or "未知作者",
        publish_time=(raw.get("publishTime") or "").strip() or "未知",
        statistics={
            "digg": raw.get("digg") or 0,
            "comment": raw.get("comment") or 0,
            "collect": raw.get("collect") or 0,
            "share": raw.get("share") or 0,
        },
    )
