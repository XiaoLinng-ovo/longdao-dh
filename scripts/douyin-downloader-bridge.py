"""Download one Douyin source through the separately installed upstream project.

Keep target checks and safe diagnostics here so updating the upstream checkout
cannot silently remove the platform's safeguards. Never report cookies or
signed media URLs.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path
from urllib.parse import parse_qs, urlsplit


class DownloadGuardError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def _aweme_id_from_url(url: str) -> str:
    for pattern in (r"/video/(\d+)", r"/note/(\d+)", r"[?&]modal_id=(\d+)"):
        match = re.search(pattern, url)
        if match:
            return match.group(1)
    return ""


def _safe_page_url(url: str) -> str:
    parsed = urlsplit(url)
    modal = parse_qs(parsed.query).get("modal_id", [""])[0]
    suffix = "?modal_id=" + modal if modal.isdigit() else ""
    return f"{parsed.scheme}://{parsed.netloc}{parsed.path}{suffix}"


def _safe_filename(title: str) -> str:
    title = re.sub(r'[<>:"/\\|?*\x00-\x1f\x7f]', "", title).strip(" .")[:80].rstrip(" .")
    if re.fullmatch(r"(?i:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?", title):
        title = "_" + title
    return title or "douyin"


def _check_target(expected: str, current_url: str, observed: str = "") -> None:
    if not expected:
        raise DownloadGuardError("target_id_missing", "原链接缺少可校验的视频 ID")
    current = _aweme_id_from_url(current_url)
    if current and current != expected:
        raise DownloadGuardError("target_redirect", f"目标视频跳转到了其他视频：期望 {expected}，页面 {current}")
    if observed and observed != expected:
        raise DownloadGuardError("content_id_mismatch", f"页面内容与目标视频 ID 不一致：期望 {expected}，内容 {observed}")
    path = urlsplit(current_url).path
    if not current and not observed and not re.search(r"/(?:video|note)/\d+", path):
        raise DownloadGuardError("target_redirect", "目标视频跳转到了非作品详情页，停止下载推荐内容")


def _install_guards(downloader, expected: str, diagnostics: dict) -> None:
    original_stats = downloader._extract_stats
    original_info = downloader._extract_video_info
    original_api = downloader._extract_video_from_api
    original_download = downloader._download_file
    last_page = []

    def inspect_page(page):
        last_page[:] = [page]
        facts = page.evaluate("""() => {
            const text = document.body?.innerText || '';
            const video = document.querySelector('video');
            const src = video ? (video.currentSrc || video.src || '') : '';
            return {
                heading: (document.querySelector('h1')?.innerText || '').slice(0, 180),
                videoCount: document.querySelectorAll('video').length,
                videoSourceKind: !src ? 'empty' : src.startsWith('blob:') ? 'blob' : 'url',
                verificationRequired: /请完成.{0,8}验证|拖动滑块|验证后继续访问|访问过于频繁/.test(text),
                unavailable: /视频已删除|作品已删除|视频不存在|作品不存在|视频不见了|暂时无法观看/.test(text),
                loginPromptVisible: /登录后免费畅享|请先登录|扫码登录/.test(text)
            };
        }""")
        diagnostics.update(facts)
        diagnostics["finalUrl"] = _safe_page_url(page.url)
        if facts.get("verificationRequired"):
            raise DownloadGuardError("verification_required", "页面要求访问验证，已停止本条下载")
        if facts.get("unavailable"):
            raise DownloadGuardError("source_unavailable", "页面提示作品不存在或暂时无法观看")

    def stats(page):
        inspect_page(page)
        result = original_stats(page)
        observed = str(result.get("aweme_id") or "")
        diagnostics["observedVideoId"] = observed
        _check_target(expected, page.url, observed)
        return result

    def info(page):
        inspect_page(page)
        _check_target(expected, page.url, diagnostics.get("observedVideoId", ""))
        result = original_info(page)
        diagnostics["videoAddressFound"] = bool(result.get("video_url"))
        return result

    def api(page, aweme_id):
        _check_target(expected, page.url, str(aweme_id))
        diagnostics["detailApiAttempted"] = True
        result = original_api(page, aweme_id)
        diagnostics["detailApiReturnedVideo"] = bool(result and result.get("video_url"))
        if result:
            _check_target(expected, page.url, str(result.get("aweme_id") or ""))
        return result

    def download(url, output_path, *args, **kwargs):
        if last_page:
            _check_target(expected, last_page[0].url, diagnostics.get("observedVideoId", ""))
        return original_download(url, output_path, *args, **kwargs)

    downloader._extract_stats = stats
    downloader._extract_video_info = info
    downloader._extract_video_from_api = api
    downloader._download_file = download
    downloader._sanitize_filename = lambda title: expected or _safe_filename(title)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--downloader-root", required=True)
    parser.add_argument("--url", required=True)
    parser.add_argument("--output-dir", required=True)
    args = parser.parse_args()
    root = Path(args.downloader_root).resolve()
    if not (root / "src" / "downloader.py").is_file():
        raise SystemExit(f"找不到上游下载器: {root}")
    sys.path.insert(0, str(root))
    expected = _aweme_id_from_url(args.url)
    diagnostics = {"requestedVideoId": expected}
    try:
        # Upstream only reuses a profile if the directory already exists.
        # Creating it preserves the dedicated worker session; it does not log in.
        profile = os.environ.get("DOUYIN_PROFILE", "").strip()
        if profile:
            Path(profile).mkdir(parents=True, exist_ok=True)
        # Upstream can still fall back to a fresh context if Chromium fails to
        # open the profile. Requested persistence is not proof of login.
        diagnostics["sessionMode"] = "persistent_requested" if profile else "upstream_default"
        from src import downloader
        _install_guards(downloader, expected, diagnostics)
        result = downloader.download_douyin(args.url, output_dir=args.output_dir, mode=1)
        observed = str(result.get("aweme_id") or "")
        if observed and expected and observed != expected:
            raise DownloadGuardError("content_id_mismatch", f"下载内容与视频 ID 不一致：期望 {expected}，结果 {observed}")
        aweme_id = observed or expected
        payload = {
            "ok": result.get("type") == "video" and bool(result.get("file_path")),
            "type": result.get("type"), "aweme_id": aweme_id,
            "title": result.get("title", ""), "file_path": result.get("file_path", ""),
            "file_size": result.get("file_size", 0), "error": result.get("error", ""),
            "diagnostics": diagnostics,
        }
        if not payload["ok"]:
            payload["error_code"] = "unsupported_content"
            payload["error"] = payload["error"] or "目标作品不是可导入的单视频"
    except Exception as error:
        code = getattr(error, "code", "")
        if not code:
            text = str(error)
            if "未能提取到有效的视频地址" in text:
                code = "video_address_missing"
            elif "ERR_PROXY_CONNECTION_FAILED" in text:
                code = "proxy_connection_failed"
            elif "Timeout" in text or "timed out" in text:
                code = "page_timeout"
            else:
                code = "download_failed"
        payload = {"ok": False, "error": str(error), "error_code": code, "diagnostics": diagnostics}
    print("__DOUYIN_RESULT__" + json.dumps(payload, ensure_ascii=False), flush=True)
    return 0 if payload["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
