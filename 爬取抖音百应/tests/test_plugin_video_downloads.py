import base64
import json
import os
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import buyin_hot_video as app


FIRST, SECOND, THIRD = (f"760000000000000000{i}" for i in (1, 2, 3))
PRODUCT = {"product_id": "3800000000000000001", "promotion_id": "3800000000000000002"}


def item(video_id, title=None):
    return {"content_id": video_id, "content_title": title or f"Video {video_id}"}


def payload(items):
    return {"data": {"model": {"sale_content_data": {"content_list": items}}}}


class PluginSelectionTests(unittest.TestCase):
    def test_select_before_paging_and_respect_the_existing_limit(self):
        first, second = payload([item(FIRST)]), payload([item(SECOND), item(THIRD)])
        payloads, pages = [first], {1: {"total": 3, "payload": first}}
        page = MagicMock()
        downloads, button = MagicMock(), MagicMock()
        button.get_attribute.return_value = ""
        button.locator.return_value.count.return_value = 0
        order = []
        downloads.download_page.side_effect = lambda _, entries, ids, product: order.append(
            ([entry["content_id"] for entry in entries], ids, product))

        def flip(**_):
            order.append("next")
            payloads.append(second)
            pages[2] = {"total": 3, "payload": second}

        button.click.side_effect = flip
        args = SimpleNamespace(videos=2, plugin_downloads=downloads, video_scroll=0,
                               video_page_timeout=1, level="3", time_range="3", sort="2", page_id="fixture")
        with patch.object(app, "human_delay"), patch.object(app, "video_next_button", return_value=button):
            result = app.collect_video_pages(page, payloads, pages, args, PRODUCT)
        self.assertEqual(order, [([FIRST], {FIRST}, PRODUCT), "next", ([SECOND, THIRD], {FIRST, SECOND}, PRODUCT)])
        self.assertEqual([event[0] for event in downloads.mock_calls],
                         ["download_page", "download_page", "check_product_downloads"])
        downloads.check_product_downloads.assert_called_once_with(
            page, PRODUCT, [item(FIRST), item(SECOND)], completed=True)
        self.assertEqual(result["pages"], [1, 2])

    def test_confirmed_downloads_are_spaced_and_existing_files_are_not_clicked_again(self):
        with tempfile.TemporaryDirectory() as tmp:
            downloads = app.PluginVideoDownloads(MagicMock(), Path(tmp))
            self.assertEqual(downloads.timeout, 40)
            (downloads.verified / f"{THIRD}.mp4").write_bytes(b"verified on previous page")
            page = MagicMock(url=app.DETAIL_URL.format(pid=PRODUCT["promotion_id"]))
            order = []
            with patch.object(app, "check_risk"), patch.object(downloads, "download",
                    side_effect=lambda _, video_id, title, target: order.append(video_id)), patch.object(
                    downloads, "wait_with_risk_checks", side_effect=lambda _, seconds: order.append(seconds)):
                downloads.download_page(page, [item(vid) for vid in (FIRST, THIRD, SECOND)],
                                        {FIRST, SECOND, THIRD}, PRODUCT)
            self.assertEqual(order, [FIRST, 10, SECOND, 10])

    def test_final_check_waits_then_counts_only_verified_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            downloads = app.PluginVideoDownloads(MagicMock(), Path(tmp))
            ids = [f"76000000000000000{i:02d}" for i in range(20)]
            for video_id in ids[:-2]:
                (downloads.verified / f"{video_id}.mp4").write_bytes(b"verified")
            (downloads.inbox / f"{ids[-1]}.mp4").write_bytes(b"unconfirmed")
            page = MagicMock()

            def complete_verified_file(_):
                if page.wait_for_timeout.call_count == 30:
                    (downloads.verified / f"{ids[-2]}.mp4").write_bytes(b"verified")

            page.wait_for_timeout.side_effect = complete_verified_file
            with patch.object(app, "check_risk") as risk, patch.object(app, "log") as log:
                downloads.check_product_downloads(page, PRODUCT, [item(vid) for vid in ids], completed=True)
            self.assertEqual(page.wait_for_timeout.call_count, 30)
            self.assertTrue(all(call.args == (1000,) for call in page.wait_for_timeout.call_args_list))
            self.assertEqual(risk.call_count, 31)
            self.assertIn(f"19/20，缺失视频 ID：{ids[-1]}", log.call_args.args[0])

    def test_risk_signal_interrupts_wait(self):
        page = MagicMock()
        with patch.object(app, "check_risk", side_effect=[None, app.RiskControl("安全验证")]):
            with self.assertRaises(app.RiskControl):
                app.PluginVideoDownloads.wait_with_risk_checks(page, 10)
        page.wait_for_timeout.assert_called_once_with(1000)


@unittest.skipUnless(os.environ.get("BUYIN_PLUGIN_TEST_CHROME"), "Set BUYIN_PLUGIN_TEST_CHROME to test with local Chrome")
class PluginBrowserTests(unittest.TestCase):
    def test_visible_buttons_after_reordering_wrong_id_stale_file_and_risk(self):
        with tempfile.TemporaryDirectory() as tmp, app.sync_playwright() as pw:
            root = Path(tmp)
            profile = root / "chrome-profile"
            context = pw.chromium.launch_persistent_context(str(profile), headless=True,
                executable_path=os.environ["BUYIN_PLUGIN_TEST_CHROME"], args=["--remote-debugging-port=0"])
            try:
                port_file = profile / "DevToolsActivePort"
                deadline = time.monotonic() + 12
                while not port_file.exists() and time.monotonic() < deadline:
                    time.sleep(0.1)
                port = int(port_file.read_text(encoding="ascii").splitlines()[0])
                browser = pw.chromium.connect_over_cdp(f"http://127.0.0.1:{port}")
                self.check_downloads(browser, root)
                self.check_background_downloads(browser, root)
            finally:
                context.close()

    def check_downloads(self, browser, root):
        page = browser.contexts[0].pages[0]
        downloads = app.PluginVideoDownloads(browser, root, timeout=1.5)
        downloads.download_interval_seconds = 0  # Timing is covered separately with a fake clock.
        try:
            product_url = app.DETAIL_URL.format(pid=PRODUCT["promotion_id"])
            page.route(product_url, lambda route: route.fulfill(content_type="text/html", body="<body></body>"))
            page.goto(product_url)
            # The second video is first on-screen, and its label is on the icon.
            page.set_content(f"""
              <style>
                .card {{ position: relative; height: 100px }}
                .card button {{ position: absolute; top: 4px; left: 8px; display: none }}
                .card:hover button {{ display: inline-block }}
                .card.delayed:hover button {{ display: none }}
                .card.delayed.arrow-ready:hover button {{ display: inline-block }}
                .player-overlay {{ position: absolute; top: 0; left: 0; width: 100px; height: 36px; z-index: 1 }}
                .fixed-bar {{ position: fixed; inset: 0 0 auto; height: 42px; z-index: 5 }}
              </style>
              <div class="fixed-bar"></div><div style="height: 740px"></div>
              <section id="rc-tabs-7-panel-content"><div class="aurora-spin-nested-loading"><div><div><div>
                <div class="card delayed" data-video-id="{SECOND}"
                  onmouseenter="setTimeout(() => this.classList.add('arrow-ready'), 1800)"><p>Second title</p>
                  <button onclick="save('{SECOND}')"><i title="下载视频">↓</i></button></div>
                <div class="card"><p title="Full first title">Full fir…</p>
                  <button aria-label="下载视频" onclick="save('{FIRST}', 'download.mp4')">↓</button><div class="player-overlay"></div></div>
                <div class="card" data-content-id="{THIRD}"><p>Third title</p>
                  <button aria-label="下载视频" onclick="save('7600000000000000004')">↓</button></div>
              </div></div></div></div></section><div style="height: 740px"></div>
              <script>
                window.clicks = [];
                function save(id, name = id + '_Fixture.mp4') {{
                  window.clicks.push(id);
                  const blob = new Blob([id], {{ type: 'video/mp4' }});
                  const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
                  a.download = name; a.click();
                }}
              </script>""")
            items = [item(FIRST, "Full first title"), item(SECOND, "Second title"), item(THIRD, "Third title")]
            # The first target's arrow is initially under the fixed page bar.
            page.locator(".card").nth(1).evaluate("el => window.scrollTo(0, el.getBoundingClientRect().top)")
            (downloads.inbox / "download.mp4").write_bytes(b"stale")
            downloads.download_page(page, items, {FIRST, SECOND, THIRD}, {**PRODUCT, "promotion_id": "99"})
            self.assertEqual(page.evaluate("window.clicks.length"), 0)
            downloads.download_page(page, items, {FIRST, SECOND, THIRD}, PRODUCT)
            self.assertEqual((downloads.verified / f"{FIRST}.mp4").read_text(), FIRST)
            self.assertEqual((downloads.verified / f"{SECOND}.mp4").read_text(), SECOND)
            self.assertFalse((downloads.verified / f"{THIRD}.mp4").exists())
            self.assertEqual((downloads.inbox / "download.mp4").read_bytes(), b"stale")
            self.assertEqual(page.evaluate("JSON.stringify(window.clicks)"), json.dumps(
                [FIRST, SECOND, "7600000000000000004"], separators=(",", ":")))

            # A second period reuses verified files instead of clicking again.
            downloads.download_page(page, items, {FIRST, SECOND}, PRODUCT)
            self.assertEqual(page.evaluate("window.clicks.length"), 3)
            page.locator("body").evaluate("body => body.append('安全验证')")
            with self.assertRaises(app.RiskControl):
                downloads.download_page(page, items, {THIRD}, PRODUCT)
            self.assertEqual(page.evaluate("window.clicks.length"), 3)
            self.check_unrelated_downloads(browser, downloads)
        finally:
            downloads.close()

    def check_unrelated_downloads(self, browser, downloads):
        context = browser.contexts[0]
        target_page, unrelated_page = context.new_page(), context.new_page()
        target = downloads.verified / f"{THIRD}.mp4"
        try:
            save = """name => {
                const a = document.createElement('a');
                a.href = URL.createObjectURL(new Blob([name], {type: 'video/mp4'}));
                a.download = name; a.click();
            }"""
            unrelated_page.set_content("<body></body>")
            with self.assertRaisesRegex(ValueError, "完整 Chrome 下载事件"):
                downloads.capture_download(target_page, THIRD, target,
                                           lambda: unrelated_page.evaluate(save, "download.mp4"))
            self.assertFalse(target.exists())

            def multiple_downloads():
                target_page.evaluate(save, "download.mp4")
                target_page.evaluate(save, f"{THIRD}.mp4")

            with self.assertRaisesRegex(ValueError, "多个下载"):
                downloads.capture_download(target_page, THIRD, target, multiple_downloads)
            self.assertFalse(target.exists())
        finally:
            target_page.close()
            unrelated_page.close()

    def check_background_downloads(self, browser, root):
        # The download inbox is simulated; Chromium plays and seeks real MP4 frames.
        right, wrong = root / "right.mp4", root / "wrong.mp4"
        for path, source in ((right, "testsrc2"), (wrong, "smptebars")):
            app.PluginVideoDownloads.media_command("ffmpeg", ["-v", "error", "-f", "lavfi", "-i",
                f"{source}=size=180x320:rate=30", "-t", "5", "-vf", "hue=H=2*PI*t/5",
                "-c:v", "libx264", "-threads", "1",
                "-movflags", "+faststart", str(path)])
        context = browser.contexts[0]
        downloads = app.PluginVideoDownloads(browser, root, timeout=3)
        first = downloads.inbox / "11111111-0000-0000-0000-000000000001"
        second = downloads.inbox / "11111111-0000-0000-0000-000000000002"
        stale = downloads.inbox / "11111111-0000-0000-0000-000000000003"
        stale.write_bytes(right.read_bytes())
        target = downloads.verified / f"{THIRD}.mp4"
        try:
            for label, candidates, expected in (
                ("same-duration wrong video", [(first, wrong)], "归属证据不足"),
                ("ambiguous candidates", [(first, right), (second, right)], "多个下载"),
                ("matching preview", [(first, right)], None),
            ):
                with self.subTest(label=label):
                    page = context.new_page()
                    try:
                        video_data = base64.b64encode(right.read_bytes()).decode("ascii")
                        page.set_content(f'<div id="card"><video src="data:video/mp4;base64,{video_data}" '
                                         'preload="auto" muted></video></div>')
                        card = page.locator("#card")
                        page.wait_for_function("document.querySelector('video').readyState >= 2", timeout=4000)

                        def activate():
                            for path, sample in candidates:
                                path.write_bytes(sample.read_bytes())

                        def verify(path):
                            return downloads.match_card_preview(page, card, path)

                        if expected:
                            with self.assertRaisesRegex(ValueError, expected):
                                downloads.capture_download(page, THIRD, target, activate, verify)
                            self.assertFalse(target.exists())
                            self.assertTrue(all(path.exists() for path, _ in candidates))
                        else:
                            downloads.capture_download(page, THIRD, target, activate, verify)
                            self.assertEqual(target.read_bytes(), right.read_bytes())
                            self.assertFalse(first.exists())
                        self.assertEqual(stale.read_bytes(), right.read_bytes())
                    finally:
                        page.close()
                        for path, _ in candidates:
                            path.unlink(missing_ok=True)
        finally:
            downloads.close()
