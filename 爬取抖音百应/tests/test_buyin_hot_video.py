import contextlib
import csv
import io
import json
import os
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, call, patch
from urllib.parse import parse_qs, urlparse

import httpx

import buyin_hot_video as app


def payload(ids, total):
    return {"data": {"model": {"sale_content_data": {
        "content_list": [{"content_id": str(i)} for i in ids], "count": total}}}}


def detail(count, total=None, exhausted=False):
    return {"info": {"price": 10},
            "videos": [{"content_id": str(i)} for i in range(count)],
            "collection": {"total_videos": total, "source_exhausted": exhausted,
                           "collected_videos": count}}


class NativeDownloadTests(unittest.TestCase):
    source = "https://video.zjcdn.com/fixture.mp4?signature=private"
    video = "1234567890123456789"

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.target = self.root / f"{self.video}.mp4"
        self.downloader = object.__new__(app.PluginVideoDownloads)
        self.page = SimpleNamespace(evaluate=lambda _: "test-browser")

    def download(self, handler, *, card=False, fmt="mov,mp4"):
        media = app.media_downloader()
        real_client = httpx.Client
        resolve = media.target

        def dns(*args, **kwargs):
            return [(2, 1, 6, '', ('8.8.8.8', 443))]

        def handle(request):
            self.assertEqual(request.url.host, "8.8.8.8")
            self.assertEqual(request.headers["host"], "video.zjcdn.com")
            self.assertEqual(request.headers["referer"], "https://buyin.jinritemai.com/")
            self.assertEqual(request.headers["user-agent"], "test-browser")
            self.assertNotIn("cookie", request.headers)
            return handler(request)

        def probe(tool, args):
            self.assertEqual(tool, "ffprobe")
            self.assertFalse(self.target.exists())
            self.assertTrue(Path(args[-1]).is_file())
            return json.dumps({"format": {"format_name": fmt}}).encode()

        with patch.object(httpx, "Client", side_effect=lambda **kw: real_client(
                transport=httpx.MockTransport(handle), **kw)), patch.object(
                media, "target", side_effect=lambda value, **kw: resolve(value, dns, **kw)), patch.object(
                self.downloader, "media_command", side_effect=probe):
            if card:
                entry = SimpleNamespace(evaluate=lambda *_, **kw: self.source)
                self.downloader.native_download(self.page, entry, self.video, self.target)
            else:
                self.downloader.native_download_url(self.page, self.source, self.video, self.target)

        self.assertEqual(list(self.root.iterdir()), [self.target])

    def test_full_size_response_streams_without_playwright_request(self):
        chunk = b"x" * (1024 * 1024)

        class LargeStream(httpx.SyncByteStream):
            def __iter__(self):
                for _ in range(250):
                    yield chunk

        self.download(lambda _: httpx.Response(200, headers={"content-length": str(250 * len(chunk))},
                                               stream=LargeStream()))
        self.assertEqual(self.target.stat().st_size, 250 * len(chunk))

    def test_card_uses_the_same_streaming_path(self):
        self.download(lambda _: httpx.Response(200, stream=httpx.ByteStream(b"fixture")), card=True)
        self.assertEqual(self.target.read_bytes(), b"fixture")

    def test_rejections_leave_no_partial_or_final_file(self):
        class InterruptedStream(httpx.SyncByteStream):
            def __iter__(self):
                yield b"first"
                raise httpx.ReadError("fixture address must not be logged")

        self.downloader.maximum_bytes = 8
        fixtures = [
            (lambda: httpx.Response(200, headers={"content-length": "9"}, stream=httpx.ByteStream(b"")),
             "MEDIA_SIZE_LIMIT", "mp4"),
            (lambda: httpx.Response(200, stream=httpx.ByteStream(b"too large")), "MEDIA_SIZE_LIMIT", "mp4"),
            (lambda: httpx.Response(200, stream=InterruptedStream()), "MEDIA_READERROR", "mp4"),
            (lambda: httpx.Response(200, stream=httpx.ByteStream(b"fixture")), "MEDIA_INVALID_MP4", "webm"),
        ]
        for response, code, fmt in fixtures:
            with self.subTest(code=code), self.assertRaisesRegex(ValueError, f"^{code}$"):
                try:
                    self.download(lambda _: response(), fmt=fmt)
                finally:
                    self.assertEqual(list(self.root.iterdir()), [])

    def test_failed_direct_download_preserves_plugin_fallback(self):
        product_id = "2345678901234567890"
        page = SimpleNamespace(url=app.DETAIL_URL.format(pid=product_id))
        product = {"product_id": product_id, "promotion_id": product_id}
        item = {"content_id": self.video, "media_info": {"video_url": self.source}}
        card = MagicMock()
        card.count.return_value = 1
        card.bounding_box.return_value = {"x": 0, "y": 0, "width": 10, "height": 10}
        self.downloader.verified = self.root
        self.downloader.on_verified = MagicMock()
        with patch.object(app, "check_risk"), patch.object(app, "log"), patch.object(
                self.downloader, "native_download_url", side_effect=ValueError("MEDIA_HTTP_403")), patch.object(
                self.downloader, "card_for_video", return_value=card), patch.object(
                self.downloader, "wait_with_risk_checks"), patch.object(self.downloader, "download") as download:
            self.downloader.download_page(page, [item], {self.video}, product)
        download.assert_called_once_with(page, self.video, "", self.target)
        self.downloader.on_verified.assert_called_once_with(product_id, self.video)


class DetailVideoQueryTests(unittest.TestCase):
    def test_maps_ranking_window_and_sort_to_detail_query(self):
        self.assertEqual(app.detail_video_query(SimpleNamespace(time_range="3", sort="2")),
                         {"time_range": "7", "sort_field": "sales_amount"})
        self.assertEqual(app.detail_video_query(SimpleNamespace(time_range="4", sort="1")),
                         {"time_range": "30", "sort_field": "play_count"})

    def test_matches_video_query_requires_every_field(self):
        wanted = {"time_range": "7", "sort_field": "sales_amount"}
        self.assertTrue(app.matches_video_query(
            {"time_range": "7", "sort_field": "sales_amount", "page_no": 1}, wanted))
        self.assertFalse(app.matches_video_query(
            {"time_range": "30", "sort_field": "sales_amount"}, wanted))
        self.assertFalse(app.matches_video_query({}, wanted))


class FakeNext:
    def __init__(self, page):
        self.page = page

    def get_attribute(self, name):
        if name == "aria-disabled":
            return "true" if self.page.current == len(self.page.batches) else "false"
        return "aurora-pagination-next"

    def locator(self, selector):
        return self

    def count(self):
        return 0

    def scroll_into_view_if_needed(self, **kwargs):
        pass

    def click(self, **kwargs):
        self.page.current += 1
        if self.page.deliver:
            index = self.page.current - 1
            self.page.payloads.append(payload(self.page.batches[index], self.page.total))
            self.page.pages[self.page.current] = self.page.entry(index)


class FakePage:
    def __init__(self, batches, total, deliver=True, page_size=None):
        self.current = 1
        self.batches, self.total, self.deliver = batches, total, deliver
        self.page_size = page_size
        self.payloads = [payload(batches[0], total)]
        self.pages = {1: self.entry(0)}

    def entry(self, index):
        data = {"total": self.total}
        if self.page_size:
            data.update(size=len(self.batches[index]), page_size=self.page_size)
        return data

    def wait_for_timeout(self, ms):
        pass

    def evaluate(self, script):
        return None


class ChromeEndpointTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.profile = Path(self.tmp.name) / "profile"
        self.profile.mkdir()

    @staticmethod
    def response():
        response = MagicMock()
        response.__enter__.return_value = response
        return response

    def test_uses_live_port_recorded_by_chrome(self):
        (self.profile / "DevToolsActivePort").write_text("59255\n/devtools/browser/test\n")
        with patch.object(app, "PROFILE_DIR", self.profile), \
             patch.object(app, "urlopen", return_value=self.response()) as urlopen, \
             patch.object(app.json, "load", return_value={"webSocketDebuggerUrl": "ws://127.0.0.1:59255/devtools/browser/test"}):
            self.assertEqual(app.existing_chrome_endpoint(), "http://127.0.0.1:59255")
        urlopen.assert_called_once_with("http://127.0.0.1:59255/json/version", timeout=1)

    def test_falls_back_to_fixed_port_after_stale_record(self):
        (self.profile / "DevToolsActivePort").write_text("59255\n/devtools/browser/old\n")
        with patch.object(app, "PROFILE_DIR", self.profile), \
             patch.object(app, "urlopen", side_effect=[OSError("closed"), self.response()]) as urlopen, \
             patch.object(app.json, "load", return_value={"webSocketDebuggerUrl": "ws://127.0.0.1:9222/devtools/browser/live"}):
            self.assertEqual(app.existing_chrome_endpoint(), "http://127.0.0.1:9222")
        self.assertEqual([call.args[0] for call in urlopen.call_args_list], [
            "http://127.0.0.1:59255/json/version", "http://127.0.0.1:9222/json/version"])

    def test_uses_fixed_port_when_record_is_missing(self):
        with patch.object(app, "PROFILE_DIR", self.profile), \
             patch.object(app, "urlopen", return_value=self.response()) as urlopen, \
             patch.object(app.json, "load", return_value={"webSocketDebuggerUrl": "ws://127.0.0.1:9222/devtools/browser/live"}):
            self.assertEqual(app.existing_chrome_endpoint(), "http://127.0.0.1:9222")
        urlopen.assert_called_once_with("http://127.0.0.1:9222/json/version", timeout=1)

    def test_rejects_non_chrome_response(self):
        with patch.object(app, "urlopen", return_value=self.response()), \
             patch.object(app.json, "load", return_value={"Browser": "Chrome"}):
            self.assertIsNone(app.chrome_debugging_endpoint(9222))

    def test_main_only_creates_profile_when_owning_the_browser(self):
        for attached in (True, False):
            with self.subTest(attached=attached):
                profile = MagicMock()
                if attached:
                    profile.mkdir.side_effect = PermissionError("read-only source")
                pw = MagicMock()
                page = MagicMock()
                context = MagicMock()
                context.new_page.return_value = page
                context.pages = [page]
                pw.chromium.connect_over_cdp.return_value.contexts = [context]
                pw.chromium.launch_persistent_context.return_value = context
                args = SimpleNamespace(batch_date="2026-12-01", out_dir=str(Path(self.tmp.name) / "output"),
                                       restart=False, cdp_url="http://127.0.0.1:9222" if attached else None,
                                       headless=True, login=True)
                with patch.object(app, "PROFILE_DIR", profile), \
                     patch.object(app, "parse_args", return_value=args), \
                     patch.object(app, "existing_chrome_endpoint", return_value=None), \
                     patch.object(app, "sync_playwright") as playwright, \
                     patch.object(app, "wait_for_login", return_value=True), \
                     patch.object(app, "log"):
                    playwright.return_value.__enter__.return_value = pw
                    self.assertEqual(app.main(), 0)
                if attached:
                    profile.mkdir.assert_not_called()
                    pw.chromium.launch_persistent_context.assert_not_called()
                    page.close.assert_called_once()
                    context.close.assert_not_called()
                else:
                    profile.mkdir.assert_called_once_with(parents=True, exist_ok=True)
                    context.close.assert_called_once()


class NumberTests(unittest.TestCase):
    def test_units_and_ranges(self):
        cases = [(None, None), ("", None), ("--", None), (123, 123),
                 ("1千+", 1000), ("2百", 200), ("200万+", 2000000),
                 ("5000-1万", 7500), ("10万-50万", 300000),
                 ("10-50万", 300000), ("1亿~5000万", 75000000),
                 ("1千-2万", 10500), ("¥0~50", 25), ("1,234", 1234),
                 ("-12.5", -12.5), ("2.5%~5%", 3.75)]
        for text, expected in cases:
            with self.subTest(text=text):
                self.assertEqual(app.to_number(text), expected)


class CacheTests(unittest.TestCase):
    def test_incomplete_old_cache_is_not_done(self):
        self.assertFalse(app.detail_complete(detail(12), 20))
        self.assertFalse(app.detail_complete({"info": {}, "videos": []}, 20))

    def test_increased_target_requires_more(self):
        self.assertTrue(app.detail_complete(detail(24, 31), 20))
        self.assertFalse(app.detail_complete(detail(24, 31), 30))

    def test_exhausted_and_zero_total(self):
        self.assertTrue(app.detail_complete(detail(7, 7, True), 30))
        self.assertTrue(app.detail_complete(detail(0, 0, True), 30))
        self.assertFalse(app.detail_complete(detail(7, 31, True), 30))
        self.assertFalse(app.detail_complete(detail(7, 7, False), 30))

    def test_duplicates_do_not_count(self):
        value = detail(20)
        value["videos"] = [{"content_id": "same"}] * 20
        self.assertFalse(app.detail_complete(value, 20))

    def test_list_cache_signature_and_target(self):
        args = app.parse_args(["--products", "1"])
        cached = {"query": app.query_signature(args), "products": [{"id": 1}, {"id": 2}]}
        self.assertEqual(app.cached_product_list(cached, args), [{"id": 1}])
        args.products = 3
        self.assertIsNone(app.cached_product_list(cached, args))
        args.products, args.sort = 1, "1"
        self.assertIsNone(app.cached_product_list(cached, args))
        self.assertIsNone(app.cached_product_list([{"id": 1}], args))

    def test_detail_cache_date_and_filters(self):
        args = app.parse_args([])
        value = detail(30)
        self.assertFalse(app.detail_cache_matches(value, args))
        value["collection"]["query"] = app.query_signature(args)
        self.assertTrue(app.detail_cache_matches(value, args))
        value["collection"]["query"]["date"] = "2000-01-01"
        self.assertFalse(app.detail_cache_matches(value, args))

    def test_explicit_batch_date_resumes_original_cache(self):
        args = app.parse_args(["--batch-date", "2026-10-15", "--products", "1"])
        query = {"date": "2026-10-15", "level": "3", "time_range": "3", "sort": "2"}
        self.assertEqual(app.query_signature(args), query)
        self.assertEqual(app.cached_product_list({"query": query, "products": [{"id": 1}]}, args),
                         [{"id": 1}])
        value = detail(20)
        value["collection"]["query"] = query
        self.assertTrue(app.detail_cache_matches(value, args))
        args.batch_date = "2026-10-16"
        self.assertFalse(app.detail_cache_matches(value, args))

    def test_default_batch_date_stays_fixed_after_start(self):
        args = app.parse_args([])
        expected = app.query_signature(args)
        with patch.object(app, "datetime") as clock:
            clock.now.return_value.strftime.return_value = "2099-01-01"
            self.assertEqual(app.query_signature(args), expected)


    def test_retry_preserves_previous_partial_data(self):
        args = app.parse_args(["--videos", "30"])
        previous, current = detail(24, 31), detail(12, 31)
        for value in (previous, current):
            value["collection"]["query"] = app.query_signature(args)
        merged = app.preserve_partial_detail(previous, current, args)
        self.assertEqual(len(merged["videos"]), 24)
        self.assertFalse(app.detail_complete(merged, 30))
        current["collection"]["total_videos"] = 7
        current["videos"] = current["videos"][:7]
        self.assertEqual(len(app.preserve_partial_detail(previous, current, args)["videos"]), 7)


class PaginationTests(unittest.TestCase):
    def collect(self, page, target):
        args = app.parse_args(["--videos", str(target)])
        args.video_page_timeout = 0
        with patch.object(app, "video_next_button", side_effect=lambda p: FakeNext(p)), \
                patch.object(app, "human_delay"), patch.object(app, "check_risk"), \
                contextlib.redirect_stdout(io.StringIO()):
            return app.collect_video_pages(page, page.payloads, page.pages, args)

    def test_twenty_videos_requires_two_pages(self):
        page = FakePage([range(12), range(12, 24), range(24, 31)], 31)
        result = self.collect(page, 20)
        self.assertEqual(result["pages"], [1, 2])
        self.assertEqual(result["collected_videos"], 24)
        self.assertFalse(result["source_exhausted"])

    def test_thirty_videos_requires_three_pages(self):
        page = FakePage([range(12), range(12, 24), range(24, 31)], 31)
        result = self.collect(page, 30)
        self.assertEqual(result["pages"], [1, 2, 3])
        self.assertEqual(result["collected_videos"], 31)
        self.assertTrue(result["source_exhausted"])

    def test_less_than_target_is_complete_only_when_exhausted(self):
        page = FakePage([range(7)], 7)
        self.assertTrue(self.collect(page, 30)["source_exhausted"])

    def test_short_first_page_without_total_is_exhausted(self):
        page = FakePage([range(7)], None, page_size=20)
        result = self.collect(page, 20)
        self.assertTrue(result["source_exhausted"])
        self.assertEqual(result["collected_videos"], 7)
        self.assertEqual(result["incomplete_reason"], "")

    def test_short_later_page_without_total_is_exhausted(self):
        page = FakePage([range(20), range(20, 27)], None, page_size=20)
        result = self.collect(page, 30)
        self.assertTrue(result["source_exhausted"])
        self.assertEqual(result["collected_videos"], 27)
        self.assertEqual(result["pages"], [1, 2])

    def test_full_page_without_total_does_not_claim_exhaustion(self):
        page = FakePage([range(20)], None, page_size=20)
        with patch.object(app, "video_next_button", return_value=None), \
                patch.object(app, "human_delay"), patch.object(app, "check_risk"), \
                contextlib.redirect_stdout(io.StringIO()):
            args = app.parse_args(["--videos", "30"])
            args.video_page_timeout = 0
            result = app.collect_video_pages(page, page.payloads, page.pages, args)
        self.assertFalse(result["source_exhausted"])
        self.assertIn("未找到唯一的视频下一页按钮", result["incomplete_reason"])

    def test_single_page_without_total_or_page_size_is_exhausted(self):
        page = FakePage([range(12)], None)
        result = self.collect(page, 20)
        self.assertTrue(result["source_exhausted"])
        self.assertEqual(result["collected_videos"], 12)

    def test_inflated_total_is_capped_to_the_actual_videos(self):
        page = FakePage([range(12)], 20, page_size=20)
        result = self.collect(page, 20)
        self.assertTrue(result["source_exhausted"])
        self.assertEqual(result["total_videos"], 12)
        self.assertTrue(app.detail_complete(
            {"info": {"price": 10}, "videos": [{"content_id": str(i)} for i in range(12)],
             "collection": {"total_videos": result["total_videos"], "source_exhausted": True,
                            "collected_videos": 12}}, 20))

    def test_inflated_total_is_capped_when_pagination_ends(self):
        page = FakePage([range(12)], 20, page_size=20)
        result = self.collect(page, 20)
        self.assertTrue(result["source_exhausted"])
        self.assertEqual(result["total_videos"], 12)
        self.assertEqual(result["collected_videos"], 12)
        self.assertIn("不一致", result["incomplete_reason"])

    def test_short_page_detail_counts_as_complete(self):
        page = FakePage([range(9)], None, page_size=20)
        result = self.collect(page, 20)
        self.assertTrue(app.detail_complete(
            {"info": {"price": 10}, "videos": [{"content_id": str(i)} for i in range(9)],
             "collection": {"total_videos": result["total_videos"], "source_exhausted": result["source_exhausted"],
                            "collected_videos": result["collected_videos"]}}, 20))

    def test_disabled_button_cannot_override_known_total(self):
        page = FakePage([range(12)], 31)
        result = self.collect(page, 20)
        self.assertFalse(result["source_exhausted"])
        self.assertIn("分页已结束", result["incomplete_reason"])

    def test_repeated_page_stops(self):
        page = FakePage([range(12), range(12)], 31)
        result = self.collect(page, 30)
        self.assertIn("没有新增视频", result["incomplete_reason"])
        self.assertFalse(result["source_exhausted"])

    def test_missing_response_stops(self):
        page = FakePage([range(12), range(12, 24)], 31, deliver=False)
        self.assertIn("未收到有效响应", self.collect(page, 20)["incomplete_reason"])

    def test_missing_first_page_is_not_exhausted(self):
        page = FakePage([range(12)], 31)
        page.pages.clear()
        self.assertFalse(self.collect(page, 20)["source_exhausted"])

    def test_video_request_filter(self):
        body = {"biz_id": "123", "dynamic_params": {"sale_content_data_params": {
            "content_type": "video", "page_no": 2}}}
        response = SimpleNamespace(url=app.DETAIL_API, request=SimpleNamespace(post_data_json=body))
        self.assertEqual(app.video_request_params(response, "123")["page_no"], 2)
        self.assertIsNone(app.video_request_params(response, "other"))
        body["dynamic_params"]["sale_content_data_params"]["content_type"] = "live"
        self.assertIsNone(app.video_request_params(response, "123"))


class OutputTests(unittest.TestCase):
    def test_export_target_and_keep_full_page_cache(self):
        product = {"promotion_id": "p", "product_id": "x", "cover": "", "name": "test",
                   "industry_name": "test", "subcategory_id": 1000004471,
                   "subcategory_name": "家具"}
        details = {"p": detail(24, 31)}
        with tempfile.TemporaryDirectory() as tmp:
            args = app.parse_args(["--videos", "20"])
            app.flush_outputs([product], details, Path(tmp), args)
            with (Path(tmp) / "buyin_videos.csv").open(encoding="utf-8-sig", newline="") as f:
                rows = list(csv.DictReader(f))
                self.assertEqual(len(rows), 20)
                self.assertEqual(rows[0]["二级类目"], "家具")
                self.assertEqual(rows[0]["二级类目ID"], "1000004471")
            self.assertEqual(len(details["p"]["videos"]), 24)
            with (Path(tmp) / "buyin_products_full.csv").open(encoding="utf-8-sig", newline="") as f:
                row = next(csv.DictReader(f))
                self.assertEqual(row["二级类目"], "家具")
            app.save_json(Path(tmp) / "detail.json", details["p"])
            self.assertEqual(app.load_json(Path(tmp) / "detail.json"), details["p"])

    def test_top_defaults_and_cli_override(self):
        with patch.object(app, "DEFAULT_VIDEOS_PER_PRODUCT", 30):
            self.assertEqual(app.parse_args([]).videos, 30)
            self.assertEqual(app.parse_args(["--videos", "20"]).videos, 20)

    def test_invalid_counts(self):
        with contextlib.redirect_stderr(io.StringIO()):
            for argv in (["--videos", "0"], ["--products", "-1"], ["--industries", ""],
                         ["--delay", "20", "8"], ["--batch-date", "2026-02-30"],
                         ["--batch-date", "2026-1-1"], ["--batch-date", "yesterday"]):
                with self.subTest(argv=argv), self.assertRaises(SystemExit):
                    app.parse_args(argv)

    def test_subcategory_target_expansion_and_validation(self):
        args = app.parse_args(["--industries", "7", "--subcategories", "1000004471"])
        self.assertEqual(app.collection_targets(args), [(7, 1000004471)])
        args = app.parse_args(["--industries", "7", "--subcategories", "all"])
        self.assertEqual(len(app.collection_targets(args)), len(app.SUBCATEGORIES[7]))
        args = app.parse_args(["--industries", "all", "--subcategories", "1000004471,1000000024"])
        self.assertEqual(app.collection_targets(args), [(7, 1000004471), (18, 1000000024)])
        with self.assertRaises(ValueError):
            app.collection_targets(app.parse_args(["--industries", "4", "--subcategories", "1000004471"]))


class SecondaryCollectionTests(unittest.TestCase):
    def test_live_catalog_accepts_new_categories(self):
        args = app.parse_args(["--industries", "999", "--subcategories", "12345"])
        payload = {"data": {"search_options": {"category": [
            {"industry": {"id": "999", "name": "new parent"},
             "first_category": [{"id": "12345", "name": "new child"}]}]}}}
        with patch.object(app, "INDUSTRIES", {}), patch.object(app, "SUBCATEGORIES", {}):
            app.update_category_catalog(payload)
            self.assertEqual(app.collection_targets(args), [(999, 12345)])


    def test_industry_page_is_not_mistaken_for_hot_video_page(self):
        page = MagicMock()
        page.url = "https://buyin.jinritemai.com/dashboard"
        with patch.object(app, "check_risk"):
            with self.assertRaisesRegex(RuntimeError, "未进入百应爆款视频榜单"):
                app.require_hot_video_page(page, "筛选")

    def test_public_site_redirect_reports_login_required(self):
        page = MagicMock()
        page.url = "https://www.douyinec.com/"
        with patch.object(app, "check_risk"):
            with self.assertRaisesRegex(RuntimeError, "Buyin login required"):
                app.require_hot_video_page(page, "筛选")

    def test_period_bar_timeout_message_names_the_real_problem(self):
        page = MagicMock()
        page.url = f"https://{app.BUYIN_HOST}{app.HOT_VIDEO_PATH}"
        empty = MagicMock()
        empty.count.return_value = 0
        page.locator.return_value = empty
        page.wait_for_timeout.return_value = None
        with patch.object(app, "check_risk"), \
                patch.object(app, "LIST_FILTER_TIMEOUT_MS", 100), \
                patch.object(app.time, "monotonic", side_effect=[0.0, 10.0, 10.1]):
            with self.assertRaisesRegex(RuntimeError, "未渲染筛选栏"):
                app.wait_for_period_bar(page)

    def test_missing_period_bar_refreshes_only_once(self):
        page = MagicMock()
        page.url = f"https://{app.BUYIN_HOST}{app.HOT_VIDEO_PATH}?category_id=7"
        page.is_closed.return_value = False
        args = app.parse_args([])
        failure = app.RankingFilterBarTimeout("未渲染筛选栏")
        with patch.object(app, "check_risk"), patch.object(app, "log"), \
                patch.object(app, "open_hot_video_page") as refresh, \
                patch.object(app, "select_list_filters", side_effect=failure) as select:
            with self.assertRaises(app.RankingFilterBarTimeout):
                app.collect_products(page, 7, args, 1000004471)
        refresh.assert_called_once_with(page, 7, args)
        self.assertEqual(select.call_count, 2)
        self.assertEqual(page.remove_listener.call_args_list, page.on.call_args_list)

    def test_list_listener_removed_after_selection_failure(self):
        page = MagicMock()
        page.url = f"https://{app.BUYIN_HOST}{app.HOT_VIDEO_PATH}?category_id=7"
        with patch.object(app, "check_risk"), patch.object(app, "select_list_filters", side_effect=RuntimeError("menu failed")):
            with self.assertRaisesRegex(RuntimeError, "menu failed"):
                app.collect_products(page, 7, app.parse_args([]), 1000004471)
        self.assertEqual(page.remove_listener.call_args_list, page.on.call_args_list)

    def test_list_waits_for_matching_success_not_default_response(self):
        args = app.parse_args(["--products", "1", "--max-scroll", "0"])
        page = MagicMock()
        page.url = f"https://{app.BUYIN_HOST}{app.HOT_VIDEO_PATH}?category_id=7"
        good = MagicMock()
        good.url = "https://buyin.jinritemai.com" + app.LIST_API + "?industry_id=7&first_category_id=1000004471&level=3&time_range_id=3&sort_id=2&sort_type=2&page=1"
        good.status = 200
        good.json.return_value = {"code": 0, "data": {"has_more": False, "video_list": [
            {"video_basic": {"id": "v", "product_list": [{"product_id": "1", "promotion_id": "p"}]}}]}}
        wrong = MagicMock()
        wrong.url = good.url.replace("industry_id=7", "industry_id=4")
        def navigate(*args, **kwargs):
            listeners = dict(event.args for event in page.on.call_args_list)
            for response, started in [(wrong, True), (good, False), (good, True)]:
                request = MagicMock(url=response.url)
                request.response.return_value = response
                if started:
                    listeners['request'](request)
                listeners['requestfinished'](request)
        with patch.object(app, "check_risk"), patch.object(app, "select_list_filters", side_effect=navigate):
            products = app.collect_products(page, 7, args, 1000004471)
        wrong.json.assert_not_called()
        self.assertEqual(products[0]["subcategory_name"], "家具")
        self.assertTrue(products.collection["source_exhausted"])
        good.json.assert_called_once()
        self.assertEqual(page.remove_listener.call_args_list, page.on.call_args_list)

    def test_default_expands_all_secondary_categories(self):
        self.assertEqual(len(app.collection_targets(app.parse_args([]))), 40)

    def test_response_must_match_every_filter(self):
        args = app.parse_args([])
        url = "https://buyin.jinritemai.com" + app.LIST_API + "?industry_id=7&first_category_id=1000004471&level=3&time_range_id=3&sort_id=2&sort_type=2&page=1"
        self.assertTrue(app.list_request_matches(url, 7, 1000004471, args))
        for old, new in (("industry_id=7", "industry_id=4"), ("first_category_id=1000004471", "first_category_id="),
                         ("level=3", "level=4"), ("time_range_id=3", "time_range_id=4"),
                         ("sort_id=2", "sort_id=1"), ("sort_type=2", "sort_type=1")):
            with self.subTest(field=old):
                self.assertFalse(app.list_request_matches(url.replace(old, new), 7, 1000004471, args))
        self.assertFalse(app.list_request_matches(url.replace(app.BUYIN_HOST, "example.test"), 7, 1000004471, args))

    def test_ranking_reuse_checks_industry_and_path_not_period(self):
        url = f"https://{app.BUYIN_HOST}{app.HOT_VIDEO_PATH}"
        self.assertTrue(app.can_reuse_ranking_page(SimpleNamespace(url=url + "?category_id=7&time_range_id=3"), 7))
        self.assertTrue(app.can_reuse_ranking_page(SimpleNamespace(url=url + "?category_id=7&time_range_id=4"), 7))
        for other in (url, url + "?category_id=4", url.replace(app.BUYIN_HOST, "example.test") + "?category_id=7"):
            with self.subTest(url=other):
                self.assertFalse(app.can_reuse_ranking_page(SimpleNamespace(url=other), 7))

    def test_navigation_errors_are_distinct_and_do_not_log_urls(self):
        for error, detail in ((app.PWTimeoutError("https://example.test/?token=secret"), "TimeoutError"),
                              (app.PWError("net::ERR_ABORTED https://example.test/?token=secret"), "net::ERR_ABORTED")):
            page = MagicMock()
            page.goto.side_effect = error
            with self.assertRaisesRegex(RuntimeError, f"榜单导航失败.*{detail}") as raised:
                app.open_hot_video_page(page, 7, app.parse_args([]))
            self.assertIs(raised.exception.__cause__, error)
            self.assertNotIn("secret", str(raised.exception))

    def test_navigation_http_error(self):
        page = MagicMock()
        page.url = f"https://{app.BUYIN_HOST}{app.HOT_VIDEO_PATH}?category_id=7"
        page.goto.return_value.status = 503
        with patch.object(app, "check_risk"), self.assertRaisesRegex(RuntimeError, "榜单导航失败：HTTP 503"):
            app.open_hot_video_page(page, 7, app.parse_args([]))

    def test_filter_failure_names_stage_action_and_sanitized_reason(self):
        cases = ((app.PWTimeoutError("waiting for URL token=secret"), "控件超时", "TimeoutError"),
                 (app.PWError("strict mode violation matches secret"), "定位器异常", "strict mode violation"),
                 (app.PWError("Execution context was destroyed"), "导航中断", "页面上下文因导航失效"),
                 (app.PWError("Target page, context or browser has been closed secret"), "定位器异常",
                  "Target page, context or browser has been closed"))
        for exc, kind, reason in cases:
            with self.subTest(kind=kind, reason=reason):
                page = MagicMock()
                page.is_closed.return_value = "has been closed" in reason
                control = MagicMock()
                control.wait_for.side_effect = exc
                with patch.object(app, "require_hot_video_page"), patch.object(app, "log") as log:
                    with self.assertRaisesRegex(RuntimeError, f"榜单{kind}.*统计周期尚未初始化.*{reason}") as raised:
                        app.wait_for_list_control(page, control, "统计周期尚未初始化")
                self.assertIs(raised.exception.__cause__, exc)
                self.assertNotIn("secret", str(raised.exception))
                self.assertIn(f"[诊断][榜单{kind}]", log.call_args.args[0])

    def test_unexpected_page_does_not_wait_for_login(self):
        page = MagicMock()
        page.url = "https://example.test/account/login"
        with patch.object(app, "check_risk"), patch.object(app, "wait_for_login") as wait:
            with self.assertRaisesRegex(RuntimeError, "未进入百应爆款视频榜单"):
                app.open_hot_video_page(page, 7, app.parse_args([]))
        wait.assert_not_called()

    def test_industry_response_can_omit_empty_subcategory_parameter(self):
        url = "https://buyin.jinritemai.com" + app.LIST_API + "?industry_id=7&level=3&time_range_id=3&sort_id=2&sort_type=2&page=1"
        self.assertTrue(app.list_request_matches(url, 7, None, app.parse_args([])))
        self.assertFalse(app.list_request_matches(url, 7, 1000004471, app.parse_args([])))

    def test_confirmed_empty_list_can_resume_but_failed_list_cannot(self):
        args = app.parse_args(["--industries", "7", "--subcategories", "1000004647"])
        cached = {"query": app.query_signature(args, 1000004647), "products": [],
                  "collection": {"validated": True, "source_exhausted": True}}
        self.assertEqual(app.cached_product_list(cached, args, 1000004647), [])
        cached["collection"]["validated"] = False
        self.assertIsNone(app.cached_product_list(cached, args, 1000004647))

    def test_truncated_cache_is_not_exhausted_for_a_larger_target(self):
        args = app.parse_args(["--products", "3"])
        cached = {"query": app.query_signature(args, 1000004471), "products": [{"id": 1}],
                  "collection": {"validated": True, "source_exhausted": True, "collected_products": 2}}
        self.assertIsNone(app.cached_product_list(cached, args, 1000004471))

    def test_shared_product_preserves_both_category_sources(self):
        product = {"promotion_id": "p", "product_id": "x", "name": "test", "cover": "",
                   "industry_id": 7, "industry_name": "家居日用", "subcategory_id": 1000004471,
                   "subcategory_name": "家具"}
        products = [product, {**product, "subcategory_id": 1000005069, "subcategory_name": "居家日用"}]
        rows = app.build_video_rows(products, {"p": detail(1)})
        self.assertEqual([r["二级类目"] for r in rows], ["家具", "居家日用"])
        self.assertEqual([r["一级类目ID"] for r in rows], [7, 7])


@unittest.skipUnless(os.environ.get("BUYIN_PLUGIN_TEST_CHROME"), "Set BUYIN_PLUGIN_TEST_CHROME to test with local Chrome")
class ListFilterBrowserTests(unittest.TestCase):
    def test_cold_start_and_period_switch_validate_fresh_list_pages(self):
        # Mirror the visible DOM, including two unselected periods before initialization
        # and an unrelated selected level item (不限).
        html = """
        <button class="timeSelect_item" data-period="4" aria-pressed="false">近1个月</button>
        <button class="timeSelect_item" data-period="3" aria-pressed="false">上1周</button>
        <div class="mod__valueItem___x mod__valueItemAllSelected___x">不限</div>
        <div class="mod__valueItem___x" data-level="4" hidden>Lv 4</div>
        <div class="mod__valueItem___x" data-level="3">Lv 3</div>
        <div class="mod__valueItem___x" data-level="4">Lv 4</div>
        <div class="sortOptions_item_selected">新增结算金额</div>
        <div id="category"><span class="valueItem">家居日用</span>
            <section class="childrenMenuItem" hidden>家具</section></div>
        <script>
        const selected = 'mod__valueItemAllSelected___x';
        const child = document.querySelector('section');
        const periods = Array.from(document.querySelectorAll('[data-period]'));
        const levels = Array.from(document.querySelectorAll('[data-level]:not([hidden])'));
        let period, level = '3', category = '';
        const request = (p, l, c) => fetch('/api/anchor/creative/search_videos?' + new URLSearchParams({
            industry_id: '7', first_category_id: c, time_range_id: p, level: l,
            sort_id: '2', sort_type: '2', page: '1'
        }));
        const choosePeriod = (p) => {
            period = p;
            periods.forEach(button => button.setAttribute('aria-pressed', button.dataset.period === p));
            request(period, level, category);
        };
        periods.forEach(button => button.onclick = () => {
            if (!period) throw new Error('Clicked before hydration');
            if (period !== button.dataset.period) choosePeriod(button.dataset.period);
        });
        const setLevel = (l) => {
            level = l;
            levels.forEach(item => item.classList.toggle(selected, item.dataset.level === l));
        };
        levels.forEach(item => item.onclick = () => {
            setLevel(item.dataset.level);
            request(period, level, category);
        });
        document.querySelector('#category').onmouseenter = () => { child.hidden = false; };
        child.onclick = () => {
            category = '1000004471';
            child.classList.add('childrenItemSelected');
            request(period, level, category);
        };
        fetch('/api/anchor/creative/get_video_search_option');
        setTimeout(() => { setLevel('3'); choosePeriod('3'); }, 700);
        </script>
        """
        navigations = []

        def route_request(route):
            url = urlparse(route.request.url)
            if url.path == app.HOT_VIDEO_PATH:
                navigations.append(url.path)
                route.fulfill(content_type="text/html; charset=utf-8", body=html)
            elif url.path == app.CATEGORY_API:
                route.fulfill(json={"data": {"search_options": {"category": [
                    {"industry": {"id": 7, "name": "家居日用"},
                     "first_category": [{"id": 1000004471, "name": "家具"}]}
                ]}}})
            elif url.path == app.LIST_API:
                query = parse_qs(url.query)
                promotion = ":".join(query.get(key, ["-"])[0] for key in
                                     ("time_range_id", "level", "first_category_id"))
                route.fulfill(json={"code": 0, "data": {"has_more": False, "video_list": [
                    {"video_basic": {"product_list": [{"product_id": promotion, "promotion_id": promotion}]}}
                ]}})
            else:
                route.abort()

        def args(period, level):
            return app.parse_args(["--time-range", period, "--level", level, "--products", "1",
                                   "--max-scroll", "0", "--video-page-timeout", "3"])

        with tempfile.TemporaryDirectory() as out, app.sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.environ["BUYIN_PLUGIN_TEST_CHROME"])
            try:
                page = browser.new_page()
                page.route("**/*", route_request)
                errors = []
                page.on("pageerror", lambda error: errors.append(error))
                with patch.object(app, "INDUSTRIES", {}), patch.object(app, "SUBCATEGORIES", {}):
                    app.load_category_catalog(page, args("3", "3"), Path(out), industry_id=7)
                    self.assertTrue((Path(out) / "category_catalog.json").is_file())
                    self.assertEqual(len(navigations), 1)
                    # Reuse the first document while it hydrates, when switching periods, and
                    # on an identical repeat where only reapplying the period can start a request.
                    for period, level in [("3", "3"), ("4", "4"), ("4", "4"), ("3", "3")]:
                        with self.subTest(period=period, level=level):
                            products = app.collect_products(page, 7, args(period, level), 1000004471)
                            self.assertEqual(products[0]["promotion_id"], f"{period}:{level}:1000004471")
                            self.assertTrue(products.collection["validated"])
                            self.assertEqual(len(navigations), 1)
                self.assertEqual(errors, [])
            finally:
                browser.close()


@unittest.skipUnless(os.environ.get("BUYIN_PLUGIN_TEST_CHROME"), "Set BUYIN_PLUGIN_TEST_CHROME to test with local Chrome")
class RankingPaginationBrowserTests(unittest.TestCase):
    html = """
    <style>
      body { height: 2200px; margin: 0; }
      .content-container { overflow-y: auto; }
      #ranking-list { height: 180px; overflow-y: auto; }
      .video-card { height: 290px; }
      body.nested #outer { height: 500px; overflow-y: auto; }
      body.nested .content-container { height: 1709px; }
      body.nested #ranking-list, body.nested .video-card { height: 1709px; }
      body.short .video-card { height: 90px; }
    </style>
    <body class="LAYOUT"><main id="outer"><div class="content-container"><div class="hotCardList">
      <div class="auxo-sp-infinit-container" id="ranking-list">
        <div class="video-card">first card</div>
      </div>
    </div></div></main>
    <script>
      let requested = false, eventsAtEnd = 0;
      function next() {
        if (requested || ++eventsAtEnd < REQUIRED_EVENTS) return;
        requested = true;
        fetch('/api/anchor/creative/search_videos?NEXT_QUERY&page=2');
      }
      document.querySelector(SCROLLER).addEventListener('scroll', event => {
        const list = event.currentTarget;
        if (event.isTrusted && list.scrollTop + list.clientHeight >= list.scrollHeight - 2) next();
      });
      function observeShortFirstPage() {
        const observer = new IntersectionObserver(entries => {
          if (entries.some(entry => entry.isIntersecting)) { observer.disconnect(); next(); }
        });
        observer.observe(document.querySelector('.video-card'));
      }
    </script>
    """

    def run_collection(self, behavior, target=2):
        counters = {"pages": [], "visits": 0}
        held = []
        query = "industry_id=7&first_category_id=1000004471&level=3&time_range_id=3&sort_id=2&sort_type=2"

        def route_request(route):
            url = urlparse(route.request.url)
            if url.path == app.HOT_VIDEO_PATH:
                counters["visits"] += 1
                events = {"retry-second-page": "2", "no-next-request": "Infinity", "short-idle": "Infinity"}.get(behavior, "1")
                layout = "nested" if behavior == "nested" else "short" if behavior.startswith("short-") else "normal"
                body = self.html.replace("REQUIRED_EVENTS", events).replace("LAYOUT", layout).replace(
                    "SCROLLER", json.dumps("#outer" if layout == "nested" else "#ranking-list")).replace(
                    "NEXT_QUERY", query.replace("level=3", "level=2") if behavior == "wrong-filter" else query)
                route.fulfill(content_type="text/html; charset=utf-8", body=body)
                return
            if url.path != app.LIST_API:
                route.abort()
                return
            number = int(parse_qs(url.query)["page"][0])
            counters["pages"].append(number)
            if number == 1:
                video_list = [{"video_basic": {"id": "video-a", "product_list": [
                    {"product_id": "product-a", "promotion_id": "promotion-a"}]}}]
                route.fulfill(json={"code": 0, "data": {"has_more": behavior != "first-is-last", "video_list": video_list}})
            elif behavior in ("slow-second-page", "retry-second-page", "nested", "short-auto", "wrong-filter") and number == 2:
                if behavior == "slow-second-page":
                    time.sleep(0.6)
                video_list = [
                    {"video_basic": {"id": "video-a2", "product_list": [
                        {"product_id": "product-a", "promotion_id": "promotion-a2"}]}},
                    {"video_basic": {"id": "video-b", "product_list": [
                        {"product_id": "product-b", "promotion_id": "promotion-b"}]}}
                ]
                route.fulfill(json={"code": 0, "data": {"has_more": False, "video_list": video_list}})
            elif behavior == "page-gap" and number == 2:
                # Keep the request pending even after page 3 has completed.
                held.append(route)
                return
            elif behavior == "page-gap" and number == 3:
                route.fulfill(json={"code": 0, "data": {"has_more": False, "video_list": [
                    {"video_basic": {"id": "video-c", "product_list": [
                        {"product_id": "product-c", "promotion_id": "promotion-c"}]}}
                ]}})
            else:
                route.abort()

        args = app.parse_args(["--time-range", "3", "--products", str(target), "--max-scroll", "8",
                               "--video-page-timeout", "2" if behavior == "page-gap" else "1"])
        with app.sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.environ["BUYIN_PLUGIN_TEST_CHROME"])
            try:
                page = browser.new_page(viewport={"width": 900, "height": 700})
                page.route("**/*", route_request)
                def select(*_):
                    page.evaluate(f"""async () => {{
                        await fetch('/api/anchor/creative/search_videos?{query}&page=1');
                        if ({json.dumps(behavior)} === 'short-auto') observeShortFirstPage();
                        if ({json.dumps(behavior)} === 'page-gap')
                            fetch('/api/anchor/creative/search_videos?{query}&page=3');
                    }}""")
                with patch.object(app, "select_list_filters", side_effect=select):
                    products = app.collect_products(page, 7, args, 1000004471)
                scroll_state = page.locator("#ranking-list").evaluate("""el => ({
                    inner: el.scrollTop, document: document.scrollingElement.scrollTop,
                    outer: document.querySelector('#outer').scrollTop,
                    wrapper: document.querySelector('.content-container').scrollTop})""")
                return products, counters, scroll_state
            finally:
                for route in held:
                    route.abort()
                browser.close()

    def test_one_product_first_page_waits_for_slow_next_page_and_deduplicates_by_product(self):
        products, counters, scroll_state = self.run_collection("slow-second-page", target=20)
        self.assertEqual([p["product_id"] for p in products], ["product-a", "product-b"])
        self.assertEqual(products.collection["pages"], [1, 2])
        self.assertTrue(products.collection["source_exhausted"])
        self.assertEqual(counters["pages"], [1, 2])
        self.assertEqual(products.collection["scrolls"][0]["class_name"], "auxo-sp-infinit-container")
        self.assertEqual(scroll_state["outer"], 0)
        self.assertEqual(scroll_state["inner"], 110)
        self.assertEqual(len(products.collection["scrolls"]), 1)

    def test_skips_zero_range_wrapper_and_reaches_tail_in_real_outer_scroller(self):
        products, counters, scroll = self.run_collection("nested")
        self.assertEqual(counters, {"pages": [1, 2], "visits": 1})
        self.assertEqual(products.collection["pages"], [1, 2])
        self.assertEqual(scroll, {"outer": 1209, "document": 0, "inner": 0, "wrapper": 0})
        self.assertTrue(all(move["moved"] and not move["document_scroll"] for move in products.collection["scrolls"]))

    def test_short_first_page_can_load_from_visible_tail_without_scroll(self):
        products, counters, scroll = self.run_collection("short-auto")
        self.assertEqual(counters["pages"], [1, 2])
        self.assertEqual(products.collection["pages"], [1, 2])
        self.assertFalse(any(scroll.values()))

    def test_short_first_page_without_request_does_not_scroll_unrelated_footer(self):
        products, counters, scroll = self.run_collection("short-idle")
        self.assertEqual(counters, {"pages": [1], "visits": 1})
        self.assertFalse(any(scroll.values()))
        self.assertFalse(products.collection["source_exhausted"])
        self.assertTrue(all(not move["moved"] and move["tail_visible"] for move in products.collection["scrolls"]))

    def test_page_with_wrong_filter_does_not_advance(self):
        products, counters, _ = self.run_collection("wrong-filter")
        self.assertEqual(counters["pages"], [1, 2])
        self.assertEqual(products.collection["pages"], [1])
        self.assertIn("未捕获到匹配请求", products.collection["incomplete_reason"])

    def test_genuine_last_page_never_scrolls(self):
        products, counters, _ = self.run_collection("first-is-last")
        self.assertEqual(counters["pages"], [1])
        self.assertEqual(products.collection["status"], "complete")
        self.assertTrue(products.collection["source_exhausted"])
        self.assertFalse(products.collection["scrolls"])

    def test_at_end_retry_triggers_only_the_missing_page(self):
        products, counters, _ = self.run_collection("retry-second-page")
        self.assertEqual(products.collection["status"], "complete")
        self.assertEqual(counters["pages"], [1, 2])
        self.assertEqual([move["page"] for move in products.collection["scrolls"]], [2, 2, 2])
        self.assertTrue(products.collection["scrolls"][1]["rearmed"])

    def test_no_request_at_end_is_not_source_exhaustion(self):
        products, counters, _ = self.run_collection("no-next-request")
        self.assertEqual(counters["pages"], [1])
        self.assertEqual(len(products.collection["scrolls"]), 4)
        self.assertFalse(products.collection["source_exhausted"])
        self.assertIn("第 2 页未捕获到匹配请求", products.collection["incomplete_reason"])

    def test_later_page_cannot_fill_a_missing_middle_page(self):
        products, counters, _ = self.run_collection("page-gap")
        self.assertEqual([p["product_id"] for p in products], ["product-a"])
        self.assertEqual(products.collection["pages"], [1])
        self.assertEqual(products.collection["received_pages"], [1, 3])
        self.assertEqual(products.collection["pending_pages"], [2])
        self.assertCountEqual(counters["pages"], [1, 2, 3])
        self.assertEqual(products.collection["status"], "incomplete")
        self.assertIn("第 2 页请求已发出", products.collection["incomplete_reason"])


class MainTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.output = Path(self.tmp.name) / "output"
        self.product = {"promotion_id": "p", "product_id": "x", "cover": "", "name": "test",
                        "industry_name": "test"}

    def run_main(self, count, result, products=None, endpoint=None):
        args = app.parse_args(["--industries", "4", "--subcategories", "", "--products", "1", "--videos", str(count),
                               "--out-dir", str(self.output)])
        manager = MagicMock()
        context = manager.__enter__.return_value.chromium.launch_persistent_context.return_value
        if endpoint:
            manager.__enter__.return_value.chromium.connect_over_cdp.return_value.contexts = [context]
            page = context.new_page.return_value
        else:
            page = context.pages[0]
        page.evaluate.return_value = {"w": 1440, "h": 900}
        with contextlib.ExitStack() as stack:
            stack.enter_context(patch.object(app, "parse_args", return_value=args))
            stack.enter_context(patch.object(app, "PROFILE_DIR", Path(self.tmp.name) / "profile"))
            stack.enter_context(patch.object(app, "sync_playwright", return_value=manager))
            stack.enter_context(patch.object(app, "existing_chrome_endpoint", return_value=endpoint))
            stack.enter_context(patch.object(app, "load_category_catalog"))
            stack.enter_context(patch.object(app, "wait_for_login", return_value=True))
            stack.enter_context(patch.object(app, "check_risk"))
            stack.enter_context(patch.object(app, "human_delay"))
            stack.enter_context(patch.object(app, "pause"))
            collect = stack.enter_context(patch.object(app, "collect_products", return_value=(
                [self.product] if products is None else products)))
            fetch = stack.enter_context(patch.object(app, "fetch_product", return_value=result))
            stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
            code = app.main()
            if endpoint:
                context.close.assert_not_called()
                page.close.assert_called_once()
            return code, collect.call_count, fetch.call_count

    def test_partial_cache_is_retried_and_returns_nonzero(self):
        value = detail(12, 31)
        value["collection"]["query"] = app.query_signature(app.parse_args([]))
        self.assertEqual(self.run_main(20, value), (2, 1, 1))
        self.assertEqual(self.run_main(20, value), (2, 0, 1))
        self.assertEqual(len(app.load_json(self.output / "state/details/p.json")["videos"]), 12)

    def test_target_increase_and_completed_resume(self):
        value = detail(24, 31)
        value["collection"]["query"] = app.query_signature(app.parse_args([]))
        self.assertEqual(self.run_main(20, value), (0, 1, 1))
        self.assertEqual(self.run_main(20, value), (0, 0, 0))
        value = detail(31, 31, True)
        value["collection"]["query"] = app.query_signature(app.parse_args([]))
        self.assertEqual(self.run_main(30, value), (0, 0, 1))
        self.assertEqual(self.run_main(40, value), (0, 0, 0))

    def test_existing_chrome_keeps_user_context_open(self):
        value = detail(1, 1, True)
        value["collection"]["query"] = app.query_signature(app.parse_args([]))
        self.assertEqual(self.run_main(1, value, endpoint="http://127.0.0.1:52004"), (0, 1, 1))

    def test_confirmed_empty_category_finishes_successfully(self):
        products = app.CollectedProducts([], {"validated": True, "source_exhausted": True,
                                              "collected_products": 0})
        self.assertEqual(self.run_main(1, {}, products=products), (0, 1, 0))
        self.assertEqual(self.run_main(1, {}, products=products), (0, 0, 0))

    def test_empty_detail_cannot_complete(self):
        self.assertEqual(self.run_main(20, {"info": {}, "videos": []})[0], 2)


class StaleCollectorPageCleanupTests(unittest.TestCase):
    def test_closes_only_known_collector_pages(self):
        class FakePage:
            def __init__(self, url, closed=False):
                self.url, self.closed, self.close_calls = url, closed, 0
            def is_closed(self):
                return self.closed
            def close(self):
                self.close_calls += 1
                self.closed = True

        pages = [
            FakePage('https://buyin.jinritemai.com/dashboard/inspiration-center/hot-video?category_id=4'),
            FakePage('https://buyin.jinritemai.com/dashboard/merch-picking-library/merch-promoting?id=123'),
            FakePage('https://buyin.jinritemai.com/mpa/account/login?type=24'),
            FakePage('https://example.com/'),
            FakePage('https://buyin.jinritemai.com/dashboard/inspiration-center/hot-video', closed=True),
        ]
        self.assertEqual(app.close_stale_collector_pages(SimpleNamespace(pages=pages)), 2)
        self.assertEqual([page.close_calls for page in pages], [1, 1, 0, 0, 0])


if __name__ == "__main__":
    unittest.main()
