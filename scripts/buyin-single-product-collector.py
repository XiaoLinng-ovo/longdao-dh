"""Commit product bundles and stream verified video notifications."""
import argparse
import contextlib
import importlib.util
import json
import os
import sys
import time
from pathlib import Path
from datetime import datetime
from types import SimpleNamespace
from urllib.parse import urlparse

_SCRIPT_DIR = Path(__file__).resolve().parent
if str(_SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPT_DIR))
from buyin_memory import describe_memory, require_collector_memory


def configure_playwright_node_options():
    options = os.environ.get('NODE_OPTIONS', '').strip()
    if 'max-old-space-size' not in options:
        os.environ['NODE_OPTIONS'] = (options + ' --max-old-space-size=512').strip()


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
    if (ack.get("type") != "ack" or ack.get("productId") != bundle["productId"]
            or (bundle.get("rankingPeriod") is not None and ack.get("rankingPeriod") != bundle["rankingPeriod"])):
        raise RuntimeError("Database did not acknowledge this product")


def selection_key(product_id, period=None):
    return f"{period}:{product_id}" if period is not None else str(product_id)


def select_ranked_products(index, limit, independent):
    if independent:
        return [{**product, "rankingPeriod": period} for period, products in index.items()
                for product in products[:limit]]
    selected = {}
    for products in index.values():
        for product in products:
            selected.setdefault(str(product["product_id"]), product)
    return list(selected.values())[:limit]


def collect_sequence(products, completed, collect, commit, checkpoint, skipped=None, skip=None,
                     sleep=time.sleep, *, after_commit=None):
    skipped = skipped if skipped is not None else set()
    for product in products:
        pid = str(product["product_id"])
        period = product.get("rankingPeriod")
        key = selection_key(pid, period)
        if key in completed or key in skipped:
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
                          "timeRange": error.period, "reason": error.reason,
                          **({"rankingPeriod": period} if period is not None else {})})
                    skipped.add(key)
                else:
                    sleep(attempt * 2)
        else:
            continue
        commit(bundle)
        completed.add(key)
        checkpoint(completed)
        if after_commit is not None:
            after_commit(product, bundle)


def ranking_page_key(snapshot):
    return (snapshot['page'], snapshot['has_more'], snapshot['video_ids'],
            [(p['product_id'], p['promotion_id']) for p in snapshot['products']])


def collect_ranking_index(source, page, out, industry, subcategory, args_by_period):
    frozen_path = out / 'index.json'
    frozen = source.load_json(frozen_path)
    if isinstance(frozen, dict) and all(isinstance(frozen.get(p), list) for p in args_by_period):
        # Older runs may have already committed details against this index.
        return {p: frozen[p] for p in args_by_period}

    index = {}
    for period, args in args_by_period.items():
        path = out / 'ranking' / f'{period}.json'
        query = {'industry': str(industry), 'subcategory': str(subcategory), 'period': period,
                 'level': str(args.level), 'sort': str(args.sort), 'date': args.batch_date,
                 'target': args.products}
        prior = source.load_json(path) or {}
        if prior.get('version') != 1 or prior.get('query') != query:
            prior = {}
        saved = prior.get('products')
        prior_meta = prior.get('collection') or {}
        if (prior_meta.get('status') == 'complete' and prior_meta.get('validated')
                and isinstance(saved, list) and (len(saved) >= args.products or prior_meta.get('source_exhausted'))):
            index[period] = saved
            print(f'[ranking] period={period}; reused completed index; products={len(saved)}', file=sys.stderr, flush=True)
            continue

        current_meta = {}
        replayed = 0
        previous_pages = prior_meta.get('page_snapshots') or []

        def persist(products, meta):
            source.save_json(path, {'version': 1, 'query': query, 'products': list(products)[:args.products],
                                    'collection': meta})

        def checkpoint(products, meta):
            nonlocal current_meta, replayed, previous_pages
            pages = meta['page_snapshots']
            if previous_pages:
                while replayed < min(len(pages), len(previous_pages)):
                    if ranking_page_key(pages[replayed]) != ranking_page_key(previous_pages[replayed]):
                        print(f'[ranking] period={period}; page={pages[replayed]["page"]}; ranking changed; rebuilt from current session',
                              file=sys.stderr, flush=True)
                        previous_pages = []
                        break
                    replayed += 1
                if previous_pages and (replayed == len(previous_pages) or meta['status'] == 'complete'):
                    print(f'[ranking] period={period}; verified {replayed} saved pages against current session',
                          file=sys.stderr, flush=True)
                    previous_pages = []
            current_meta = meta
            # Only a successfully returned collection may be reused as complete.
            persist(products, {**meta, 'status': 'in_progress' if meta['status'] == 'complete' else meta['status']})

        products = source.collect_products(page, industry, args, subcategory, checkpoint=checkpoint)
        if (current_meta.get('status') != 'complete' or not current_meta.get('validated')
                or (len(products) < args.products and not current_meta.get('source_exhausted'))):
            raise RuntimeError(f"Product list incomplete: period={period}; collected={len(products)}; "
                               f"pages={current_meta.get('pages')}; "
                               f"reason={current_meta.get('incomplete_reason') or '下一页未完成'}")
        persist(products, current_meta)
        index[period] = list(products)
    source.save_json(frozen_path, index)
    return index


def main():
    configure_playwright_node_options()
    memory = require_collector_memory()
    print(f'[资源] {describe_memory(memory)}', file=sys.stderr, flush=True)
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
    global _RISK_OUT_DIR
    out = Path(cli.out_dir)
    out.mkdir(parents=True, exist_ok=True)
    _RISK_OUT_DIR = out
    cooldown = source.active_risk_cooldown(out)
    if cooldown:
        raise RuntimeError(f"BUYIN_RISK_COOLDOWN: {cooldown.get('reason')}；重试时间 {cooldown.get('retryAt')}")
    pending = out / "pending.json"
    completed = set(source.load_json(out / "committed.json") or [])
    skipped = set(source.load_json(out / "skipped.json") or [])
    previous = source.load_json(pending)
    previous_key = selection_key(previous["productId"], previous.get("rankingPeriod")) if previous else None
    if previous and previous_key not in completed | skipped:
        deliver(previous, pending, source.save_json)
        target = skipped if previous.get("type") == "skipped" else completed
        target.add(previous_key)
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
            if cli.plugin_downloads:
                try:
                    closed = source.close_stale_collector_pages(context)
                    if closed:
                        print(f'[浏览器] 已清理 {closed} 个上次异常中断遗留的采集页', file=sys.stderr, flush=True)
                except Exception:
                    pass
            page = context.new_page()
        else:
            # Attached web-login browsers own their profiles outside the source tree.
            source.PROFILE_DIR.mkdir(parents=True, exist_ok=True)
            context = pw.chromium.launch_persistent_context(
                str(source.PROFILE_DIR), channel="chrome", headless=cli.headless,
                viewport=None, slow_mo=60, args=["--disable-popup-blocking", "--disable-dev-shm-usage", "--disable-gpu", "--disable-software-rasterizer", "--start-maximized", "--remote-debugging-port=0"])
            page = context.pages[0] if context.pages else context.new_page()
        downloads = None
        detail_sessions = {}

        def close_detail_sessions():
            for detail_page, _, _, _ in detail_sessions.values():
                if detail_page is not page:
                    detail_page.close()
            detail_sessions.clear()

        try:
            verified_pending = set()
            verified_sent = set()
            if cli.plugin_downloads:
                downloads = source.PluginVideoDownloads(browser, out)
                def on_verified(product_id, video_id):
                    # A product is committed a moment after its files are downloaded.
                    # Buffer the receipt until commit succeeds so the server can resolve
                    # the source row instead of racing product delivery.
                    verified_pending.add((str(product_id), str(video_id)))
                downloads.on_verified = on_verified
            def flush_verified(product_id=None):
                for pid, video_id in sorted(verified_pending):
                    if product_id is not None and pid != str(product_id):
                        continue
                    key = (pid, video_id)
                    if key in verified_sent:
                        continue
                    verified_sent.add(key)
                    print(json.dumps({"type": "plugin-video-ready", "productId": pid,
                                      "videoId": video_id}), file=sys.__stdout__, flush=True)
                    verified_pending.discard(key)

            source.load_category_catalog(page, first, out, industry_id=industry)
            for args in args_by_period.values():
                if source.collection_targets(args) != [(int(industry), int(subcategory))]:
                    raise RuntimeError("Category selection changed; refusing broader collection")
            index = collect_ranking_index(source, page, out, int(industry), int(subcategory), args_by_period)
            selected = select_ranked_products(index, config["productsPerTarget"],
                                              config.get("deliveryMode") == "per-ranking-product-v2")

            def product_periods(product):
                period = product.get("rankingPeriod")
                return {period: args_by_period[period]} if period is not None else args_by_period

            def collect(product):
                close_detail_sessions()
                periods = []
                for period, args in product_periods(product).items():
                    current = product if "rankingPeriod" in product else next((p for p in index[period] if p["product_id"] == product["product_id"]), None)
                    if current is None:
                        current = {**product, "page_views": None, "likes": None, "gmv_range": None}
                    promotion = str(current["promotion_id"])
                    if downloads is None:
                        detail = source.fetch_product(context, current, args, page=page)
                    else:
                        # 统计窗口与排序现在会驱动详情页视频列表，因此每个周期都要单独取详情。
                        session = (promotion, period)
                        detail_page = context.new_page() if detail_sessions else page
                        snapshot = {}
                        detail_sessions[session] = (detail_page, args, snapshot, None)
                        detail = source.fetch_product(context, current,
                            SimpleNamespace(**vars(args), video_page_snapshot=snapshot,
                                            plugin_downloads=downloads), page=detail_page)
                        detail_sessions[session] = (detail_page, args, snapshot, detail.copy())
                    if not source.detail_complete(detail, args.videos):
                        incomplete = detail if isinstance(detail, dict) else {}
                        info = incomplete.get("info") or {}
                        count = len({str(v.get("content_id")) for v in incomplete.get("videos") or []
                                     if isinstance(v, dict) and v.get("content_id")})
                        missing = not any(info.get(k) is not None for k in ("sales", "sales_amount", "price")) and not info.get("daily_series")
                        if not missing:
                            meta = incomplete.get("collection") or {}
                            print(f'[detail] period={period}; product={current["product_id"]}; count={count}; '
                                  f'target={args.videos}; total={meta.get("total_videos")}; '
                                  f'exhausted={meta.get("source_exhausted")}; '
                                  f'reason={meta.get("incomplete_reason") or "-"}', file=sys.stderr, flush=True)
                        raise ProductCollectionIncomplete(period, "product metrics missing" if missing else
                                                         f"video metadata incomplete: valid={count}, target={args.videos}")
                    details = {current["promotion_id"]: detail}
                    rows = source.build_product_rows([current], details, False)
                    meta = detail.get("collection") or {}
                    rows[0]["平台视频总数"] = meta.get("total_videos")
                    rows[0]["已采视频数"] = min(args.videos, len(detail.get("videos") or []))
                    rows[0]["视频采集状态"] = "达到目标" if rows[0]["已采视频数"] >= args.videos else "平台视频已采完"
                    if rows[0]["已采视频数"] < args.videos:
                        print(f'[detail] period={period}; product={current["product_id"]}; '
                              f'平台该窗口只有 {rows[0]["已采视频数"]} 条视频（目标 {args.videos}），按实际数量交付',
                              file=sys.stderr, flush=True)
                    detail["videos"] = (detail.get("videos") or [])[:args.videos]
                    videos = source.build_video_rows([current], details)
                    stringify = lambda row: {k: "" if v is None else str(v) for k, v in row.items()}
                    periods.append({"timeRange": period, "product": stringify(rows[0]),
                                    "videos": [stringify(v) for v in videos],
                                    "sourceExhausted": meta.get("source_exhausted") is True,
                                    "totalVideos": meta.get("total_videos")})
                return {"type": "product", "productId": str(product["product_id"]), "periods": periods,
                        **({"rankingPeriod": product["rankingPeriod"]} if "rankingPeriod" in product else {})}

            def commit(bundle):
                deliver(bundle, pending, source.save_json, outgoing=sys.__stdout__)

            def checkpoint(ids):
                source.save_json(out / "committed.json", sorted(ids))
                pending.unlink(missing_ok=True)

            def skip(bundle):
                deliver(bundle, pending, source.save_json, outgoing=sys.__stdout__)
                source.save_json(out / "skipped.json", sorted(skipped | {selection_key(bundle["productId"], bundle.get("rankingPeriod"))}))
                pending.unlink(missing_ok=True)

            def download_missing(product, wanted):
                visited_details = set()
                for period, args in product_periods(product).items():
                    missing = {vid for vid in wanted if not downloads.verified_file_exists(
                        downloads.verified / f"{vid}.mp4")}
                    if not missing:
                        return
                    current = next((p for p in index[period] if p["product_id"] == product["product_id"]), product)
                    promotion_id = str(current["promotion_id"])
                    session = (promotion_id, period)
                    if session in visited_details:
                        continue
                    visited_details.add(session)
                    source.fetch_product(context, current,
                        SimpleNamespace(**vars(args), plugin_downloads=downloads,
                                         repair_video_ids=missing), page=page)

            def download_after_commit(_product, bundle):
                # The server has now persisted this product and its source rows.
                flush_verified(bundle["productId"])
                try:
                    wanted = {video["视频ID"] for period in bundle["periods"] for video in period["videos"]
                              if video.get("视频ID")}
                    existing = {vid for vid in wanted if downloads.verified_file_exists(downloads.verified / f"{vid}.mp4")}
                    for vid in sorted(existing):
                        on_verified(bundle["productId"], vid)
                    missing = wanted - existing
                    for detail_page, args, snapshot, _ in detail_sessions.values():
                        if not missing:
                            break
                        if len(detail_sessions) > 1:
                            detail_page.bring_to_front()
                        source.download_current_detail(detail_page, args, snapshot, downloads, missing)
                        missing = {vid for vid in missing if not downloads.verified_file_exists(downloads.verified / f"{vid}.mp4")}
                        # The extension can expose a card button while its download pipeline
                        # produces no Chrome download event. Use the card's own MP4 URL as a
                        # verified fallback before reporting the item as missing.
                        entries = {}
                        for items in (snapshot.get("pages") or {}).values():
                            for entry in items:
                                entries.setdefault(str(entry.get("content_id") or ""), entry)
                        for vid in sorted(missing):
                            entry = entries.get(vid)
                            if not entry:
                                continue
                            title = str(entry.get("content_title") or "").strip()
                            try:
                                card = downloads.card_for_video(detail_page, vid, title)
                                if card.count() != 1:
                                    raise ValueError("无法唯一定位视频卡片")
                                downloads.native_download(detail_page, card, vid,
                                                          downloads.verified / f"{vid}.mp4")
                            except Exception as error:
                                print(f"[native] {vid}: {error}", file=sys.stderr, flush=True)
                                continue
                            if downloads.verified_file_exists(downloads.verified / f"{vid}.mp4"):
                                on_verified(bundle["productId"], vid)
                        missing = {vid for vid in missing if not downloads.verified_file_exists(downloads.verified / f"{vid}.mp4")}
                finally:
                    close_detail_sessions()

            # A resumed task may have committed metadata before the browser was stopped.
            # Only those older products may need to be opened for download repair.
            previously_committed = completed.copy()
            collect_sequence(selected, completed, collect, commit, checkpoint, skipped, skip,
                             after_commit=download_after_commit if downloads is not None else None)
            flush_verified()
            if downloads is not None:
                print(json.dumps({"type": "plugin-repair-plan"}), file=sys.__stdout__, flush=True)
                plan = json.loads(sys.stdin.readline())
                if plan.get("type") != "plugin-repair-plan":
                    raise RuntimeError("Invalid plugin repair plan")
                for product in selected:
                    pid = str(product["product_id"])
                    if selection_key(pid, product.get("rankingPeriod")) in previously_committed and plan["products"].get(pid):
                        download_missing(product, set(plan["products"][pid]))
        finally:
            close_detail_sessions()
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


_RISK_OUT_DIR = None


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        message = str(exc)
        if 'Connection closed while reading from the driver' in message or 'Playwright connection closed' in message or 'Target page, context or browser has been closed' in message:
            print('BUYIN_COLLECTOR_BROWSER_DRIVER_LOST: Playwright 浏览器驱动已异常退出，常见原因是运行环境内存不足。请增加 Docker/服务器可用内存后重试。', file=sys.stderr, flush=True)
        if _RISK_OUT_DIR is not None and ("RiskControl" in type(exc).__name__ or any(
                marker in message for marker in ("环境存在风险", "请稍后重试", "安全验证", "操作过于频繁"))):
            source = sys.modules.get("buyin_source")
            if source is not None:
                source.start_risk_cooldown(Path(_RISK_OUT_DIR), message, 30 * 60)
        print(message, file=sys.stderr, flush=True)
        sys.exit(2)
