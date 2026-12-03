"""Account-free deployment checks; run with the API service's user and Python."""
import argparse
import ast
import asyncio
import importlib.metadata
import json
import sys
import tempfile
from pathlib import Path


async def check_browser():
    from playwright.async_api import async_playwright

    with tempfile.TemporaryDirectory(prefix="longdao-buyin-probe-") as profile:
        async with async_playwright() as pw:
            context = await pw.chromium.launch_persistent_context(
                profile, channel="chrome", headless=True,
                args=["--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0"],
                timeout=20000,
            )
            try:
                port = int((Path(profile) / "DevToolsActivePort").read_text().splitlines()[0])
                browser = await pw.chromium.connect_over_cdp(f"http://127.0.0.1:{port}", timeout=10000)
                page = await browser.contexts[0].new_page()
                await page.goto("data:text/html,<title>Buyin runtime probe</title><main>runtime-ready</main>")
                if await page.locator("main").inner_text() != "runtime-ready":
                    raise RuntimeError("BROWSER_PROBE_FAILED")
                await page.close()
            finally:
                await context.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--collector-root", required=True)
    parser.add_argument("--runs-dir", required=True)
    parser.add_argument("--scripts-root", default=str(Path(__file__).resolve().parent))
    parser.add_argument("--skip-browser", action="store_true")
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

    check("python-runtime", python_runtime)
    check("collector-and-bridge-scripts", scripts)
    dependencies = check("python-playwright", lambda: importlib.metadata.version("playwright"))
    check("python-httpx", lambda: importlib.metadata.version("httpx"))
    check("output-write-and-rename", writable_output)
    if args.skip_browser:
        checks.append({"name": "headless-chrome-and-cdp", "status": "skipped"})
    elif dependencies:
        check("headless-chrome-and-cdp", lambda: asyncio.run(asyncio.wait_for(check_browser(), timeout=45)))
    else:
        checks.append({"name": "headless-chrome-and-cdp", "status": "blocked"})
    passed = all(item["status"] == "passed" for item in checks)
    print(json.dumps({"status": "passed" if passed else "not-ready", "checks": checks,
                      "accountCollectionVerified": False}, ensure_ascii=True))
    return 0 if passed else 1


if __name__ == "__main__":
    sys.exit(main())
