"""Offline source fixture for the real per-product adapter/protocol."""
import argparse
import json
import os
import sys
import time
from contextlib import nullcontext
from pathlib import Path

PROFILE_DIR = Path(__file__).parent / ".chrome-profile"
HOT_VIDEO_URL = "https://example.invalid/{industry}/{level}/{time_range}/{sort}/{page_id}"

def load_json(path):
    return json.loads(path.read_text(encoding="utf8")) if path.exists() else None

def save_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data), encoding="utf8")
    tmp.replace(path)

def parse_args(argv):
    parser = argparse.ArgumentParser()
    for name in ["industries", "subcategories", "products", "videos", "level", "sort", "time-range", "out-dir", "batch-date", "cdp-url"]:
        parser.add_argument("--" + name)
    parser.add_argument("--headless", action="store_true")
    args = parser.parse_args(argv)
    args.products, args.videos = int(args.products), int(args.videos)
    args.page_id = "1"
    return args

class Browser:
    def __init__(self):
        self.chromium = self
        self.pages = [self]
    def launch_persistent_context(self, *args, **kwargs): return self
    def connect_over_cdp(self, endpoint):
        if os.environ.get('BUYIN_FIXTURE_CDP_FAILURE') == '1':
            raise RuntimeError('fixture browser disconnected')
        self.endpoint = endpoint
        self.contexts = [self]
        return self
    def new_page(self): return self
    def goto(self, *args, **kwargs): pass
    def close(self): pass

def sync_playwright(): return nullcontext(Browser())
def existing_chrome_endpoint(): return None
def wait_for_login(*args, **kwargs): return os.environ.get('BUYIN_FIXTURE_LOGIN_EXPIRED') != '1'
def load_category_catalog(page, args, out, industry_id=4):
    if not wait_for_login(page):
        raise RuntimeError("Buyin login required")
def collection_targets(args): return [(int(args.industries), int(args.subcategories))]

def collect_products(page, industry, args, subcategory, checkpoint=None):
    count = 0 if args.time_range in os.environ.get('BUYIN_FIXTURE_EMPTY_PERIODS', '').split(',') else args.products
    products = [{"product_id": str(index), "promotion_id": str(index), "name": "Product " + str(index)} for index in range(1, count + 1)]
    if checkpoint:
        checkpoint(products, {"validated": True, "status": "complete", "source_exhausted": True, "pages": [1],
                              "page_snapshots": [{"page": 1, "has_more": False, "video_ids": [], "products": products}]})
    return products

def fetch_product(context, product, args, page=None):
    if page is not context:
        raise RuntimeError('Batch collector must reuse its page')
    out = Path(args.out_dir).parent
    if getattr(context, 'endpoint', None):
        (out / 'browser-endpoint.txt').write_text(context.endpoint, encoding='utf8')
    if hasattr(args, 'repair_video_ids'):
        download_current_detail(page, args, {'product': product}, args.plugin_downloads, args.repair_video_ids)
        return {}
    if (out / 'repair-attempts-only').exists():
        raise RuntimeError('Already committed product was collected again')
    if product["product_id"] == "2" and (out / "hold-second").exists():
        print('[plugin-check] stage=preview-error reason=fixture; url=https://example.invalid/?token=not-for-logs',
              file=sys.stderr, flush=True)
        (out / "second-started").touch()
        limit = time.monotonic() + 10
        while not (out / "allow-second").exists():
            if time.monotonic() > limit: raise RuntimeError("test fixture wait timed out")
            time.sleep(0.05)
    ids = load_json(out / 'video-ids.json') or (['7690847101840456063', '7690847101840456064'] if (out / 'two-videos').exists() else ['7690847101840456063'])
    detail = {"info": {"price": 19}, "videos": [{"content_id": video_id} for video_id in ids], "collection": {"source_exhausted": True, "total_videos": len(ids)}, "incomplete_first": product['product_id'] == '1', "broken": (out / 'fail-first').exists() and product['product_id'] == '1'}
    if hasattr(args, 'video_page_snapshot'):
        args.video_page_snapshot.update(product=product)
    downloads = getattr(args, 'plugin_downloads', None)
    sample = out / 'sample.mp4'
    if downloads is not None and sample.is_file():
        video_id = '7690847101840456063'
        (downloads.verified / f'{video_id}.mp4').write_bytes(sample.read_bytes())
        if downloads.on_verified is not None:
            downloads.on_verified(product['product_id'], video_id)
    return detail

def download_current_detail(page, args, snapshot, downloads, wanted):
    out = Path(args.out_dir).parent
    product_id = snapshot['product']['product_id']
    committed = load_json(out / 'committed.json') or []
    if product_id not in committed:
        raise RuntimeError('Download began before metadata acknowledgement')
    with (out / 'repair-attempts.jsonl').open('a', encoding='utf8') as evidence:
        evidence.write(json.dumps({'productId': product_id, 'ids': sorted(wanted)}) + '\n')
    for index, video_id in enumerate(sorted(wanted)):
        statuses = load_json(out / 'plugin-failures.json') or {}
        if video_id in statuses:
            downloads.on_failure(product_id, video_id, statuses[video_id],
                                 {'readyState': 0, 'source': 'https://example.invalid/?token=not-for-logs'})
        fixture = out / f'sample-{video_id}.mp4'
        if not fixture.is_file():
            fixture = out / 'sample.mp4'
        if not fixture.is_file():
            continue
        if index == 1 and (out / 'hold-second-download').exists():
            (out / 'second-download-waiting').touch()
            limit = time.monotonic() + 15
            while not (out / 'allow-second-download').exists():
                if time.monotonic() > limit: raise RuntimeError('test fixture download wait timed out')
                time.sleep(0.05)
        (downloads.verified / f'{video_id}.mp4').write_bytes(fixture.read_bytes())
        downloads.on_verified(product_id, video_id)
        downloads.on_verified(product_id, video_id)
        if index == 1:
            (out / 'second-download-verified').touch()

class PluginVideoDownloads:
    def __init__(self, browser, out, *, plugin_extension_id):
        self.verified = out / 'plugin-videos'
        self.verified.mkdir(exist_ok=True)
        self.on_verified = None

    def verified_file_exists(self, path): return path.is_file()
    def close(self): pass

def detail_complete(detail, target):
    return not (os.environ.get('BUYIN_FIXTURE_INCOMPLETE_FIRST') == '1' and detail.get('incomplete_first'))

def build_product_rows(products, details, display):
    return [{"商品ID": p["product_id"], "商品标题": p["name"], "行业类目": "服装", "一级类目ID": "4", "二级类目": "服装", "二级类目ID": "1000003282", "详情状态": "OK", "价格": "19", "销量": "100"} for p in products]

def build_video_rows(products, details):
    if any(details[p['promotion_id']].get('broken') for p in products):
        return [{"商品ID": p['product_id'], "视频ID": "7690847101840456063", "一级类目ID": "4", "二级类目ID": "1000003282"} for p in products]
    return [{"商品ID": p["product_id"], "视频ID": v['content_id'], "行业类目": "服装", "一级类目ID": "4", "二级类目": "服装", "二级类目ID": "1000003282", "发布时间": "2026-11-01 10:00:00", "播放量": "100", "视频时长(秒)": "10"} for p in products for v in details[p['promotion_id']]['videos']]
