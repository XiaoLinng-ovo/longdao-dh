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


class PluginSelectionTests(unittest.TestCase):
    def test_download_wait_tracks_byte_growth_from_each_source(self):
        for source in ('cdp', 'extension', 'file'):
            for outcome in ('complete', 'stalled', 'regression', 'total-limit', 'risk'):
                with self.subTest(source=source, outcome=outcome), tempfile.TemporaryDirectory() as tmp:
                    downloads = app.PluginVideoDownloads(MagicMock(), Path(tmp))
                    self.assertEqual(downloads.timeout, 40)
                    self.assertEqual(downloads.maximum_download_seconds, 3600)
                    downloads.download_completion_grace_seconds = 1
                    downloads.download_stable_seconds = 0
                    downloads.maximum_download_seconds = 55
                    page = MagicMock(url='https://example.test/detail')
                    target = downloads.verified / f'{FIRST}.mp4'
                    guid = '00000000-0000-0000-0000-000000000001'
                    elapsed = 0
                    attempt = None
                    records = {}
                    finished = False

                    def activate(arm):
                        nonlocal attempt
                        arm()
                        attempt = Path(downloads.session.send.call_args.args[1]['downloadPath'])

                    def wait(ms):
                        nonlocal elapsed, finished
                        elapsed += ms
                        self.assertLessEqual(elapsed, 55100)
                        if finished:
                            return
                        received = elapsed // 1000 + 1
                        if outcome == 'stalled':
                            received = 10
                        elif outcome == 'regression':
                            received = 10 if elapsed % 2000 < 1000 else 5
                        complete = outcome == 'complete' and elapsed >= 50000
                        if source == 'cdp':
                            downloads.on_download_progress({'guid': guid, 'receivedBytes': received,
                                'state': 'completed' if complete else 'inProgress',
                                'filePath': str(attempt / 'download.mp4')})
                        elif source == 'extension':
                            records[101] = {'id': 101, 'filename': str(attempt / 'download.mp4'),
                                'bytesReceived': received, 'state': 'complete' if complete else 'in_progress'}
                        else:
                            # Rename the same-size file repeatedly to exercise the byte high-water mark.
                            for path in attempt.iterdir():
                                path.unlink()
                            name = 'a.crdownload' if elapsed % 2000 < 1000 else 'b.crdownload'
                            (attempt / name).write_bytes(b'x' * received)
                        if complete:
                            finished = True
                            for path in attempt.iterdir():
                                path.unlink()
                            name = f'{FIRST}.mp4' if source == 'file' else 'download.mp4'
                            (attempt / name).write_bytes(b'x' * received)

                    def risk_check(_page):
                        if outcome == 'risk' and elapsed >= 2000:
                            raise app.RiskControl('请稍后重试')

                    page.wait_for_timeout.side_effect = wait
                    activation = MagicMock(side_effect=activate)
                    with patch.object(app, 'check_risk', side_effect=risk_check), patch.object(app, 'log'), patch.object(
                            app.time, 'monotonic', side_effect=lambda: elapsed / 1000), patch.object(
                            downloads, 'plugin_download_records', side_effect=lambda *_: (records.copy(), None)):
                        if outcome == 'complete':
                            downloads.capture_download(page, FIRST, target, activation)
                            self.assertGreater(elapsed, 40000)
                            self.assertEqual(target.stat().st_size, 51)
                        elif outcome == 'risk':
                            with self.assertRaises(app.RiskControl):
                                downloads.capture_download(page, FIRST, target, activation)
                            self.assertEqual(elapsed, 2000)
                        else:
                            reason = 'download-total-timeout' if outcome == 'total-limit' else 'download-incomplete'
                            with self.assertRaisesRegex(app.PluginDownloadError, reason) as raised:
                                downloads.capture_download(page, FIRST, target, activation)
                            expected_limit = 55 if outcome == 'total-limit' else 40
                            self.assertEqual(raised.exception.status['limitSeconds'], expected_limit)
                            if outcome == 'total-limit':
                                self.assertEqual(elapsed, 55000)
                            else:
                                self.assertGreaterEqual(elapsed, 40000)
                                self.assertLess(elapsed, 43000)
                            self.assertGreater(raised.exception.status['receivedBytes'], 0)
                        if outcome != 'complete':
                            self.assertFalse(target.exists())
                            self.assertTrue(downloads.clicks_blocked)
                        activation.assert_called_once()
                        self.assertIsNone(downloads.capture)

    def test_completion_grace_and_late_history_cannot_overrun_deadlines(self):
        for total_limit in (1.25, 2):
            with self.subTest(total_limit=total_limit), tempfile.TemporaryDirectory() as tmp:
                downloads = app.PluginVideoDownloads(MagicMock(), Path(tmp), timeout=1)
                downloads.maximum_download_seconds = total_limit
                downloads.download_completion_grace_seconds = 0.5
                page = MagicMock(url='https://example.test/detail')
                target = downloads.verified / f'{FIRST}.mp4'
                elapsed = 0

                def wait(ms):
                    nonlocal elapsed
                    elapsed += ms
                    self.assertLess(elapsed, 1700)

                def history(_page, directory):
                    nonlocal elapsed
                    path = directory / 'download.mp4'
                    state = 'in_progress'
                    if elapsed >= 1000:
                        # The outstanding query returns complete, but only at the cutoff.
                        elapsed = max(elapsed, int(min(total_limit, 1.5) * 1000))
                        path.write_bytes(b'video')
                        state = 'complete'
                    return {101: {'filename': str(path), 'bytesReceived': 5 if state == 'complete' else 0,
                                  'state': state}}, None

                page.wait_for_timeout.side_effect = wait
                activation = MagicMock(side_effect=lambda arm: arm())
                with patch.object(app, 'check_risk'), patch.object(app, 'log'), patch.object(
                        app.time, 'monotonic', side_effect=lambda: elapsed / 1000), patch.object(
                        downloads, 'plugin_download_records', side_effect=history):
                    with self.assertRaises(app.PluginDownloadError) as raised:
                        downloads.capture_download(page, FIRST, target, activation)
                self.assertEqual(elapsed, int(min(total_limit, 1.5) * 1000))
                self.assertEqual(raised.exception.reason,
                    'download-total-timeout' if total_limit == 1.25 else 'download-unattributed')
                self.assertFalse(target.exists())
                activation.assert_called_once()

    def test_late_completion_is_confirmed_without_another_click(self):
        with tempfile.TemporaryDirectory() as tmp:
            downloads = app.PluginVideoDownloads(MagicMock(), Path(tmp), timeout=1)
            page = MagicMock(url='https://example.test/detail')
            page.evaluate.return_value = ''
            target = downloads.verified / f'{FIRST}.mp4'
            guid = '00000000-0000-0000-0000-000000000001'
            elapsed = 0

            def wait(ms):
                nonlocal elapsed
                elapsed += ms
                if elapsed == 1300:
                    path = next(downloads.inbox.iterdir()) / 'download.mp4'
                    path.write_bytes(b'video')
                    downloads.on_download_progress({'guid': guid, 'state': 'completed',
                        'filePath': str(path), 'receivedBytes': 5})

            def start(arm):
                arm()
                downloads.on_download_start({'guid': guid, 'suggestedFilename': 'download.mp4'})

            page.wait_for_timeout.side_effect = wait
            activate = MagicMock(side_effect=start)
            with patch.object(app.time, 'monotonic', side_effect=lambda: elapsed / 1000):
                downloads.capture_download(page, FIRST, target, activate)
            activate.assert_called_once()
            self.assertEqual(target.read_bytes(), b'video')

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

    def test_only_claims_completed_files_with_consistent_identity(self):
        for outcome, expected, blocked in (
            ('no-extension', None, False), ('no-name', None, False),
            ('source-id', None, False), ('source-id-no-event', None, False), ('source-id-start-only', None, False),
            ('path-only', None, False), ('progress-only', None, False),
            ('wrong-name-id', 'download-file-id-mismatch', True), ('wrong-path-id', 'download-file-id-mismatch', True),
            ('no-event', 'download-plugin-extension-id-missing', True), ('in-progress', 'download-incomplete', True),
            ('unmatched-event', 'download-unattributed', True), ('wrong-path', 'download-unattributed', True),
            ('missing-file', 'download-file-not-ready', True), ('empty', 'download-file-size-invalid', False),
            ('wrong-guid', 'download-unattributed', True), ('multiple', 'download-multiple-candidates', True),
            ('partial', 'download-incomplete', True), ('size-mismatch', 'download-file-size-mismatch', False),
            ('canceled', 'download-canceled', False), ('move-failed', 'download-file-io-error', False),
        ):
            with self.subTest(outcome=outcome), tempfile.TemporaryDirectory() as tmp:
                downloads = app.PluginVideoDownloads(MagicMock(), Path(tmp), timeout=0.04)
                downloads.download_completion_grace_seconds = 0
                downloads.download_stable_seconds = 0
                page = MagicMock(url='https://example.test/detail')
                target = downloads.verified / f'{FIRST}.mp4'
                guid = '00000000-0000-0000-0000-000000000001'
                other_guid = '00000000-0000-0000-0000-000000000002'
                name = {
                    'no-extension': 'arbitrary-name', 'wrong-guid': other_guid, 'path-only': 'arbitrary-name',
                    'source-id': f'{FIRST}_title.mp4', 'source-id-no-event': f'{FIRST}_title.mp4',
                    'source-id-start-only': f'{FIRST}_title.mp4', 'unmatched-event': f'{FIRST}_title.mp4',
                    'wrong-path-id': f'{SECOND}_title.mp4', 'partial': f'{FIRST}_title.mp4.crdownload',
                }.get(outcome, guid)
                stale = downloads.inbox / f'{FIRST}.mp4'
                stale.write_bytes(b'stale')
                sample = b'' if outcome == 'empty' else b'fixture'
                path = None
                no_file = outcome in ('missing-file', 'canceled')

                def activate(arm):
                    nonlocal path
                    arm()
                    settings = downloads.session.send.call_args.args[1]
                    self.assertEqual(settings['behavior'], 'allow')
                    path = Path(settings['downloadPath']) / name
                    self.assertEqual(path.parent.parent, downloads.inbox)
                    if not no_file:
                        path.write_bytes(sample)
                    if outcome in ('no-event', 'source-id-no-event'):
                        return
                    event = {'guid': guid, 'frameId': 'extension'}
                    if outcome not in ('no-name', 'path-only'):
                        event['suggestedFilename'] = {
                            'wrong-name-id': f'{SECOND}.mp4', 'unmatched-event': 'some-other-file.mp4',
                            'wrong-path-id': f'{FIRST}_title.mp4',
                        }.get(outcome, name)
                    if outcome != 'progress-only':
                        downloads.on_download_start(event)
                    if outcome == 'source-id-start-only':
                        return
                    if outcome == 'multiple':
                        downloads.on_download_start({'guid': other_guid})
                    state = {'in-progress': 'inProgress', 'partial': 'inProgress', 'canceled': 'canceled'}.get(outcome, 'completed')
                    progress = {'guid': guid, 'state': state}
                    if outcome in ('path-only', 'progress-only'):
                        progress['filePath'] = str(path)
                    if outcome == 'wrong-path':
                        progress['filePath'] = str(stale)
                    if outcome == 'size-mismatch':
                        progress['receivedBytes'] = len(sample) + 1
                    downloads.on_download_progress(progress)
                    if outcome == 'move-failed':
                        target.mkdir()

                with patch.object(app, 'check_risk'), patch.object(app, 'log'):
                    if expected:
                        with self.assertRaisesRegex(app.PluginDownloadError, expected):
                            downloads.capture_download(page, FIRST, target, activate)
                        self.assertFalse(target.is_file())
                        self.assertEqual(downloads.clicks_blocked, blocked)
                        self.assertEqual(path.exists(), not no_file)
                    else:
                        downloads.capture_download(page, FIRST, target, activate)
                        self.assertEqual(target.read_bytes(), sample)
                        self.assertFalse(path.exists())
                        self.assertFalse(downloads.clicks_blocked)
                self.assertEqual(stale.read_bytes(), b'stale')

    def test_a_partial_file_never_claims_and_old_events_do_not_pollute_next_attempt(self):
        with tempfile.TemporaryDirectory() as tmp:
            downloads = app.PluginVideoDownloads(MagicMock(), Path(tmp), timeout=0.1)
            downloads.download_stable_seconds = 0
            page = MagicMock(url='https://example.test/detail')
            previous_guid = '00000000-0000-0000-0000-000000000001'
            downloads.on_download_start({'guid': previous_guid})

            def activate(arm):
                arm()
                attempt = Path(downloads.session.send.call_args.args[1]['downloadPath'])
                final = attempt / f'{FIRST}.mp4'
                partial = attempt / f'{FIRST}.mp4.crdownload'
                final.write_bytes(b'first')
                partial.write_bytes(b'in-progress')
                downloads.on_download_progress({'guid': previous_guid, 'state': 'completed'})
                def finish(_):
                    self.assertFalse(target.exists())
                    partial.unlink()
                    page.wait_for_timeout.side_effect = None
                page.wait_for_timeout.side_effect = finish

            target = downloads.verified / f'{FIRST}.mp4'
            with patch.object(app, 'check_risk'), patch.object(app, 'log'):
                downloads.capture_download(page, FIRST, target, activate)
            self.assertEqual(target.read_bytes(), b'first')

    def test_extension_history_claims_generic_file_without_browser_events(self):
        extension_id = 'a' * 32
        for case, expected in (('complete', None), ('in_progress', 'download-incomplete'),
                ('multiple', 'download-multiple-candidates'), ('wrong-id', 'download-plugin-worker-unavailable'),
                ('missing-id', 'download-plugin-extension-id-missing'),
                ('unreadable', 'download-plugin-history-unavailable'), ('no-match', 'download-unattributed'),
                ('size-mismatch', 'download-file-size-mismatch')):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as tmp:
                configured_id = 'b' * 32 if case == 'wrong-id' else extension_id
                if case == 'missing-id':
                    configured_id = None
                downloads = app.PluginVideoDownloads(MagicMock(), Path(tmp), timeout=0.05,
                                                     plugin_extension_id=configured_id)
                downloads.download_completion_grace_seconds = 0
                downloads.download_stable_seconds = 0
                page = MagicMock(url='https://example.test/detail')
                worker = MagicMock(url=f'chrome-extension://{extension_id}/service_worker.js')
                other_worker = MagicMock(url=f'chrome-extension://{"c" * 32}/service_worker.js')
                page.context.service_workers = [worker, other_worker]
                target = downloads.verified / f'{FIRST}.mp4'

                def activate(arm):
                    arm()
                    attempt = Path(downloads.session.send.call_args.args[1]['downloadPath'])
                    path = attempt / 'download.mp4'
                    path.write_bytes(b'payload')
                    row = {'id': 101, 'filename': str(path),
                           'state': 'in_progress' if case == 'in_progress' else 'complete',
                           'bytesReceived': 8 if case == 'size-mismatch' else 7}
                    rows = [row, {**row, 'id': 100, 'filename': str(downloads.inbox / 'download.mp4')}]
                    if case == 'multiple':
                        rows.append({**row, 'id': 102, 'filename': str(attempt / 'second.mp4')})
                    worker.evaluate.return_value = None if case == 'unreadable' else rows[1:] if case == 'no-match' else rows

                with patch.object(app, 'check_risk'), patch.object(app, 'log'):
                    if expected:
                        with self.assertRaisesRegex(app.PluginDownloadError, expected):
                            downloads.capture_download(page, FIRST, target, activate)
                        self.assertEqual(downloads.clicks_blocked, case != 'size-mismatch')
                        self.assertFalse(target.exists())
                    else:
                        downloads.capture_download(page, FIRST, target, activate)
                        self.assertEqual(target.read_bytes(), b'payload')
                other_worker.evaluate.assert_not_called()
                if case in ('wrong-id', 'missing-id'):
                    worker.evaluate.assert_not_called()
                else:
                    self.assertEqual(worker.evaluate.call_args.args[1]['extensionId'], extension_id)

    def test_timeout_stops_clicks_on_this_page_and_the_next_product(self):
        with tempfile.TemporaryDirectory() as tmp:
            downloads = app.PluginVideoDownloads(MagicMock(), Path(tmp), timeout=0.01)
            page = MagicMock(url=app.DETAIL_URL.format(pid=PRODUCT['promotion_id']))
            downloads.on_failure = MagicMock()
            downloads.on_verified = MagicMock()
            activation = MagicMock(side_effect=lambda arm: arm())

            def download(tab, vid, _title, target):
                downloads.capture_download(tab, vid, target, activation)

            with patch.object(app, 'check_risk'), patch.object(downloads, 'download', side_effect=download) as start, \
                    patch.object(downloads, 'card_for_video', return_value=located_card()):
                downloads.download_page(page, [item(FIRST), item(SECOND)], {FIRST, SECOND}, PRODUCT)
                guid = '00000000-0000-0000-0000-000000000001'
                (downloads.inbox / guid).write_bytes(b'late')
                downloads.on_download_start({'guid': guid})
                downloads.on_download_progress({'guid': guid, 'state': 'completed'})
                other = {**PRODUCT, 'product_id': '3800000000000000003'}
                downloads.download_page(page, [item(THIRD)], {THIRD}, other)
                self.assertEqual(start.call_count, downloads.auto_recovery_attempts + 1)
            self.assertEqual(activation.call_count, downloads.auto_recovery_attempts + 1)
            downloads.on_verified.assert_not_called()
            self.assertEqual([call.args[2] for call in downloads.on_failure.call_args_list],
                             ['download-event-missing', 'download-session-blocked', 'download-session-blocked'])
            self.assertFalse(list(downloads.verified.iterdir()))

    def test_missing_callback_is_rebound_and_retried_during_normal_collection(self):
        with tempfile.TemporaryDirectory() as tmp:
            browser = MagicMock()
            downloads = app.PluginVideoDownloads(browser, Path(tmp))
            page = MagicMock(url=app.DETAIL_URL.format(pid=PRODUCT['promotion_id']))
            downloads.on_verified = MagicMock()
            calls = []

            def download(_page, video_id, _title, target):
                calls.append(video_id)
                if len(calls) == 1:
                    raise app.PluginDownloadError('download-event-missing')
                target.write_bytes(b'recovered')

            with patch.object(app, 'check_risk'), patch.object(downloads, 'download', side_effect=download), \
                    patch.object(downloads, 'wait_with_risk_checks'), patch.object(downloads, 'card_for_video', return_value=located_card()):
                downloads.download_page(page, [item(FIRST)], {FIRST}, PRODUCT)

            self.assertEqual(calls, [FIRST, FIRST])
            self.assertEqual((downloads.verified / f'{FIRST}.mp4').read_bytes(), b'recovered')
            downloads.on_verified.assert_called_once_with(PRODUCT['product_id'], FIRST)
            self.assertEqual(downloads.session_generation, 3)

    def test_detail_page_switch_rebinds_browser_download_callbacks(self):
        with tempfile.TemporaryDirectory() as tmp:
            browser = MagicMock()
            downloads = app.PluginVideoDownloads(browser, Path(tmp))
            page = MagicMock(url=app.DETAIL_URL.format(pid=PRODUCT['promotion_id']))
            downloads.ensure_page_binding(page)
            first_generation = downloads.session_generation

            downloads.notify_page_changed(page, 'detail-pagination:2')

            self.assertEqual(downloads.session_generation, first_generation + 1)
            self.assertEqual(browser.new_browser_cdp_session.call_count, 3)
            self.assertFalse(downloads.clicks_blocked)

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
    def test_page_messages_distinguish_retry_from_verification(self):
        with app.sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.environ['BUYIN_PLUGIN_TEST_CHROME'])
            try:
                page = browser.new_page()
                for text, expected in (('榜单加载失败，请稍后重试', app.PlatformRetryRequired),
                                       ('安全验证，请稍后重试', app.RiskControl)):
                    page.set_content(f'<p>{text}</p>')
                    with self.subTest(text=text), self.assertRaises(expected):
                        app.check_risk(page)
            finally:
                browser.close()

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

    def test_visible_buttons_without_preview_media_and_ambiguous_downloads(self):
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
                    ("ambiguous downloads", self.check_ambiguous_downloads),
                ):
                    with self.subTest(label=label):
                        case_root = root / label
                        case_root.mkdir()
                        check(browser, case_root)
            finally:
                context.close()

    def test_chromium_extension_history_without_cdp_download_events(self):
        with tempfile.TemporaryDirectory() as tmp, app.sync_playwright() as pw:
            executable = (pw.chromium.executable_path if Path(pw.chromium.executable_path).is_file()
                          else os.environ["BUYIN_PLUGIN_TEST_CHROME"])
            root = Path(tmp)
            extension = root / "extension"
            extension.mkdir()
            (extension / "manifest.json").write_text(json.dumps({
                "manifest_version": 3, "name": "Download test fixture", "version": "1.0",
                "background": {"service_worker": "worker.js"}, "permissions": ["downloads"],
            }), encoding="utf-8")
            (extension / "worker.js").write_text("chrome.runtime.onInstalled.addListener(() => {});", encoding="utf-8")
            profile = root / "profile"
            context = pw.chromium.launch_persistent_context(str(profile), headless=True,
                executable_path=executable, args=["--remote-debugging-port=0",
                    f"--disable-extensions-except={extension}", f"--load-extension={extension}"])
            try:
                port = int((profile / "DevToolsActivePort").read_text(encoding="ascii").splitlines()[0])
                browser = pw.chromium.connect_over_cdp(f"http://127.0.0.1:{port}")
                cdp_context = browser.contexts[0]
                worker = next((w for w in cdp_context.service_workers if w.url.endswith("/worker.js")), None)
                if worker is None:
                    worker = cdp_context.wait_for_event("serviceworker", predicate=lambda w: w.url.endswith("/worker.js"), timeout=5000)
                page = cdp_context.pages[0]
                extension_id = worker.url.split("/", 3)[2]
                with patch.object(app.PluginVideoDownloads, "on_download_start"), \
                        patch.object(app.PluginVideoDownloads, "on_download_progress"), patch.object(app, "log") as log:
                    downloads = app.PluginVideoDownloads(browser, root, timeout=8, plugin_extension_id=extension_id)
                    try:
                        target = downloads.verified / f"{FIRST}.mp4"

                        def activate(arm):
                            arm()
                            worker.evaluate("""() => chrome.downloads.download({
                                url: 'data:video/mp4,fixture', filename: 'download.mp4', saveAs: false
                            })""")

                        downloads.capture_download(page, FIRST, target, activate)
                        self.assertEqual(target.read_bytes(), b"fixture")
                        self.assertTrue(any("association=plugin-history" in call.args[0] for call in log.call_args_list))
                    finally:
                        downloads.close()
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
                  <button aria-label="下载视频" onclick="save('{THIRD}', 'arbitrary-name')">↓</button></div>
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
            self.assertEqual((downloads.verified / f"{THIRD}.mp4").read_text(), THIRD)
            self.assertEqual((downloads.inbox / "download.mp4").read_bytes(), b"stale")
            self.assertEqual(page.evaluate("JSON.stringify(window.clicks)"), json.dumps(
                [SECOND, FIRST, THIRD], separators=(",", ":")))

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

    def check_ambiguous_downloads(self, browser, root):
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
            def multiple_downloads(arm):
                arm()
                target_page.evaluate(save, "download.mp4")
                unrelated_page.evaluate(save, f"{THIRD}.mp4")

            with self.assertRaisesRegex(ValueError, "download-multiple-candidates"):
                downloads.capture_download(target_page, THIRD, target, multiple_downloads)
            self.assertFalse(target.exists())
            self.assertTrue(downloads.clicks_blocked)
        finally:
            target_page.close()
            unrelated_page.close()
            downloads.close()
