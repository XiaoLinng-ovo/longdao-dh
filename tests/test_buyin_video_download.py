import importlib.util
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import httpx

spec = importlib.util.spec_from_file_location("buyin_media", Path(__file__).resolve().parents[1] / "scripts/buyin-video-download.py")
media = importlib.util.module_from_spec(spec)
spec.loader.exec_module(media)
URL = "https://v.example.douyinvod.com/video.mp4?signature=private"
REFERER = "https://www.douyin.com/video/123456"


class MediaTests(unittest.TestCase):
    def dns(self, address):
        return lambda *args, **kwargs: [(2, 1, 6, "", (address, 443))]

    def run_download(self, response, limit=100):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "original.mp4"
            def handle(request):
                self.assertEqual(request.url.host, "8.8.8.8")
                self.assertEqual(request.headers["host"], "v.example.douyinvod.com")
                self.assertEqual(request.extensions["sni_hostname"], "v.example.douyinvod.com")
                self.assertNotIn("cookie", request.headers)
                return response
            with httpx.Client(transport=httpx.MockTransport(handle)) as client:
                size = media.download(URL, output, REFERER, "test-agent", client,
                    resolve_target=lambda value: media.target(value, self.dns("8.8.8.8")), max_bytes=limit)
                return size, output.read_bytes()

    def test_pins_public_cdn(self):
        self.assertEqual(media.target(URL, self.dns("8.8.8.8")), ("v.example.douyinvod.com", "8.8.8.8"))

    def test_rejects_arbitrary_hosts_and_bad_urls(self):
        for url in ["https://localhost/video", "https://douyinvod.com.attacker.invalid/v", "http://v.douyinvod.com/v",
                    "https://user:secret@v.douyinvod.com/v", "https://v.douyinvod.com:8443/v"]:
            with self.subTest(url=url), self.assertRaises(media.DownloadError):
                media.target(url, self.dns("8.8.8.8"))

    def test_private_dns_is_always_blocked(self):
        with patch.dict(os.environ, {"BUYIN_VIDEO_ALLOW_FAKE_IP": "true"}):
            for address in ["127.0.0.1", "10.0.0.1", "192.168.1.1", "169.254.169.254", "::1", "fc00::1"]:
                with self.subTest(address=address), self.assertRaises(media.DownloadError):
                    media.target(URL, self.dns(address))

    def test_fake_ip_requires_explicit_opt_in(self):
        with patch.dict(os.environ, {"BUYIN_VIDEO_ALLOW_FAKE_IP": "false"}):
            with self.assertRaisesRegex(media.DownloadError, "MEDIA_PRIVATE_ADDRESS"):
                media.target(URL, self.dns("198.18.0.162"))
        with patch.dict(os.environ, {"BUYIN_VIDEO_ALLOW_FAKE_IP": "true"}):
            self.assertEqual(media.target(URL, self.dns("198.18.0.162"))[1], "198.18.0.162")

    def test_full_video_stream(self):
        self.assertEqual(self.run_download(httpx.Response(200, headers={"content-type": "video/mp4", "content-length": "8"},
            stream=httpx.ByteStream(b"full-mp4"))), (8, b"full-mp4"))

    def test_trusted_fake_network_preserves_hostname_routing(self):
        with patch.dict(os.environ, {"BUYIN_VIDEO_ALLOW_FAKE_IP": "true"}), tempfile.TemporaryDirectory() as directory:
            def handle(request):
                self.assertEqual(request.url.host, "v.example.douyinvod.com")
                return httpx.Response(200, stream=httpx.ByteStream(b"full-mp4"))
            with httpx.Client(transport=httpx.MockTransport(handle)) as client:
                self.assertEqual(media.download(URL, Path(directory) / "video.mp4", REFERER, "agent", client,
                    resolve_target=lambda value: media.target(value, self.dns("198.18.0.162"))), 8)

    def test_complete_range(self):
        self.assertEqual(self.run_download(httpx.Response(206, headers={"content-range": "bytes 0-7/8"},
            stream=httpx.ByteStream(b"full-mp4")))[0], 8)

    def test_rejects_partial_range(self):
        with self.assertRaisesRegex(media.DownloadError, "MEDIA_PARTIAL_FILE"):
            self.run_download(httpx.Response(206, headers={"content-range": "bytes 0-3/8"}, stream=httpx.ByteStream(b"half")))

    def test_rejects_html(self):
        with self.assertRaisesRegex(media.DownloadError, "MEDIA_NOT_VIDEO"):
            self.run_download(httpx.Response(200, headers={"content-type": "text/html"}, stream=httpx.ByteStream(b"login")))

    def test_rejects_truncated_file(self):
        with self.assertRaisesRegex(media.DownloadError, "MEDIA_INCOMPLETE"):
            self.run_download(httpx.Response(200, headers={"content-length": "10"}, stream=httpx.ByteStream(b"half")))

    def test_bounds_stream_without_length(self):
        with self.assertRaisesRegex(media.DownloadError, "MEDIA_SIZE_LIMIT"):
            self.run_download(httpx.Response(200, stream=httpx.ByteStream(b"too large")), limit=2)

    def test_revalidates_redirect_host(self):
        with self.assertRaisesRegex(media.DownloadError, "MEDIA_HOST_REJECTED"):
            self.run_download(httpx.Response(302, headers={"location": "https://127.0.0.1/private"}))


if __name__ == "__main__":
    unittest.main()
