"""Commit product bundles and stream verified video notifications."""
import argparse
import contextlib
import importlib.util
import json
import sys
import time
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import urlparse


class ProductCollectionIncomplete(RuntimeError):
    def __init__(self, period, reason):
        self.period = period
        self.reason = reason
        super().__init__(f"period={period}; {reason}")


def deliver(bundle, outbox, save, incoming=None, outgoing=None):
    incoming = incoming or sys.stdin
    outgoing = outgoing or sys.stdout
    save(outbox, bundle)
    outgoing.write(json.dumps(bundle, ensure_ascii=False) + "\n")
    outgoing.flush()
    line = incoming.readline()
    if not line:
        raise RuntimeError("Database acknowledgement channel closed")
    ack = json.loads(line)
    if ack.get("type") != "ack" or ack.get("productId") != bundle["productId"]:
        raise RuntimeError("Database did not acknowledge this product")


def collect_sequence(products, completed, collect, commit, checkpoint, skipped=None, skip=None,
                     sleep=time.sleep, *, after_commit=None):
    skipped = skipped if skipped is not None else set()
    for product in products:
        pid = str(product["product_id"])
        if pid in completed or pid in skipped:
            continue
        for attempt in range(1, 4):
            try:
                bundle = collect(product)
                break
            except ProductCollectionIncomplete as error:
                print(f"[product-retry] product={pid}; attempt={attempt}/3; {error}", file=sys.stderr, flush=True)
                if attempt == 3:
                    if skip is None:
                        raise
                    skip({"type": "skipped", "productId": pid, "attempts": 3,
                          "timeRange": error.period, "reason": error.reason})
                    skipped.add(pid)
                else:
                    sleep(attempt * 2)
        else:
            continue
        commit(bundle)
        completed.add(pid)
        checkpoint(completed)
        if after_commit is not None:
            after_commit(product, bundle)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--collector-root", required=True)
    parser.add_argument("--config", required=True)
    parser.add_argument("--out-dir", required=True)
    parser.add_argument("--batch-date", required=True)
    parser.add_argument("--cdp-url")
    parser.add_argument("--headless", action="store_true")
    parser.add_argument("--plugin-downloads", action="store_true")
    cli = parser.parse_args()
    if cli.plugin_downloads and (cli.headless or not cli.cdp_url or
                                 urlparse(cli.cdp_url).hostname not in ("localhost", "127.0.0.1", "::1")):
        parser.error("插件下载需要本机专用有界面 Chrome 的调试地址（浏览器已装插件并登录百应）")
    config = json.loads(cli.config)
    industry, subcategory = config["industries"], config["subcategories"]
    if not industry.isdigit() or not subcategory.isdigit():
        raise ValueError("Exactly one industry and second-level category required")
    spec = importlib.util.spec_from_file_location("buyin_source", Path(cli.collector_root) / "buyin_hot_video.py")
    source = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = source
    with contextlib.redirect_stdout(sys.stderr):
        spec.loader.exec_module(source)
    out = Path(cli.out_dir)
    out.mkdir(parents=True, exist_ok=True)
    pending = out / "pending.json"
    completed = set(source.load_json(out / "committed.json") or [])
    skipped = set(source.load_json(out / "skipped.json") or [])
    previous = source.load_json(pending)
    if previous and previous["productId"] not in completed | skipped:
        deliver(previous, pending, source.save_json)
        target = skipped if previous.get("type") == "skipped" else completed
        target.add(previous["productId"])
        source.save_json(out / ("skipped.json" if previous.get("type") == "skipped" else "committed.json"), sorted(target))
    pending.unlink(missing_ok=True)
    args_by_period = {}
    for period in config["timeRanges"]:
        argv = ["--industries", industry, "--subcategories", subcategory,
                "--products", str(config["productsPerTarget"]), "--videos", str(config["videosPerProduct"]),
                "--level", config["creatorLevel"], "--sort", config["sort"],
                "--time-range", period, "--out-dir", str(out / period), "--batch-date", cli.batch_date]
        if cli.cdp_url:
            argv += ["--cdp-url", cli.cdp_url]
        if cli.headless:
            argv += ["--headless"]
        args_by_period[period] = source.parse_args(argv)
    first = next(iter(args_by_period.values()))
    with contextlib.redirect_stdout(sys.stderr), source.sync_playwright() as pw:
        endpoint = cli.cdp_url or source.existing_chrome_endpoint()
        owns_context = not bool(endpoint)
        if endpoint:
            browser = pw.chromium.connect_over_cdp(endpoint)
            context = browser.contexts[0]
            page = context.new_page()
        else:
            # Attached web-login browsers own their profiles outside the source tree.
            source.PROFILE_DIR.mkdir(parents=True, exist_ok=True)
            context = pw.chromium.launch_persistent_context(
                str(source.PROFILE_DIR), channel="chrome", headless=cli.headless,
                viewport=None, slow_mo=60, args=["--disable-popup-blocking", "--start-maximized", "--remote-debugging-port=0"])
            page = context.pages[0] if context.pages else context.new_page()
        downloads = None
        try:
            if cli.plugin_downloads:
                downloads = source.PluginVideoDownloads(browser, out)
                def on_verified(product_id, video_id):
                    print(json.dumps({"type": "plugin-video-ready", "productId": product_id,
                                      "videoId": video_id}), file=sys.__stdout__, flush=True)
                downloads.on_verified = on_verified
            page.goto(source.HOT_VIDEO_URL.format(industry=industry, level=first.level,
                      time_range=first.time_range, sort=first.sort, page_id=first.page_id),
                      wait_until="domcontentloaded", timeout=60000)
            if not source.wait_for_login(page, timeout_s=120):
                raise RuntimeError("Buyin login required")
            source.load_category_catalog(page, first, out)
            for args in args_by_period.values():
                if source.collection_targets(args) != [(int(industry), int(subcategory))]:
                    raise RuntimeError("Category selection changed; refusing broader collection")
            index = source.load_json(out / "index.json")
            if index is None:
                index = {}
                for period, args in args_by_period.items():
                    products = source.collect_products(page, int(industry), args, int(subcategory))
                    if len(products) < args.products and not getattr(products, "collection", {}).get("source_exhausted"):
                        raise RuntimeError("Product list incomplete; stopped without expanding category")
                    index[period] = list(products)
                source.save_json(out / "index.json", index)
            selected = {}
            for products in index.values():
                for product in products:
                    selected.setdefault(str(product["product_id"]), product)
            selected = list(selected.values())[:config["productsPerTarget"]]

            def collect(product):
                periods = []
                for period, args in args_by_period.items():
                    current = next((p for p in index[period] if p["product_id"] == product["product_id"]), None)
                    if current is None:
                        current = {**product, "page_views": None, "likes": None, "gmv_range": None}
                    # The ranking is already saved. Reuse this tab for every detail and retry.
                    detail = source.fetch_product(context, current, args, page=page)
                    if not source.detail_complete(detail, args.videos):
                        incomplete = detail if isinstance(detail, dict) else {}
                        info = incomplete.get("info") or {}
                        count = len({str(v.get("content_id")) for v in incomplete.get("videos") or []
                                     if isinstance(v, dict) and v.get("content_id")})
                        missing = not any(info.get(k) is not None for k in ("sales", "sales_amount", "price")) and not info.get("daily_series")
                        raise ProductCollectionIncomplete(period, "product metrics missing" if missing else
                                                         f"video metadata incomplete: valid={count}, target={args.videos}")
                    details = {current["promotion_id"]: detail}
                    rows = source.build_product_rows([current], details, False)
                    meta = detail.get("collection") or {}
                    rows[0]["平台视频总数"] = meta.get("total_videos")
                    rows[0]["已采视频数"] = min(args.videos, len(detail.get("videos") or []))
                    rows[0]["视频采集状态"] = "达到目标" if rows[0]["已采视频数"] >= args.videos else "平台视频已采完"
                    detail["videos"] = (detail.get("videos") or [])[:args.videos]
                    videos = source.build_video_rows([current], details)
                    stringify = lambda row: {k: "" if v is None else str(v) for k, v in row.items()}
                    periods.append({"timeRange": period, "product": stringify(rows[0]),
                                    "videos": [stringify(v) for v in videos],
                                    "sourceExhausted": meta.get("source_exhausted") is True,
                                    "totalVideos": meta.get("total_videos")})
                return {"type": "product", "productId": str(product["product_id"]), "periods": periods}

            def commit(bundle):
                deliver(bundle, pending, source.save_json, outgoing=sys.__stdout__)

            def checkpoint(ids):
                source.save_json(out / "committed.json", sorted(ids))
                pending.unlink(missing_ok=True)

            def skip(bundle):
                deliver(bundle, pending, source.save_json, outgoing=sys.__stdout__)
                source.save_json(out / "skipped.json", sorted(skipped | {bundle["productId"]}))
                pending.unlink(missing_ok=True)

            def download_missing(product, wanted_by_period, *, repair=False):
                for period, args in args_by_period.items():
                    missing = {vid for vid in wanted_by_period.get(period, ()) if not downloads.verified_file_exists(
                        downloads.verified / f"{vid}.mp4")}
                    if not missing:
                        continue
                    current = next((p for p in index[period] if p["product_id"] == product["product_id"]), product)
                    source.fetch_product(context, current,
                        SimpleNamespace(**vars(args), plugin_downloads=downloads,
                                         repair_video_ids=missing, repair_all_pages=repair), page=page)

            def download_after_commit(product, bundle):
                wanted_by_period = {period["timeRange"]: {video["视频ID"] for video in period["videos"]
                                    if video.get("视频ID")} for period in bundle["periods"]}
                wanted = set().union(*wanted_by_period.values())
                for vid in sorted(wanted):
                    if downloads.verified_file_exists(downloads.verified / f"{vid}.mp4"):
                        downloads.on_verified(bundle["productId"], vid)
                download_missing(product, wanted_by_period)

            collect_sequence(selected, completed, collect, commit, checkpoint, skipped, skip,
                             after_commit=download_after_commit if downloads is not None else None)
            if downloads is not None:
                print(json.dumps({"type": "plugin-repair-plan"}), file=sys.__stdout__, flush=True)
                plan = json.loads(sys.stdin.readline())
                if plan.get("type") != "plugin-repair-plan":
                    raise RuntimeError("Invalid plugin repair plan")
                for product in selected:
                    pid = str(product["product_id"])
                    if pid in completed and plan["products"].get(pid):
                        wanted = set(plan["products"][pid])
                        download_missing(product, dict.fromkeys(args_by_period, wanted), repair=True)
        finally:
            if downloads is not None:
                try:
                    downloads.close()
                except source.PWError:
                    pass  # A disconnected Chrome has no remaining session to restore.
            if owns_context:
                context.close()
            else:
                page.close()
    print(json.dumps({"type": "done", "products": len(completed), "skipped": len(skipped)}), flush=True)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print(str(exc), file=sys.stderr, flush=True)
        sys.exit(2)
