import base64
import json
import os
import runpy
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


def located_card(x=0, y=0):
    card = MagicMock()
    card.count.return_value = 1
    card.bounding_box.return_value = {"x": x, "y": y, "width": 100, "height": 150}
    return card


def preview_fixture(video_id):
    frames = tuple(bytes([value]) * app.PluginVideoDownloads.preview_frame_bytes for value in (0, 64, 128))
    return app.PreviewEvidence(video_id, "fixture", 5.0, (0.8, 2.35, 3.9), frames)


class PluginSelectionTests(unittest.TestCase):
    def test_shared_detail_page_removes_listener_without_closing(self):
        context, page = MagicMock(), MagicMock()
        args = SimpleNamespace(videos=20)
        with patch.object(app, 'check_risk'), patch.object(app, 'human_delay'), patch.object(
                app, 'wait_for_text'), patch.object(app, 'click_tab_with_retry', return_value=False), patch.object(
                app, 'read_detail_header', return_value={}), patch.object(app, 'collect_video_pages', return_value={}):
            for product_id in ('1', '2'):
                app.fetch_product(context, {'product_id': product_id, 'promotion_id': product_id}, args, page=page)
        context.new_page.assert_not_called()
        page.close.assert_not_called()
        self.assertEqual(page.goto.call_count, 2)
        self.assertEqual(page.remove_listener.call_args_list, page.on.call_args_list)

    def test_snapshot_exposes_only_the_current_first_video_page(self):
        context, page = MagicMock(), MagicMock()
        response = MagicMock(url=app.DETAIL_API)
        response.request.post_data_json = {"biz_id": PRODUCT["promotion_id"], "dynamic_params": {
            "sale_content_data_params": {"content_type": "video", "page_no": 1}}}
        response.json.return_value = payload([item(FIRST), item(SECOND)])
        page.on.side_effect = lambda _event, callback: callback(response)
        snapshot = {}
        args = SimpleNamespace(videos=2, video_page_snapshot=snapshot, level="3", time_range="4", sort="2")
        with patch.object(app, 'check_risk'), patch.object(app, 'wait_for_text'), patch.object(
                app, 'click_tab_with_retry', return_value=False), patch.object(app, 'read_detail_header', return_value={}):
            app.fetch_product(context, PRODUCT, args, page=page)
        self.assertEqual(snapshot["product"], PRODUCT)
        self.assertEqual(snapshot["pages"], {1: [item(FIRST), item(SECOND)]})
        self.assertEqual(snapshot["current"], 1)
        self.assertEqual(snapshot["url"], page.url)
        self.assertEqual(page.goto.call_count, 1)

    def test_changed_page_response_does_not_click_or_reopen_the_detail(self):
        first, second = [item(FIRST), item(SECOND)], [item(THIRD)]
        snapshot = {"product": PRODUCT, "pages": {1: first, 2: second}, "current": 2,
                    "url": app.DETAIL_URL.format(pid=PRODUCT["promotion_id"]), "document": 100}
        page = MagicMock(url=snapshot["url"])
        page.evaluate.return_value = 100
        page.on.side_effect = lambda _event, callback: setattr(page, "response_listener", callback)
        previous = MagicMock()
        previous.get_attribute.return_value = ""
        previous.locator.return_value.count.return_value = 0
        response = MagicMock(url=app.DETAIL_API)
        response.request.post_data_json = {"biz_id": PRODUCT["promotion_id"], "dynamic_params": {
            "sale_content_data_params": {"content_type": "video", "page_no": 1}}}
        response.json.return_value = payload([item(THIRD)])
        previous.click.side_effect = lambda **_: page.response_listener(response)
        downloads = MagicMock()
        with patch.object(app, "check_risk"), patch.object(app, "human_delay"), patch.object(
                app, "video_page_button", return_value=previous) as pager:
            app.download_current_detail(page, SimpleNamespace(video_page_timeout=1), snapshot, downloads,
                                        {FIRST, SECOND, THIRD})
        pager.assert_called_once_with(page, "prev")
        downloads.download_page.assert_not_called()
        downloads.report_failure.assert_any_call(PRODUCT['product_id'], FIRST, 'detail-page-content-changed', pageNumber=1)
        self.assertEqual(downloads.report_failure.call_count, 3)
        page.goto.assert_not_called()
        page.reload.assert_not_called()
        self.assertEqual(page.on.call_count, 1)
        self.assertEqual(page.remove_listener.call_args, page.on.call_args)

    def test_cross_frame_id_download_continues_after_timeout_and_rejects_late_guid(self):
        with tempfile.TemporaryDirectory() as tmp:
            downloads = app.PluginVideoDownloads(MagicMock(), Path(tmp), timeout=0.01)
            page = MagicMock(url='https://example.test/detail')
            page.context.new_cdp_session.return_value.send.return_value = {'frameTree': {'frame': {'id': 'main'}}}
            target = downloads.verified / f'{SECOND}.mp4'
            old_guid = '00000000-0000-0000-0000-000000000001'
            new_guid = '00000000-0000-0000-0000-000000000002'
            with patch.object(app, 'check_risk'), patch.object(app, 'log') as log, \
                    patch.object(downloads, 'verify_downloaded_video') as verify:
                with self.assertRaisesRegex(ValueError, 'download-incomplete'):
                    downloads.capture_download(page, FIRST, target, lambda: downloads.on_download_start({
                        'guid': old_guid, 'frameId': 'main', 'suggestedFilename': 'download.mp4'}), preview_fixture(FIRST))
                messages = '\n'.join(call.args[0] for call in log.call_args_list)
                self.assertIn('stage=cdp-start association=generic-mp4', messages)
                self.assertIn('stage=download-error reason=download-incomplete candidates=1 completed=0 files=0', messages)
                downloads.timeout = 1.5

                def activate():
                    (downloads.inbox / old_guid).write_bytes(b'late first video')
                    downloads.on_download_progress({'guid': old_guid, 'state': 'completed', 'receivedBytes': 16})
                    (downloads.inbox / new_guid).write_bytes(b'second video')
                    downloads.on_download_start({'guid': new_guid, 'frameId': 'extension',
                                                'suggestedFilename': f'{SECOND}_title.mp4'})
                    downloads.on_download_progress({'guid': new_guid, 'state': 'completed', 'receivedBytes': 12})

                sample = preview_fixture(SECOND)
                downloads.capture_download(page, SECOND, target, activate, sample)
                verify.assert_called_once_with(downloads.inbox / new_guid, sample)
            self.assertEqual(target.read_bytes(), b'second video')
            self.assertTrue((downloads.inbox / old_guid).exists())
            self.assertEqual(downloads.session.on.call_count, 2)

    def test_media_launch_error_is_logged_without_exposing_paths(self):
        with (
            patch.object(app.subprocess, 'run', side_effect=FileNotFoundError(2, 'missing', '/private/tool')),
            patch.object(app, 'log') as log,
        ):
            with self.assertRaises(FileNotFoundError):
                app.PluginVideoDownloads.media_command('ffprobe', ['-version'])
        self.assertEqual(log.call_count, 1)
        self.assertIn('tool=ffprobe reason=launch-error errno=2', log.call_args.args[0])
        self.assertNotIn('/private/tool', log.call_args.args[0])

    def test_cross_frame_generic_download_requires_matching_completed_event_and_preview(self):
        guid = '11000000-0000-0000-0000-000000000001'
        other_guid = '11000000-0000-0000-0000-000000000002'
        for outcome, expected in (
            ('match', None),
            ('wrong-preview', 'verify-frame-mismatch'),
            ('no-preview', 'download-preview-evidence-invalid'),
            ('no-event', 'download-event-missing'),
            ('in-progress', 'download-incomplete'),
            ('wrong-size', 'download-file-size-mismatch'),
            ('wrong-guid', 'download-multiple-candidates'),
            ('multiple', 'download-multiple-candidates'),
            ('late-other', 'download-multiple-candidates'),
            ('file-changed', 'download-evidence-changed'),
        ):
            with self.subTest(outcome=outcome), tempfile.TemporaryDirectory() as tmp:
                downloads = app.PluginVideoDownloads(MagicMock(), Path(tmp), timeout=1 if outcome in {
                    'match', 'wrong-preview', 'late-other', 'file-changed'} else 0.04)
                page = MagicMock(url='https://example.test/detail')
                page.context.new_cdp_session.return_value.send.return_value = {'frameTree': {'frame': {'id': 'main'}}}
                page.wait_for_timeout.side_effect = lambda ms: time.sleep(min(ms / 1000, 0.01))
                target = downloads.verified / f'{FIRST}.mp4'
                path = downloads.inbox / (other_guid if outcome == 'wrong-guid' else guid)
                sample = b'fixture'

                def activate():
                    path.write_bytes(sample)
                    if outcome == 'no-event':
                        return
                    downloads.on_download_start({'guid': guid, 'frameId': 'extension', 'suggestedFilename': 'download.mp4'})
                    if outcome == 'multiple':
                        downloads.on_download_start({'guid': other_guid, 'frameId': 'extension', 'suggestedFilename': 'download.mp4'})
                    downloads.on_download_progress({'guid': guid, 'state': 'inProgress' if outcome == 'in-progress' else 'completed',
                                                    'receivedBytes': len(sample) + (outcome == 'wrong-size')})

                def verify(_, _evidence):
                    if outcome == 'late-other':
                        downloads.on_download_start({'guid': other_guid, 'frameId': 'unrelated', 'suggestedFilename': 'other.mp4'})
                    if outcome == 'wrong-preview':
                        raise app.PluginDownloadError('verify-frame-mismatch')
                    if outcome == 'file-changed':
                        path.write_bytes(sample + b'changed')

                evidence = preview_fixture(FIRST)
                activation = MagicMock(side_effect=activate)
                with patch.object(app, 'check_risk'), patch.object(app, 'log'), \
                        patch.object(downloads, 'verify_downloaded_video', side_effect=verify) as verification:
                    if expected:
                        with self.assertRaisesRegex(ValueError, expected):
                            downloads.capture_download(page, FIRST, target, activation, None if outcome == 'no-preview' else evidence)
                        self.assertFalse(target.exists())
                        self.assertEqual(path.exists(), outcome != 'no-preview')
                    else:
                        downloads.capture_download(page, FIRST, target, activation, evidence)
                        self.assertEqual(target.read_bytes(), sample)
                        self.assertFalse(path.exists())
                if outcome == 'no-preview':
                    activation.assert_not_called()
                if outcome in {'match', 'wrong-preview', 'late-other', 'file-changed'}:
                    verification.assert_called_once_with(path, evidence)
                else:
                    verification.assert_not_called()

    def test_generic_late_download_requires_preview_after_timeout(self):
        with tempfile.TemporaryDirectory() as tmp:
            downloads = app.PluginVideoDownloads(MagicMock(), Path(tmp), timeout=0.01)
            page = MagicMock(url='https://example.test/detail')
            page.context.new_cdp_session.return_value.send.return_value = {'frameTree': {'frame': {'id': 'main'}}}
            target = downloads.verified / f'{SECOND}.mp4'
            guid = '00000000-0000-0000-0000-000000000003'
            with patch.object(app, 'check_risk'), patch.object(downloads, 'verify_downloaded_video',
                    side_effect=app.PluginDownloadError('verify-frame-mismatch')) as verify:
                with self.assertRaises(ValueError):
                    downloads.capture_download(page, FIRST, target, lambda: None, preview_fixture(FIRST))
                downloads.timeout = 1.5

                def activate():
                    (downloads.inbox / guid).write_bytes(b'late')
                    downloads.on_download_start({'guid': guid, 'frameId': 'main', 'suggestedFilename': 'download.mp4'})
                    downloads.on_download_progress({'guid': guid, 'state': 'completed', 'receivedBytes': 4})

                with self.assertRaisesRegex(ValueError, 'verify-frame-mismatch'):
                    downloads.capture_download(page, SECOND, target, activate, preview_fixture(SECOND))
                verify.assert_called_once()
            self.assertFalse(target.exists())

    def test_duplicate_title_evidence_must_be_unique(self):
        with tempfile.TemporaryDirectory() as tmp:
            downloads = app.PluginVideoDownloads(MagicMock(), Path(tmp))
            page = MagicMock(url=app.DETAIL_URL.format(pid=PRODUCT['promotion_id']))
            first = {**item(FIRST), 'content_title': 'Same', 'author_name': 'Author',
                     'publish_time': 1794073243, 'format_sales': '100+', 'format_sales_amount': '500+'}
            second = {**first, 'content_id': SECOND, 'format_sales': '200+'}
            with patch.object(app, 'check_risk'), patch.object(downloads, 'download') as download, \
                    patch.object(downloads, 'card_for_video', return_value=located_card()), \
                    patch.object(downloads, 'wait_with_risk_checks'):
                downloads.download_page(page, [first, second], {FIRST}, PRODUCT)
                self.assertEqual(download.call_count, 1)
                self.assertEqual(download.call_args.kwargs['evidence'], first)
                download.reset_mock()
                downloads.on_failure = MagicMock()
                second['format_sales'] = first['format_sales']
                downloads.download_page(page, [first, second], {FIRST}, PRODUCT)
                download.assert_not_called()
                downloads.on_failure.assert_called_once_with(PRODUCT['product_id'], FIRST, 'card-identity-ambiguous', {})

    def test_tab_click_requires_selected_state(self):
        page = MagicMock()
        tab = page.get_by_role.return_value
        tab.count.return_value = 1
        tab.get_attribute.side_effect = ["false", "true"]
        self.assertTrue(app.click_tab_with_retry(page, "带货内容", tries=1))
        tab.click.assert_called_once()

    def test_tab_click_does_not_report_success_when_selection_did_not_change(self):
        page = MagicMock()
        tab = page.get_by_role.return_value
        tab.count.return_value = 1
        tab.get_attribute.return_value = "false"
        self.assertFalse(app.click_tab_with_retry(page, "带货内容", tries=1))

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

    def test_twenty_videos_download_across_pages_in_the_same_tab(self):
        ids = [f"76000000000000000{i:02d}" for i in range(23)]
        page, button = MagicMock(), MagicMock()
        page.url = app.DETAIL_URL.format(pid=PRODUCT["promotion_id"])
        button.get_attribute.return_value = ""
        button.locator.return_value.count.return_value = 0
        data = [payload([item(video_id) for video_id in ids[index:index + 8]]) for index in (0, 8, 16)]
        current = [data[0]]
        pages = {1: {"total": len(ids), "payload": data[0]}}

        def flip(**_):
            next_payload = data[len(pages)]
            current.append(next_payload)
            pages[len(current)] = {"total": len(ids), "payload": next_payload}

        button.click.side_effect = flip
        with tempfile.TemporaryDirectory() as tmp:
            downloads = app.PluginVideoDownloads(MagicMock(), Path(tmp))
            args = SimpleNamespace(videos=20, plugin_downloads=downloads, video_scroll=0,
                                   video_page_timeout=1, level="3", time_range="3", sort="2", page_id="fixture")

            def archive(tab, video_id, _title, target):
                self.assertIs(tab, page)
                target.write_bytes(video_id.encode())

            with patch.object(app, "human_delay"), patch.object(app, "video_next_button", return_value=button), \
                    patch.object(app, "check_risk"), patch.object(downloads, "wait_with_risk_checks"), \
                    patch.object(downloads, "card_for_video", return_value=located_card()), \
                    patch.object(downloads, "download", side_effect=archive) as download:
                result = app.collect_video_pages(page, current, pages, args, PRODUCT)
            self.assertEqual(result["pages"], [1, 2, 3])
            self.assertEqual([call.args[1] for call in download.call_args_list], ids[:20])
            self.assertEqual(sorted(file.stem for file in downloads.verified.iterdir()), ids[:20])
            page.close.assert_not_called()

    def test_confirmed_downloads_are_spaced_and_existing_files_are_not_clicked_again(self):
        with tempfile.TemporaryDirectory() as tmp:
            downloads = app.PluginVideoDownloads(MagicMock(), Path(tmp))
            self.assertEqual(downloads.timeout, 40)
            (downloads.verified / f"{THIRD}.mp4").write_bytes(b"verified on previous page")
            page = MagicMock(url=app.DETAIL_URL.format(pid=PRODUCT["promotion_id"]))
            order = []
            downloads.on_verified = lambda product_id, video_id: order.append((product_id, video_id))
            with patch.object(app, "check_risk"), patch.object(downloads, "download",
                    side_effect=lambda _, video_id, title, target: order.append(video_id)), patch.object(
                    downloads, "wait_with_risk_checks", side_effect=lambda _, seconds: order.append(seconds)), \
                    patch.object(downloads, "card_for_video", return_value=located_card()):
                downloads.download_page(page, [item(vid) for vid in (FIRST, THIRD, SECOND)],
                                        {FIRST, SECOND, THIRD}, PRODUCT)
            self.assertEqual(order, [FIRST, (PRODUCT['product_id'], FIRST), 10,
                                     SECOND, (PRODUCT['product_id'], SECOND), 10])

    def test_scans_the_whole_page_before_downloading_left_to_right_by_row(self):
        fourth = "7600000000000000004"
        with tempfile.TemporaryDirectory() as tmp:
            downloads = app.PluginVideoDownloads(MagicMock(), Path(tmp))
            page = MagicMock(url=app.DETAIL_URL.format(pid=PRODUCT["promotion_id"]))
            cards = {FIRST: located_card(0, 6), SECOND: located_card(120, 0),
                     THIRD: located_card(0, 180), fourth: located_card(120, 176)}
            scanned = [fourth, SECOND, THIRD, FIRST]
            events = []

            def identify(_, video_id, *args):
                events.append(("identify", video_id))
                return cards[video_id]

            def download(_, video_id, *args):
                events.append(("download", video_id))
                if video_id == SECOND:
                    raise ValueError("fixture verification failed")

            downloads.on_verified = lambda _, video_id: events.append(("verified", video_id))
            with patch.object(app, "check_risk"), patch.object(downloads, "wait_with_risk_checks"), \
                    patch.object(downloads, "card_for_video", side_effect=identify), \
                    patch.object(downloads, "download", side_effect=download):
                downloads.download_page(page, [item(vid) for vid in scanned], set(scanned), PRODUCT)
            self.assertEqual(events, [("identify", vid) for vid in scanned] + [
                ("download", FIRST), ("verified", FIRST), ("download", SECOND),
                ("download", THIRD), ("verified", THIRD), ("download", fourth), ("verified", fourth),
            ])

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

    def test_final_check_does_not_wait_when_all_files_are_already_verified(self):
        with tempfile.TemporaryDirectory() as tmp:
            downloads = app.PluginVideoDownloads(MagicMock(), Path(tmp))
            (downloads.verified / f"{FIRST}.mp4").write_bytes(b"verified")
            page = MagicMock()
            with patch.object(app, "log") as log:
                downloads.check_product_downloads(page, PRODUCT, [item(FIRST)], completed=True)
            page.wait_for_timeout.assert_not_called()
            self.assertIn("1/1", log.call_args.args[0])


@unittest.skipUnless(os.environ.get("BUYIN_PLUGIN_TEST_CHROME"), "Set BUYIN_PLUGIN_TEST_CHROME to test with local Chrome")
class PluginBrowserTests(unittest.TestCase):
    def test_committed_video_download_continues_on_page_two_without_reopening_detail(self):
        script = Path(__file__).resolve().parents[2] / 'scripts' / 'buyin-single-product-collector.py'
        collect_sequence = runpy.run_path(str(script))['collect_sequence']
        ids = [f"76000000000000000{i:02d}" for i in range(24)]
        records = [item(vid) for vid in ids]
        events = []
        with tempfile.TemporaryDirectory() as tmp, app.sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.environ['BUYIN_PLUGIN_TEST_CHROME'])
            try:
                page = browser.new_page()
                url = app.DETAIL_URL.format(pid=PRODUCT['promotion_id'])
                page.route(url, lambda route: route.fulfill(content_type='text/html; charset=utf-8', body=f"""
                    <style>.aurora-pagination-prev, .aurora-pagination-next {{display: inline-block}}</style>
                    <button role="tab" aria-selected="false" onclick="this.setAttribute('aria-selected', 'true')">带货内容</button>
                    <button role="tab" aria-selected="false" onclick="this.setAttribute('aria-selected', 'true'); load(1)">视频</button>
                    <div>带货数据</div>
                    <section id="rc-tabs-1-panel-content">
                      <div class="aurora-spin-nested-loading"><div><div><div id="cards"></div></div></div></div>
                      <div class="paginationContainer">共 24 个视频<ul>
                        <li class="aurora-pagination-prev"><button onclick="load(current - 1)">Previous</button></li>
                        <li class="aurora-pagination-next"><button onclick="load(current + 1)">Next</button></li>
                      </ul></div>
                    </section>
                    <script>
                    let current = 1;
                    async function load(number) {{
                        current = number;
                        const response = await fetch('{app.DETAIL_API}', {{method: 'POST', body: JSON.stringify({{
                            biz_id: '{PRODUCT['promotion_id']}', dynamic_params: {{sale_content_data_params: {{
                                content_type: 'video', page_no: number
                            }}}}
                        }})}});
                        const data = await response.json();
                        setTimeout(() => {{
                            document.getElementById('cards').innerHTML = data.data.model.sale_content_data.content_list
                                .map(item => `<div style="height:20px" data-video-id="${{item.content_id}}">${{item.content_title}}</div>`).join('');
                        }}, 100);
                    }}
                    </script>
                """))

                def api(route):
                    number = route.request.post_data_json['dynamic_params']['sale_content_data_params']['page_no']
                    events.append(('page', number))
                    data = payload(records[(number - 1) * 12:number * 12])
                    data['data']['model']['sale_content_data']['count'] = 24
                    route.fulfill(json=data)

                page.route(f'**{app.DETAIL_API}', api)
                navigations = []
                page.on('framenavigated', lambda frame: navigations.append(frame.url) if frame == page.main_frame else None)
                snapshot = {}
                args = SimpleNamespace(videos=20, video_page_snapshot=snapshot, video_page_timeout=2,
                                       video_scroll=0, level='3', time_range='3', sort='2')
                downloads = app.PluginVideoDownloads(MagicMock(), Path(tmp))
                downloads.on_verified = lambda pid, vid: events.append(('ready', pid, vid))

                def collect(product):
                    detail = app.fetch_product(page.context, product, args, page=page)
                    self.assertEqual(detail['collection']['pages'], [1, 2], detail['collection'])
                    return {'productId': product['product_id'], 'videos': detail['videos'][:args.videos]}

                def download(tab, vid, _title, target):
                    self.assertIs(tab, page)
                    self.assertTrue(tab.locator(f'[data-video-id="{vid}"]').is_visible())
                    events.append(('download', vid))
                    target.write_bytes(vid.encode())

                with patch.object(app, 'human_delay'), patch.object(app, 'read_detail_header', return_value={}), \
                        patch.object(downloads, 'download', side_effect=download), patch.object(downloads, 'wait_with_risk_checks'):
                    collect_sequence([PRODUCT], set(), collect, lambda _: events.append(('commit',)), lambda _: None,
                                     after_commit=lambda _, bundle: app.download_current_detail(
                                         page, args, snapshot, downloads, {v['content_id'] for v in bundle['videos']}))
                self.assertEqual(navigations, [url])
                expected = [('page', 1), ('page', 2), ('commit',)]
                for number, batch in [(1, ids[:12]), (2, ids[12:20])]:
                    expected.append(('page', number))
                    for vid in batch:
                        expected.extend([('download', vid), ('ready', PRODUCT['product_id'], vid)])
                self.assertEqual(events, expected)
                self.assertEqual({file.stem for file in downloads.verified.iterdir()}, set(ids[:20]))
            finally:
                browser.close()

    def test_download_uses_video_pager_when_reported_count_equals_first_page_size(self):
        ids = [f"76000000000000000{i:02d}" for i in range(24)]
        first, second = (payload([item(vid) for vid in batch]) for batch in (ids[:12], ids[12:]))
        with app.sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.environ["BUYIN_PLUGIN_TEST_CHROME"])
            try:
                for mode in ("metadata", "download"):
                    with self.subTest(mode=mode):
                        page = browser.new_page()
                        page.set_content("""
                            <style>.aurora-pagination-next { display: inline-block; }</style>
                            <div class="paginationContainer">共 99 个视频<ul><li class="aurora-pagination-next">
                                <button onclick="window.wrong = true">Other next</button></li></ul></div>
                            <div id="rc-tabs-1-panel-content"><div class="paginationContainer">共 24 个视频
                                <ul><li class="aurora-pagination-next"><button onclick="loadVideoPage()">Next</button></li></ul>
                            </div></div>
                        """)
                        args = SimpleNamespace(videos=20, video_scroll=0, video_page_timeout=2, level="3",
                                               time_range="3", sort="2")
                        payloads, pages = [first], {1: {"total": 12, "payload": first}}
                        events = []

                        def load_next():
                            events.append("next")
                            payloads.append(second)
                            pages[2] = {"total": 12, "payload": second}

                        page.expose_function("loadVideoPage", load_next)
                        if mode == "download":
                            downloads = MagicMock()
                            downloads.verified = Path("verified")
                            downloads.download_page.side_effect = lambda _, items, wanted, _product: events.extend(
                                row["content_id"] for row in items if row["content_id"] in wanted)
                            downloads.verified_file_exists.side_effect = lambda path: path.stem in events
                            args.plugin_downloads = downloads
                            args.repair_video_ids = set(ids[:20])
                        with patch.object(app, "human_delay"), patch.object(app, "check_risk"):
                            result = app.collect_video_pages(page, payloads, pages, args, PRODUCT)
                        self.assertEqual(result["pages"], [1, 2], result["incomplete_reason"])
                        self.assertEqual(result["collected_videos"], 24)
                        self.assertFalse(result["source_exhausted"])
                        self.assertEqual(events, ["next"] if mode == "metadata" else ids[:12] + ["next"] + ids[12:20])
                        self.assertFalse(page.evaluate("Boolean(window.wrong)"))
                        page.close()
            finally:
                browser.close()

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
                for label, check in (
                    ("card downloads", self.check_downloads),
                    ("delayed hover popup", self.check_hover_popup),
                    ("unrelated downloads", self.check_unrelated_downloads),
                    ("background downloads", self.check_background_downloads),
                ):
                    with self.subTest(label=label):
                        case_root = root / label
                        case_root.mkdir()
                        if label in {"card downloads", "delayed hover popup"}:
                            # These fixtures exercise button/card binding, not media decoding.
                            with patch.object(app.PluginVideoDownloads, 'capture_preview_evidence',
                                    side_effect=lambda _page, _player, vid, _origin: preview_fixture(vid)), \
                                    patch.object(app.PluginVideoDownloads, 'preview_state', return_value={'duration': 5.0}), \
                                    patch.object(app.PluginVideoDownloads, 'verify_downloaded_video'):
                                check(browser, case_root)
                        else:
                            check(browser, case_root)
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
                .card video {{ position: absolute; width: 8px; height: 8px; top: 50px; left: 16px }}
                .card:hover button {{ display: inline-block }}
                .card.delayed:hover button {{ display: none }}
                .card.delayed.arrow-ready:hover button {{ display: inline-block }}
                .player-overlay {{ position: absolute; top: 0; left: 0; width: 100px; height: 36px; z-index: 1 }}
                .fixed-bar {{ position: fixed; inset: 0 0 auto; height: 42px; z-index: 5 }}
              </style>
              <div class="fixed-bar"></div><div style="height: 740px"></div>
              <section id="rc-tabs-7-panel-content"><div class="aurora-spin-nested-loading"><div><div><div>
                <div class="card delayed" data-video-id="{SECOND}"
                  onmouseenter="setTimeout(() => this.classList.add('arrow-ready'), 1800)"><p>Second title</p><video></video>
                  <button onclick="save('{SECOND}')"><i title="下载视频">↓</i></button></div>
                <div class="card"><p title="Full first title">Full fir…</p><video></video>
                  <button aria-label="下载视频" onclick="save('{FIRST}', 'download.mp4')">↓</button><div class="player-overlay"></div></div>
                <div class="card" data-content-id="{THIRD}"><p>Third title</p><video></video>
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
                [SECOND, FIRST, "7600000000000000004"], separators=(",", ":")))

            # A second period reuses verified files instead of clicking again.
            downloads.download_page(page, items, {FIRST, SECOND}, PRODUCT)
            self.assertEqual(page.evaluate("window.clicks.length"), 3)
            page.locator("body").evaluate("body => body.append('安全验证')")
            with self.assertRaises(app.RiskControl):
                downloads.download_page(page, items, {THIRD}, PRODUCT)
            self.assertEqual(page.evaluate("window.clicks.length"), 3)
        finally:
            downloads.close()

    def check_hover_popup(self, browser, root):
        page = browser.contexts[0].new_page()
        downloads = app.PluginVideoDownloads(browser, root, timeout=1.5)
        target = downloads.verified / "hover-popup.mp4"
        try:
            page.set_content(f"""
              <style>
                .card {{ width: 300px; margin: 80px; }}
                .card video {{ width: 120px; height: 160px; }}
                .popup {{ position: fixed; z-index: 2; }}
                .popup video {{ display: block; width: 200px; height: 240px; }}
                .popup button {{ position: absolute; top: 12px; right: 12px; }}
              </style>
              <button onclick="window.clicks.push('batch')">批量下载</button>
              <section id="rc-tabs-7-panel-content"><div class="aurora-spin-nested-loading"><div><div><div>
                <div class="card" data-video-id="{FIRST}"><p>Same title</p>
                  <video onmouseenter="reveal(this)"></video>
                </div>
              </div></div></div></div></section>
              <script>
                window.clicks = [];
                window.popupId = '{SECOND}';
                function reveal(preview) {{
                  const box = preview.getBoundingClientRect();
                  setTimeout(() => {{
                    const popup = document.createElement('div');
                    popup.className = 'popup';
                    popup.dataset.videoId = window.popupId;
                    popup.style.cssText = `left:${{box.left}}px;top:${{box.top}}px`;
                    popup.innerHTML = '<video></video><button class="dts-video-card-download">↓</button><p>Same title</p>';
                    popup.querySelector('button').onclick = () => {{
                      window.clicks.push(popup.dataset.videoId);
                      const a = document.createElement('a');
                      a.href = URL.createObjectURL(new Blob([popup.dataset.videoId], {{type: 'video/mp4'}}));
                      a.download = popup.dataset.videoId + '.mp4';
                      a.click();
                    }};
                    document.body.append(popup);
                  }}, 3000);
                }}
              </script>""")
            downloads.interaction_grace_ms = 4000
            with self.assertRaisesRegex(ValueError, "download-button-not-found"):
                downloads.download(page, FIRST, "Same title", target)
            self.assertEqual(page.evaluate("window.clicks"), [])
            self.assertFalse(target.exists())
            page.mouse.move(0, 0)
            page.evaluate("id => { document.querySelector('.popup').remove(); window.popupId = id; }", FIRST)
            downloads.download(page, FIRST, "Same title", target)
            self.assertEqual(page.evaluate("window.clicks"), [FIRST])
            self.assertEqual(target.read_text(), FIRST)
        finally:
            page.close()
            downloads.close()

    def check_unrelated_downloads(self, browser, root):
        downloads = app.PluginVideoDownloads(browser, root, timeout=1.5)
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
            with self.assertRaisesRegex(ValueError, "verify-file-probe-failed"):
                downloads.capture_download(target_page, THIRD, target,
                                           lambda: unrelated_page.evaluate(save, "download.mp4"), preview_fixture(THIRD))
            self.assertFalse(target.exists())

            def multiple_downloads():
                target_page.evaluate(save, "download.mp4")
                target_page.evaluate(save, f"{THIRD}.mp4")

            with self.assertRaisesRegex(ValueError, "download-multiple-candidates"):
                downloads.capture_download(target_page, THIRD, target, multiple_downloads, preview_fixture(THIRD))
            self.assertFalse(target.exists())
        finally:
            target_page.close()
            unrelated_page.close()
            downloads.close()

    def check_background_downloads(self, browser, root):
        right, wrong, short = (root / f"{name}.mp4" for name in ("right", "wrong", "short"))
        for path, source, seconds in ((right, "testsrc2", "5"), (wrong, "smptebars", "5"), (short, "testsrc2", "4")):
            app.PluginVideoDownloads.media_command("ffmpeg", ["-v", "error", "-f", "lavfi", "-i",
                f"{source}=size=180x320:rate=30", "-t", seconds, "-vf", "hue=H=2*PI*t/5",
                "-c:v", "libx264", "-threads", "1", "-movflags", "+faststart", str(path)])
        media = {path: base64.b64encode(path.read_bytes()).decode("ascii") for path in (right, wrong, short)}
        context = browser.contexts[0]
        downloads = app.PluginVideoDownloads(browser, root, timeout=3)
        downloads.preview_ready_seconds = 2.5
        downloads.preview_seek_seconds = 0.65
        downloads.download_interval_seconds = 0
        downloads.interaction_grace_ms = 1800
        stale = downloads.inbox / "11111111-0000-0000-0000-000000000000"
        stale.write_bytes(right.read_bytes())
        target = downloads.verified / f"{THIRD}.mp4"
        try:
            for label, mode, sample, expected in (
                ("generic with real CDP events", "delayed", right, None),
                ("generic extension CDP events", "extension", right, None),
                ("popup player with real CDP events", "popup", right, None),
                ("wrong video with matching duration", "delayed", wrong, "verify-frame-mismatch"),
                ("wrong video with matching ID", "named", wrong, "verify-frame-mismatch"),
                ("wrong duration", "delayed", short, "verify-duration-mismatch"),
                ("metadata never arrives", "no-source", None, "preview-metadata-unavailable"),
                ("actual media error", "bad-source", None, "preview-media-load-error"),
                ("second seek replaces player", "replace", None, "preview-player-replaced"),
                ("second seek replaces button", "rebind", None, "download-button-rebound"),
                ("seek does not reach position", "seek-timeout", None, "preview-seek-timeout"),
                ("seeked event not delivered", "no-seeked", right, None),
                ("verification during preview", "risk-preview", None, app.RiskControl),
                ("verification during download", "risk-download", right, app.RiskControl),
            ):
                with self.subTest(label=label):
                    target.unlink(missing_ok=True)
                    existing = set(downloads.inbox.iterdir())
                    page = context.new_page()
                    try:
                        url = app.DETAIL_URL.format(pid=PRODUCT['promotion_id'])
                        page.route(url, lambda route: route.fulfill(content_type='text/html; charset=utf-8', body='<body></body>'))
                        page.goto(url)
                        page.set_content(f"""
                          <style>
                            .card {{ width: 300px; height: 300px; margin: 80px }}
                            video {{ display: block; width: 120px; height: 160px }}
                            .popup {{ position: fixed; z-index: 2 }}
                            .popup video {{ width: 200px; height: 240px }}
                            .popup button {{ position: absolute; top: 12px; right: 12px }}
                          </style>
                          <section id="rc-tabs-1-panel-content"><div class="aurora-spin-nested-loading"><div><div><div>
                            <div class="card" data-video-id="{THIRD}">
                              <video muted preload="auto"></video>
                              <button aria-label="下载视频">↓</button>
                            </div>
                          </div></div></div></div></section>
                        """)
                        page.evaluate("""({mode, preview, download, videoId}) => {
                            window.events = [];
                            const card = document.querySelector('.card');
                            const anchor = card.querySelector('video');
                            let video = anchor, button = card.querySelector('button');
                            let seeks = 0;
                            anchor.addEventListener('mouseenter', () => {
                                window.events.push('hover');
                                const box = anchor.getBoundingClientRect();
                                setTimeout(() => {
                                    if (mode === 'risk-preview') document.body.append('安全验证');
                                    if (mode === 'risk-preview' || mode === 'no-source') return;
                                    if (mode === 'popup') {
                                        const popup = document.createElement('div');
                                        popup.className = 'popup'; popup.dataset.videoId = videoId;
                                        popup.style.cssText = `left:${box.left}px;top:${box.top}px`;
                                        popup.innerHTML = '<video muted preload="auto"></video>';
                                        video = popup.querySelector('video');
                                        popup.append(button);
                                        document.body.append(popup);
                                    }
                                    video.addEventListener('loadeddata', () => window.events.push('loaded'), {once: true});
                                    video.addEventListener('seeking', () => {
                                        window.events.push('seeking');
                                        if (++seeks === 2 && mode === 'replace') video.replaceWith(video.cloneNode());
                                        if (seeks === 2 && mode === 'rebind') button.replaceWith(document.createElement('button'));
                                    });
                                    if (mode === 'seek-timeout') Object.defineProperty(video, 'currentTime', {get: () => 0, set: () => {}});
                                    if (mode === 'no-seeked') document.addEventListener('seeked', event => event.stopImmediatePropagation(), true);
                                    video.src = 'data:video/mp4;base64,' + (mode === 'bad-source' ? 'AAAA' : preview);
                                }, 250);
                            }, {once: true});
                            if (mode === 'popup') button.style.visibility = 'hidden';
                            if (mode === 'popup') new MutationObserver(() => {
                                if (button.closest('.popup')) button.style.visibility = 'visible';
                            }).observe(document.body, {childList: true, subtree: true});
                            button.onclick = () => {
                                window.events.push('click');
                                window.previewTimeAtClick = video.currentTime;
                                video.remove();
                                if (mode === 'risk-download') document.body.append('滑动验证');
                                if (!download || mode === 'extension') return;
                                const bytes = Uint8Array.from(atob(download), c => c.charCodeAt(0));
                                const a = document.createElement('a');
                                a.href = URL.createObjectURL(new Blob([bytes], {type: 'video/mp4'}));
                                a.download = mode === 'named' ? videoId + '.mp4' : 'download.mp4';
                                a.click();
                            };
                        }""", {'mode': mode, 'preview': media[right], 'download': media.get(sample), 'videoId': THIRD})
                        original_activate = downloads.activate_button

                        def activate(tab, button, confirm, **kwargs):
                            original_activate(tab, button, confirm, **kwargs)
                            if mode == 'extension':
                                self.assertEqual(tab.locator('video').count(), 0)
                                guid = '22222222-0000-0000-0000-000000000001'
                                (downloads.inbox / guid).write_bytes(right.read_bytes())
                                downloads.on_download_start({'guid': guid, 'frameId': 'extension', 'suggestedFilename': 'download.mp4'})
                                downloads.on_download_progress({'guid': guid, 'state': 'completed', 'receivedBytes': right.stat().st_size})

                        with patch.object(downloads, 'activate_button', side_effect=activate), patch.object(app, 'log') as logger:
                            if expected is app.RiskControl:
                                with self.assertRaises(app.RiskControl):
                                    downloads.download_page(page, [item(THIRD)], {THIRD}, PRODUCT)
                            elif expected:
                                with self.assertRaisesRegex(app.PluginDownloadError, expected):
                                    downloads.download(page, THIRD, 'Title', target)
                            else:
                                downloads.download(page, THIRD, 'Title', target)
                            logs = '\n'.join(call.args[0] for call in logger.call_args_list)
                        events = page.evaluate('window.events')
                        self.assertNotIn('base64', logs)
                        if sample is not None:
                            self.assertEqual(events[:5], ['hover', 'loaded', 'seeking', 'seeking', 'seeking'])
                            self.assertEqual(events.count('click'), 1)
                            self.assertAlmostEqual(page.evaluate('window.previewTimeAtClick'), 0, places=2)
                            self.assertLess(logs.index('phase=pre-click'), logs.index('stage=preview-ready'))
                            self.assertLess(logs.index('stage=preview-ready'), logs.index('stage=before-click'))
                        else:
                            self.assertNotIn('click', events)
                            self.assertNotIn('stage=before-click', logs)
                        self.assertEqual(page.locator('canvas[id^="buyin-preview-check-"]').count(), 0)
                        if expected:
                            self.assertFalse(target.exists())
                            if sample is not None and expected is not app.RiskControl:
                                new_files = set(downloads.inbox.iterdir()) - existing
                                self.assertEqual([path.read_bytes() for path in new_files], [sample.read_bytes()])
                        else:
                            self.assertEqual(target.read_bytes(), right.read_bytes())
                            self.assertEqual(set(downloads.inbox.iterdir()), existing)
                            self.assertIn('stage=archived', logs)
                        self.assertEqual(stale.read_bytes(), right.read_bytes())
                    finally:
                        page.close()
        finally:
            downloads.close()
