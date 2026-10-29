"""Regression tests: never archive a recommended video as a product source."""
import importlib.util
import unittest
from pathlib import Path
from types import SimpleNamespace

spec = importlib.util.spec_from_file_location('douyin_bridge', Path(__file__).parents[1] / 'scripts' / 'douyin-downloader-bridge.py')
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)
TARGET = '7692294281046547554'
OTHER = '7690491155242356031'


class Page:
    def __init__(self, url=None):
        self.url = url or 'https://www.douyin.com/video/' + TARGET
        self.facts = {'heading': '目标商品视频', 'videoCount': 1, 'videoSourceKind': 'url', 'verificationRequired': False, 'unavailable': False, 'loginPromptVisible': True}

    def evaluate(self, _script):
        return dict(self.facts)


class GuardsTest(unittest.TestCase):
    def setUp(self):
        self.downloads = []
        self.diagnostics = {}
        self.downloader = SimpleNamespace(
            _extract_stats=lambda page: {},
            _extract_video_info=lambda page: {'video_url': 'https://example.invalid/video.mp4'},
            _extract_video_from_api=lambda page, video_id: {'aweme_id': TARGET, 'video_url': 'https://example.invalid/video.mp4'},
            _download_file=lambda url, path: self.downloads.append(str(path)),
            _sanitize_filename=lambda title: title,
        )
        bridge._install_guards(self.downloader, TARGET, self.diagnostics)
        self.page = Page()

    def test_url_formats_recover_stable_id(self):
        for suffix in ('/video/' + TARGET, '/note/' + TARGET, '/jingxuan?modal_id=' + TARGET):
            self.assertEqual(bridge._aweme_id_from_url('https://www.douyin.com' + suffix), TARGET)

    def test_actual_detail_page_does_not_require_login_prompt_to_disappear(self):
        self.downloader._extract_stats(self.page)
        self.assertTrue(self.downloader._extract_video_info(self.page)['video_url'])
        self.assertTrue(self.diagnostics['loginPromptVisible'])

    def test_recommendation_redirect_rejected_before_download(self):
        self.page.url = 'https://www.douyin.com/jingxuan?modal_id=' + OTHER
        with self.assertRaises(bridge.DownloadGuardError) as raised:
            self.downloader._extract_stats(self.page)
        self.assertEqual(raised.exception.code, 'target_redirect')
        self.assertEqual(self.downloads, [])

    def test_recommendation_without_id_cannot_inherit_input_id(self):
        with self.assertRaises(bridge.DownloadGuardError):
            bridge._check_target(TARGET, 'https://www.douyin.com/jingxuan')

    def test_conflicting_ssr_id_rejected(self):
        with self.assertRaises(bridge.DownloadGuardError) as raised:
            bridge._check_target(TARGET, self.page.url, OTHER)
        self.assertEqual(raised.exception.code, 'content_id_mismatch')

    def test_navigation_after_extraction_rechecked_before_bytes_download(self):
        self.downloader._extract_stats(self.page)
        self.page.url = 'https://www.douyin.com/video/' + OTHER
        with self.assertRaises(bridge.DownloadGuardError):
            self.downloader._download_file('https://example.invalid/video.mp4', Path('target.mp4'))
        self.assertEqual(self.downloads, [])

    def test_access_verification_is_classified_without_attempting_to_solve(self):
        self.page.facts['verificationRequired'] = True
        with self.assertRaises(bridge.DownloadGuardError) as raised:
            self.downloader._extract_stats(self.page)
        self.assertEqual(raised.exception.code, 'verification_required')

    def test_unavailable_source_is_distinct_from_address_missing(self):
        self.page.facts['unavailable'] = True
        with self.assertRaises(bridge.DownloadGuardError) as raised:
            self.downloader._extract_stats(self.page)
        self.assertEqual(raised.exception.code, 'source_unavailable')

    def test_detail_api_is_never_queried_with_a_recommended_id(self):
        with self.assertRaises(bridge.DownloadGuardError):
            self.downloader._extract_video_from_api(self.page, OTHER)

    def test_archive_staging_filename_uses_id_even_for_newlines_or_long_title(self):
        self.assertEqual(self.downloader._sanitize_filename('标题\n' + '超长标题' * 100), TARGET)

    def test_diagnostic_url_excludes_secrets_and_keeps_target_identity(self):
        value = bridge._safe_page_url('https://www.douyin.com/jingxuan?token=SECRET&modal_id=' + TARGET)
        self.assertNotIn('SECRET', value)
        self.assertEqual(bridge._aweme_id_from_url(value), TARGET)


if __name__ == '__main__':
    unittest.main()
