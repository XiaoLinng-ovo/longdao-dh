"""Bounded HTTPX media downloads for Douyin and Buyin."""
import ipaddress
import json
import os
from pathlib import Path
import re
import socket
import sys
import time
from urllib.parse import urljoin, urlsplit

MAX_BYTES = 250 * 1024 * 1024
CDN_SUFFIXES = ("douyinvod.com", "bytecdn.cn", "byteimg.com")
BUYIN_CDN_SUFFIXES = ("zjcdn.com", *CDN_SUFFIXES)
FAKE_IP = ipaddress.ip_network("198.18.0.0/15")


class DownloadError(Exception):
    pass


def target(value, resolver=socket.getaddrinfo, *, cdn_suffixes=CDN_SUFFIXES):
    parsed = urlsplit(value)
    host = (parsed.hostname or "").lower()
    if (parsed.scheme != "https" or parsed.username or parsed.password or parsed.fragment
            or parsed.port not in (None, 443) or not any(
                host.endswith("." + suffix) or host == suffix for suffix in cdn_suffixes)):
        raise DownloadError("MEDIA_HOST_REJECTED")
    addresses = [ipaddress.ip_address(item[4][0]) for item in resolver(host, 443, type=socket.SOCK_STREAM)]
    if not addresses:
        raise DownloadError("MEDIA_DNS_FAILED")
    allow_fake = os.environ.get("BUYIN_VIDEO_ALLOW_FAKE_IP", "").lower() == "true"
    for address in addresses:
        if not address.is_global and not (allow_fake and address.version == 4 and address in FAKE_IP):
            raise DownloadError("MEDIA_PRIVATE_ADDRESS")
    return host, str(addresses[0])


def download(value, output, referer, agent, client, resolve_target=target, max_bytes=MAX_BYTES):
    origin = urlsplit(referer)
    if origin.scheme != "https" or origin.hostname != "www.douyin.com" or origin.username or origin.password:
        raise DownloadError("MEDIA_REFERER_REJECTED")
    return _download(value, output, referer, agent, client, resolve_target, max_bytes,
                     extra_headers={"Origin": "https://www.douyin.com", "Range": "bytes=0-"})


def download_buyin_media(value, output, agent, *, card_source=False, max_bytes=MAX_BYTES):
    try:
        import httpx
    except ImportError:
        raise DownloadError("MEDIA_DEPENDENCY_MISSING") from None
    suffixes = ("zjcdn.com",) if card_source else BUYIN_CDN_SUFFIXES

    def resolve_target(url):
        return target(url, cdn_suffixes=suffixes)

    try:
        with httpx.Client(timeout=httpx.Timeout(30, connect=10), follow_redirects=False, trust_env=False) as client:
            return _download(value, output, "https://buyin.jinritemai.com/", agent,
                             client, resolve_target, max_bytes, extra_headers={})
    except httpx.TimeoutException:
        raise DownloadError("MEDIA_TIMEOUT") from None
    except (httpx.HTTPError, httpx.InvalidURL, ValueError, OSError) as error:
        raise DownloadError("MEDIA_" + type(error).__name__.upper()) from None


def _download(value, output, referer, agent, client, resolve_target, max_bytes, *, extra_headers):
    import httpx
    deadline = time.monotonic() + 120
    for _ in range(6):
        if time.monotonic() > deadline:
            raise DownloadError("MEDIA_TIMEOUT")
        host, address = resolve_target(value)
        # Trusted TUN/Fake-IP networks require hostname routing for TLS. Only
        # that explicit mode uses the legacy hostname request; ordinary DNS is pinned.
        fake_network = (os.environ.get("BUYIN_VIDEO_ALLOW_FAKE_IP", "").lower() == "true"
                        and ipaddress.ip_address(address).version == 4
                        and ipaddress.ip_address(address) in FAKE_IP)
        pinned = httpx.URL(value) if fake_network else httpx.URL(value).copy_with(host=address)
        headers = {"Host": host, "Accept": "*/*", "Accept-Encoding": "identity",
                   "Referer": referer, "User-Agent": agent, **extra_headers}
        with client.stream("GET", pinned, headers=headers,
                           extensions={"sni_hostname": host}) as response:
            if response.status_code in (301, 302, 303, 307, 308):
                location = response.headers.get("location")
                if not location:
                    raise DownloadError("MEDIA_REDIRECT_INVALID")
                value = urljoin(value, location)
                continue
            if response.status_code not in (200, 206):
                raise DownloadError("MEDIA_HTTP_" + str(response.status_code))
            media_type = response.headers.get("content-type", "").lower().split(";")[0]
            if media_type and not (media_type.startswith("video/") or media_type in (
                    "application/mp4", "application/octet-stream", "binary/octet-stream")):
                raise DownloadError("MEDIA_NOT_VIDEO")
            if response.headers.get("content-encoding", "identity").lower() != "identity":
                raise DownloadError("MEDIA_ENCODING_REJECTED")
            length = response.headers.get("content-length")
            expected = int(length) if length else None
            if response.status_code == 206:
                match = re.fullmatch(r"bytes 0-(\d+)/(\d+)", response.headers.get("content-range", ""))
                if not match or int(match[1]) + 1 != int(match[2]):
                    raise DownloadError("MEDIA_PARTIAL_FILE")
                total = int(match[2])
                if expected is not None and expected != total:
                    raise DownloadError("MEDIA_PARTIAL_FILE")
                expected = total
            if expected is not None and not 0 < expected <= max_bytes:
                raise DownloadError("MEDIA_SIZE_LIMIT")
            size = 0
            with output.open("xb") as stream:
                for chunk in response.iter_raw():
                    size += len(chunk)
                    if size > max_bytes:
                        raise DownloadError("MEDIA_SIZE_LIMIT")
                    if time.monotonic() > deadline:
                        raise DownloadError("MEDIA_TIMEOUT")
                    stream.write(chunk)
            if not size or (expected is not None and size != expected):
                raise DownloadError("MEDIA_INCOMPLETE")
            return size
    raise DownloadError("MEDIA_REDIRECT_LIMIT")


def main():
    import httpx
    if sys.argv[1:] == ["--check"]:
        print(json.dumps({"ok": True}))
        return
    payload = json.loads(sys.stdin.buffer.read(65537))
    output = Path(payload["output"])
    try:
        with httpx.Client(timeout=60, follow_redirects=False) as client:
            size = download(payload["url"], output, payload["referer"], payload["agent"], client)
        print(json.dumps({"ok": True, "bytes": size}))
    except Exception:
        output.unlink(missing_ok=True)
        raise


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        code = str(error) if isinstance(error, DownloadError) else (
            "MEDIA_DEPENDENCY_MISSING" if isinstance(error, ImportError) else "MEDIA_DOWNLOAD_FAILED")
        if not isinstance(error, DownloadError) and not isinstance(error, ImportError):
            code = "MEDIA_" + type(error).__name__.upper()
            if "CERTIFICATE_VERIFY_FAILED" in str(error):
                code = "MEDIA_TLS_VERIFY_FAILED"
        # Never expose signed URLs, browser credentials or proxy credentials.
        print(json.dumps({"ok": False, "code": code}))
        sys.exit(1)
