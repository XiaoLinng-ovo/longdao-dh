"""Private stdio bridge for a short-lived, isolated Buyin login browser."""
import argparse
import asyncio
import base64
import json
import sys
from pathlib import Path
from urllib.parse import urlparse

from playwright.async_api import async_playwright

LOGIN_URL = "https://buyin.jinritemai.com/mpa/account/login?type=24"
VERIFY_URL = "https://buyin.jinritemai.com/dashboard/inspiration-center/hot-video?category_id=4&level=3&time_range_id=3&sort_options=2"
WIDTH, HEIGHT = 1440, 900
LOGIN_HOSTS = {"buyin.jinritemai.com", "sso.douyin.com", "passport.douyin.com", "sso.jinritemai.com", "www.douyin.com", "open.douyin.com", "verify.snssdk.com"}


def emit(value):
    print(json.dumps(value, ensure_ascii=True), flush=True)


def authenticated_url(url):
    parsed = urlparse(url)
    return parsed.scheme == "https" and parsed.hostname == "buyin.jinritemai.com" and not any(
        marker in parsed.path.lower() for marker in ("/mpa/", "login", "passport", "sso", "verify", "captcha")
    )


async def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--profile", required=True)
    parser.add_argument("--site", choices=("buyin", "douyin"), default="buyin")
    args = parser.parse_args()
    login_url = LOGIN_URL if args.site == "buyin" else "https://www.douyin.com/"
    queue = asyncio.Queue()
    loop = asyncio.get_running_loop()

    def read_commands():
        for line in sys.stdin:
            try:
                command = json.loads(line)
            except (ValueError, TypeError):
                continue
            loop.call_soon_threadsafe(queue.put_nowait, command)
        loop.call_soon_threadsafe(queue.put_nowait, {"type": "close"})

    import threading
    threading.Thread(target=read_commands, daemon=True).start()
    async with async_playwright() as pw:
        context = await pw.chromium.launch_persistent_context(
            args.profile, channel="chrome", headless=True,
            viewport={"width": WIDTH, "height": HEIGHT},
            args=["--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0", "--disable-popup-blocking"],
        )
        try:
            port_file = Path(args.profile) / "DevToolsActivePort"
            port = int(port_file.read_text().splitlines()[0])
            emit({"type": "endpoint", "endpoint": f"http://127.0.0.1:{port}"})
            page = context.pages[0] if context.pages else await context.new_page()
            page.on("dialog", lambda dialog: dialog.dismiss())
            try:
                await page.goto(login_url, wait_until="domcontentloaded", timeout=60000)
            except Exception:
                emit({"type": "error", "code": "BUYIN_LOGIN_PAGE_UNAVAILABLE"})
                return
            authenticated = False
            verifying = False
            challenge = False
            while True:
                if page.is_closed():
                    emit({"type": "error", "code": "BUYIN_LOGIN_BROWSER_CLOSED"})
                    return
                if not authenticated:
                    # Do not infer login from a dashboard-shaped URL alone: require
                    # the protected page to survive navigation and render content.
                    if args.site == "douyin":
                        body = await page.locator("body").inner_text(timeout=3000)
                        # Cookies stay in the private browser. Their presence alone
                        # does not attest media access; the downloader validates it.
                        cookies = await context.cookies("https://www.douyin.com/")
                        logged_in = any(c["name"] in ("sessionid", "sessionid_ss") and c["value"] for c in cookies)
                        blocked = any(text in body for text in ("请完成验证", "拖动滑块", "验证后继续访问", "访问过于频繁", "安全验证"))
                        playable = await page.locator("video").evaluate_all("videos => videos.some(v => v.readyState > 0 && v.currentSrc)")
                        authenticated = urlparse(page.url).hostname == "www.douyin.com" and logged_in and not blocked and (not challenge or playable)
                    elif authenticated_url(page.url):
                        try:
                            if not verifying:
                                await page.goto(VERIFY_URL, wait_until="domcontentloaded", timeout=20000)
                                verifying = True
                                await page.wait_for_timeout(1500)
                            body = await page.locator("body").inner_text(timeout=3000)
                            authenticated = authenticated_url(page.url) and len(body) > 200 and not any(
                                text in body for text in ("扫码登录", "请先登录", "登录已失效", "安全验证")
                            )
                        except Exception:
                            authenticated = False
                    else:
                        verifying = False
                    if authenticated:
                        emit({"type": "state", "status": "ready"})
                    else:
                        host = urlparse(page.url).hostname
                        if host not in LOGIN_HOSTS:
                            emit({"type": "error", "code": "BUYIN_LOGIN_HOST_UNSUPPORTED"})
                            return
                        image = await page.screenshot(type="jpeg", quality=75, timeout=10000)
                        emit({"type": "state", "status": "waiting", "image": base64.b64encode(image).decode(),
                              "width": WIDTH, "height": HEIGHT})
                try:
                    command = await asyncio.wait_for(queue.get(), timeout=3)
                except asyncio.TimeoutError:
                    continue
                if command.get("type") == "close":
                    return
                if command.get("type") == "challenge" and args.site == "douyin":
                    video_id = command.get("videoId", "")
                    if isinstance(video_id, str) and video_id.isdigit() and len(video_id) <= 25:
                        authenticated = False
                        challenge = True
                        login_url = "https://www.douyin.com/video/" + video_id
                        await page.goto(login_url, wait_until="domcontentloaded", timeout=30000)
                    continue
                if authenticated:
                    continue
                if urlparse(page.url).hostname not in LOGIN_HOSTS:
                    continue
                try:
                    if command.get("type") == "refresh":
                        await page.goto(login_url, wait_until="domcontentloaded", timeout=30000)
                    elif command.get("type") == "click":
                        x, y = command.get("x"), command.get("y")
                        if isinstance(x, (int, float)) and isinstance(y, (int, float)) and 0 <= x < WIDTH and 0 <= y < HEIGHT:
                            await page.mouse.click(x, y)
                    elif command.get("type") == "text":
                        text = command.get("text", "")
                        if isinstance(text, str) and 0 < len(text) <= 128:
                            await page.keyboard.insert_text(text)
                    elif command.get("type") == "drag":
                        coords = [command.get(key) for key in ("x", "y", "endX", "endY")]
                        if all(isinstance(value, (int, float)) for value in coords):
                            x, y, end_x, end_y = coords
                            if 0 <= x < WIDTH and 0 <= end_x < WIDTH and 0 <= y < HEIGHT and 0 <= end_y < HEIGHT:
                                await page.mouse.move(x, y)
                                await page.mouse.down()
                                try:
                                    await page.mouse.move(end_x, end_y, steps=24)
                                finally:
                                    await page.mouse.up()
                except Exception:
                    emit({"type": "interaction_error"})
        finally:
            await context.close()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception:
        # Browser errors can contain URLs and login secrets. Never echo them.
        emit({"type": "error", "code": "BUYIN_LOGIN_BROWSER_UNAVAILABLE"})
        sys.exit(2)
