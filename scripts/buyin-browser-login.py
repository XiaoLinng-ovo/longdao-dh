"""Private login bridge; plugin mode attaches to the collector's persistent Chrome."""
import argparse
import asyncio
import base64
import json
import os
import re
import sys
import time
from pathlib import Path
from urllib.parse import urlparse

from playwright.async_api import Error as PlaywrightError, async_playwright

LOGIN_URL = "https://buyin.jinritemai.com/mpa/account/login?type=24"
VERIFY_URL = "https://buyin.jinritemai.com/dashboard/inspiration-center/hot-video?category_id=4&level=3&time_range_id=3&sort_options=2"
DOUYIN_LOGIN_URL = "https://www.douyin.com/"
WIDTH, HEIGHT = 1440, 900
LOGIN_HOSTS = {"buyin.jinritemai.com", "sso.douyin.com", "passport.douyin.com", "sso.jinritemai.com", "www.douyin.com", "open.douyin.com", "verify.snssdk.com"}
VERIFICATION_TEXT = ('请完成验证', '请完成下列验证', '拖动滑块', '验证后继续访问', '访问过于频繁', '安全验证')


def emit(value):
    print(json.dumps(value, ensure_ascii=True), flush=True)


def authenticated_url(url):
    parsed = urlparse(url)
    return parsed.scheme == "https" and parsed.hostname == "buyin.jinritemai.com" and not any(
        marker in parsed.path.lower() for marker in ("/mpa/", "login", "passport", "sso", "verify", "captcha")
    )


async def douyin_authenticated(page, context, challenge=False):
    try:
        body = await page.locator('body').inner_text(timeout=3000)
        # Cookies remain private. A transient navigation is not a login failure.
        cookies = await context.cookies(DOUYIN_LOGIN_URL)
        logged_in = any(c['name'] in ('sessionid', 'sessionid_ss') and c['value'] for c in cookies)
        blocked = any(text in body for text in VERIFICATION_TEXT)
        # An expired challenge video must not hold an authenticated account hostage.
        missing = any(re.fullmatch(
            r'(?:你(?:要找|想找|要|想|找)的|该|此|当前)?(?:视频|作品)(?:已被(?:作者)?删除|已删除|不存在|不存在了|不见了|已下架|已失效)[！!。\s]*', line.strip())
            for line in body.splitlines())
        if not challenge or missing:
            playable = True
        elif not re.match(r'^/video/\d+/?$', urlparse(page.url).path):
            # Douyin may return to its home page after a successful official
            # verification. Do not require the challenged video to remain
            # playable after that redirect.
            playable = True
        else:
            playable = await page.locator('video').evaluate_all(
                'videos => videos.some(v => v.readyState > 0 && v.currentSrc)')
        return urlparse(page.url).hostname == urlparse(DOUYIN_LOGIN_URL).hostname and logged_in and not blocked and playable
    except PlaywrightError:
        if page.is_closed():
            raise
        # Navigation can destroy the execution context between the above awaits.
        # Keep the browser and its verification progress; retry the next probe.
        return False


async def open_douyin_login(page):
    """Open the site's visible login entry, never interact with verification."""
    if urlparse(page.url).hostname != urlparse(DOUYIN_LOGIN_URL).hostname:
        return False
    try:
        body = await page.locator('body').inner_text(timeout=800)
        if any(text in body for text in VERIFICATION_TEXT):
            return False
        for marker in ('扫码登录', '验证码登录', '密码登录'):
            if await page.get_by_text(marker, exact=True).first.is_visible():
                return False
        name = re.compile(r'^\s*登录\s*$')
        for locator in (page.get_by_role('button', name=name), page.get_by_role('link', name=name),
                        page.get_by_text(name, exact=True)):
            for index in range(min(await locator.count(), 5)):
                entry = locator.nth(index)
                if await entry.is_visible():
                    await entry.click(timeout=800, no_wait_after=True)
                    return True
    except PlaywrightError:
        if page.is_closed():
            raise
    return False


class RemotePointer:
    def __init__(self, page):
        self.page = page
        self.pressed = False
        self.updated = 0

    async def release(self):
        if self.pressed:
            try:
                await self.page.mouse.up()
            finally:
                self.pressed = False

    async def handle(self, command):
        phase = command.get('phase')
        if phase == 'cancel':
            await self.release()
            return
        x, y = command.get('x'), command.get('y')
        if not all(isinstance(v, (int, float)) for v in (x, y)) or not (0 <= x < WIDTH and 0 <= y < HEIGHT):
            raise ValueError('Invalid pointer coordinates')
        if phase == 'down':
            await self.release()
            await self.page.mouse.move(x, y)
            self.pressed = True
            await self.page.mouse.down()
        elif phase == 'move' and self.pressed:
            await self.page.mouse.move(x, y)
        elif phase == 'up':
            try:
                if self.pressed:
                    await self.page.mouse.move(x, y)
            finally:
                await self.release()
        self.updated = time.monotonic()


async def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--profile", required=True)
    parser.add_argument("--site", choices=("buyin", "douyin"), default="buyin")
    parser.add_argument("--cdp-url")
    parser.add_argument("--visible", action="store_true")
    args = parser.parse_args()
    if args.cdp_url:
        endpoint = urlparse(args.cdp_url)
        if (args.site != "buyin" or endpoint.scheme != "http" or
                endpoint.hostname not in ("localhost", "127.0.0.1", "::1") or
                endpoint.username or endpoint.password or endpoint.path not in ("", "/") or
                endpoint.query or endpoint.fragment):
            raise ValueError("Invalid local plugin browser endpoint")
    login_url = LOGIN_URL if args.site == "buyin" else DOUYIN_LOGIN_URL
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
        if args.cdp_url:
            try:
                browser = await pw.chromium.connect_over_cdp(args.cdp_url, timeout=10000)
            except PlaywrightError:
                emit({"type": "error", "code": "BUYIN_LOGIN_CHROME_DISCONNECTED"})
                return
            context = browser.contexts[0]
        else:
            context = await pw.chromium.launch_persistent_context(
                args.profile, channel=os.environ.get("BUYIN_CHROME_CHANNEL", "chrome"), headless=not args.visible,
                viewport={"width": WIDTH, "height": HEIGHT},
                args=["--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0", "--disable-popup-blocking"],
            )
        try:
            if args.cdp_url:
                endpoint = args.cdp_url
                page = await context.new_page()
                await page.set_viewport_size({"width": WIDTH, "height": HEIGHT})
            else:
                port_file = Path(args.profile) / "DevToolsActivePort"
                port = int(port_file.read_text().splitlines()[0])
                endpoint = f"http://127.0.0.1:{port}"
                page = context.pages[0] if context.pages else await context.new_page()
            emit({"type": "endpoint", "endpoint": endpoint})
            pointer = RemotePointer(page)
            page.on("dialog", lambda dialog: dialog.dismiss())
            try:
                await page.goto(VERIFY_URL if args.cdp_url else login_url, wait_until="domcontentloaded", timeout=60000)
            except Exception:
                emit({"type": "error", "code": "BUYIN_LOGIN_PAGE_UNAVAILABLE"})
                return
            authenticated = False
            verifying = False
            challenge = False
            next_check = 0
            next_login_entry = 0
            unsupported_since = None
            login_prompt_url = None
            tried_buyin_login_entry = False
            async def stream_frames():
                while True:
                    frame_url = page.url
                    if not authenticated and (not args.cdp_url or login_prompt_url == frame_url) and urlparse(frame_url).hostname in LOGIN_HOSTS:
                        try:
                            image = await page.screenshot(type='jpeg', quality=65, timeout=1500)
                            if not authenticated and (not args.cdp_url or frame_url == page.url == login_prompt_url):
                                emit({'type': 'state', 'status': 'waiting', 'image': base64.b64encode(image).decode(),
                                      'width': WIDTH, 'height': HEIGHT})
                        except Exception:
                            # Slow rendering must not block input or terminate a gesture.
                            pass
                    await asyncio.sleep(0.3)

            frame_task = asyncio.create_task(stream_frames())

            def acknowledge(command, success):
                emit({'type': 'interaction_ok' if success else 'interaction_error',
                      'requestId': command.get('requestId')})

            while True:
                if page.is_closed():
                    emit({"type": "error", "code": "BUYIN_LOGIN_BROWSER_CLOSED"})
                    return
                now = time.monotonic()
                if pointer.pressed and now - pointer.updated > 5:
                    await pointer.release()
                    emit({'type': 'interaction_error'})
                # Pending input takes priority over screenshots and login probes.
                if not authenticated and not pointer.pressed and queue.empty() and now >= next_check:
                    next_check = now + 1
                    # Do not infer login from a dashboard-shaped URL alone: require
                    # the protected page to survive navigation and render content.
                    if args.site == "douyin":
                        authenticated = await douyin_authenticated(page, context, challenge)
                        # Once a collection request has opened an official
                        # verification page, that page owns the browser until
                        # the user finishes it (or explicitly refreshes it).
                        # Re-opening the site's generic login entry here can
                        # navigate away immediately after a CAPTCHA click.
                        if (not authenticated and not challenge and queue.empty()
                                and time.monotonic() >= next_login_entry):
                            next_login_entry = time.monotonic() + 5
                            await open_douyin_login(page)
                    elif authenticated_url(page.url):
                        try:
                            if not verifying:
                                await page.goto(VERIFY_URL, wait_until="domcontentloaded", timeout=20000)
                                verifying = True
                                await page.wait_for_timeout(1500)
                            body_url = page.url
                            body = await page.locator("body").inner_text(timeout=3000)
                            blocked = any(text in body for text in ("扫码登录", "请先登录", "登录已失效", "安全验证"))
                            if args.cdp_url:
                                blocked = blocked or any(text in body for text in VERIFICATION_TEXT)
                                login_prompt_url = body_url if blocked else None
                            authenticated = authenticated_url(page.url) and len(body) > 200 and not blocked and (
                                not args.cdp_url or body_url == page.url
                            )
                        except Exception:
                            authenticated = False
                    else:
                        verifying = False
                        login_prompt_url = page.url
                    if authenticated:
                        emit({"type": "state", "status": "ready"})
                    else:
                        host = urlparse(page.url).hostname
                        if args.cdp_url and host == "www.douyinec.com" and not tried_buyin_login_entry:
                            # An unauthenticated dashboard visit can land on the commerce homepage.
                            tried_buyin_login_entry = True
                            login_prompt_url = None
                            unsupported_since = None
                            try:
                                await page.goto(login_url, wait_until="domcontentloaded", timeout=30000)
                            except PlaywrightError:
                                # The login page can initiate a redirect before navigation finishes.
                                pass
                            continue
                        if host not in LOGIN_HOSTS:
                            # Redirects may briefly expose a blank/intermediate URL.
                            # Never send input there, but allow navigation to settle.
                            if unsupported_since is None:
                                unsupported_since = time.monotonic()
                            elif time.monotonic() - unsupported_since > 10:
                                emit({"type": "error", "code": "BUYIN_LOGIN_HOST_UNSUPPORTED"})
                                return
                        else:
                            unsupported_since = None
                try:
                    command = await asyncio.wait_for(queue.get(), timeout=0.05)
                except asyncio.TimeoutError:
                    continue
                if command.get("type") == "close":
                    await pointer.release()
                    return
                if command.get('type') == 'pointer' and command.get('expiresAt', float('inf')) < time.time() * 1000:
                    await pointer.release()
                    acknowledge(command, False)
                    continue
                if command.get('type') == 'pointer' and command.get('phase') in ('up', 'cancel'):
                    try:
                        await pointer.handle(command)
                        acknowledge(command, True)
                    except Exception:
                        await pointer.release()
                        acknowledge(command, False)
                    next_check = 0
                    continue
                if command.get("type") == "challenge" and args.site == "douyin":
                    video_id = command.get("videoId", "")
                    if isinstance(video_id, str) and video_id.isdigit() and len(video_id) <= 25:
                        authenticated = False
                        challenge = True
                        login_url = "https://www.douyin.com/video/" + video_id
                        await page.goto(login_url, wait_until="domcontentloaded", timeout=30000)
                    continue
                if authenticated:
                    acknowledge(command, False)
                    continue
                if urlparse(page.url).hostname not in LOGIN_HOSTS:
                    acknowledge(command, False)
                    continue
                try:
                    if command.get('type') == 'pointer':
                        await pointer.handle(command)
                    elif command.get("type") == "refresh":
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
                    acknowledge(command, True)
                    next_check = 0
                except Exception:
                    await pointer.release()
                    acknowledge(command, False)
        finally:
            if 'frame_task' in locals():
                frame_task.cancel()
                try:
                    await frame_task
                except asyncio.CancelledError:
                    pass
            if 'pointer' in locals():
                try:
                    await pointer.release()
                except Exception:
                    pass
            if args.cdp_url:
                if 'page' in locals() and not page.is_closed():
                    await page.close()
            else:
                await context.close()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception:
        # Browser errors can contain URLs and login secrets. Never echo them.
        emit({"type": "error", "code": "BUYIN_LOGIN_BROWSER_UNAVAILABLE"})
        sys.exit(2)
