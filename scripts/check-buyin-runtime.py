"""Account-free deployment checks; run with the API service's user and Python."""
import argparse
import ast
import asyncio
import importlib.metadata
import json
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from buyin_memory import require_collector_memory


async def check_browser(cdp_url=None, channel="chrome"):
    from playwright.async_api import async_playwright

    async with async_playwright() as pw:
        if cdp_url:
            # Match server mode: attach to its already running, persistent Chromium.
            browser = await pw.chromium.connect_over_cdp(cdp_url, timeout=10000)
            if not browser.contexts:
                raise RuntimeError("CDP_BROWSER_HAS_NO_CONTEXT")
            context = browser.contexts[0]
            owns_context = False
        else:
            profile_context = tempfile.TemporaryDirectory(prefix="longdao-buyin-probe-")
            try:
                context = await pw.chromium.launch_persistent_context(
                    profile_context.name, channel=channel, headless=True,
                    args=["--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0"],
                    timeout=20000,
                )
            except Exception:
                profile_context.cleanup()
                raise
            owns_context = True

        page = await context.new_page()
        try:
            await page.goto("data:text/html,<title>Buyin runtime probe</title><main>runtime-ready</main>")
            if await page.locator("main").inner_text() != "runtime-ready":
                raise RuntimeError("BROWSER_PROBE_FAILED")
        finally:
            await page.close()
            if owns_context:
                await context.close()
                profile_context.cleanup()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--collector-root", required=True)
    parser.add_argument("--runs-dir", required=True)
    parser.add_argument("--scripts-root", default=str(Path(__file__).resolve().parent))
    parser.add_argument("--skip-browser", action="store_true")
    parser.add_argument("--cdp-url", default=os.environ.get("BUYIN_COLLECTOR_CDP_URL"))
    parser.add_argument("--chrome-channel", default=os.environ.get("BUYIN_CHROME_CHANNEL", "chrome"))
    args = parser.parse_args()
    checks = []

    def check(name, action):
        try:
            action()
            checks.append({"name": name, "status": "passed"})
            return True
        except Exception as error:
            # Browser exception messages may contain local paths or connection details.
            checks.append({"name": name, "status": "failed", "error": type(error).__name__})
            return False

    def scripts():
        paths = [Path(args.collector_root) / "buyin_hot_video.py"]
        paths += [Path(args.scripts_root) / name for name in (
            "buyin-single-product-collector.py", "buyin-browser-login.py", "buyin-video-download.py")]
        for path in paths:
            ast.parse(path.read_text(encoding="utf8"), filename=path.name)

    def writable_output():
        root = Path(args.runs_dir)
        root.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix=".runtime-check-", dir=root) as directory:
            path = Path(directory) / "probe.json"
            path.write_text('{}', encoding="utf8")
            path.replace(path.with_suffix('.done'))

    def python_runtime():
        if sys.version_info < (3, 10):
            raise RuntimeError("PYTHON_310_REQUIRED")

    check("available-memory", require_collector_memory)
    check("python-runtime", python_runtime)
    check("collector-and-bridge-scripts", scripts)
    dependencies = check("python-playwright", lambda: importlib.metadata.version("playwright"))
    check("python-httpx", lambda: importlib.metadata.version("httpx"))
    check("output-write-and-rename", writable_output)
    if args.skip_browser:
        checks.append({"name": "headless-chrome-and-cdp", "status": "skipped"})
    elif dependencies:
        check("configured-chromium-cdp" if args.cdp_url else "headless-chrome-and-cdp",
              lambda: asyncio.run(asyncio.wait_for(check_browser(args.cdp_url, args.chrome_channel), timeout=45)))
    else:
        checks.append({"name": "headless-chrome-and-cdp", "status": "blocked"})
    passed = all(item["status"] == "passed" for item in checks)
    print(json.dumps({"status": "passed" if passed else "not-ready", "checks": checks,
                      "accountCollectionVerified": False}, ensure_ascii=True))
    return 0 if passed else 1


if __name__ == "__main__":
    sys.exit(main())
