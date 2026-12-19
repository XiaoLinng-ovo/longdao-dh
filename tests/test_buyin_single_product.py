import importlib.util
import io
import json
import os
import queue
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("collector", Path(__file__).resolve().parents[1] / "scripts/buyin-single-product-collector.py")
collector = importlib.util.module_from_spec(spec)
spec.loader.exec_module(collector)


class CollectorPauseSignalTests(unittest.TestCase):
    def test_cli_distinguishes_retry_from_verification(self):
        source = SimpleNamespace(RiskControl=type('RiskControl', (Exception,), {}),
                                 PlatformRetryRequired=type('PlatformRetryRequired', (Exception,), {}))
        for exception, code in ((source.RiskControl, 'BUYIN_VERIFICATION_REQUIRED'),
                                (source.PlatformRetryRequired, 'BUYIN_PLATFORM_RETRY_REQUIRED')):
            with self.subTest(code=code), patch.dict(sys.modules, {'buyin_source': source}), \
                    patch.object(collector, 'main', side_effect=exception('请稍后重试')), \
                    patch.object(sys, 'stderr', new_callable=io.StringIO) as stderr:
                self.assertEqual(collector.run_cli(), 2)
                self.assertEqual(stderr.getvalue().splitlines(), [code, '请稍后重试'])


class RankingCheckpointTests(unittest.TestCase):
    @staticmethod
    def fixture(plans):
        calls = []

        def load(path):
            return json.loads(path.read_text(encoding='utf8')) if path.exists() else None

        def save(path, value):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(value), encoding='utf8')

        def collect(page, industry, args, subcategory, *, checkpoint):
            period = args.time_range
            calls.append(period)
            ids, exhausted = plans[period]
            products, snapshots = [], []
            for number, identity in enumerate(ids, 1):
                item = {'product_id': identity, 'promotion_id': f'p-{identity}'}
                products.append(item)
                snapshots.append({'page': number, 'has_more': not (exhausted and number == len(ids)),
                                  'video_ids': [f'v-{identity}'], 'products': [item]})
            checkpoint(products, {'validated': True, 'status': 'complete' if exhausted else 'incomplete',
                                  'pages': list(range(1, len(snapshots) + 1)), 'page_snapshots': snapshots,
                                  'source_exhausted': exhausted, 'incomplete_reason': 'next page timed out' if not exhausted else ''})
            return products

        return SimpleNamespace(load_json=load, save_json=save, collect_products=collect), calls

    def test_resume_reuses_completed_period_and_rebuilds_changed_ranking(self):
        for previously_seen in ('old', 'new'):
            with self.subTest(previously_seen=previously_seen), tempfile.TemporaryDirectory() as temp:
                out = Path(temp)
                plans = {'3': (['week'], True), '4': ([previously_seen], False)}
                source, calls = self.fixture(plans)
                args = {p: SimpleNamespace(time_range=p, level='3', sort='2', batch_date='2026-12-01', products=2) for p in plans}

                with self.assertRaisesRegex(RuntimeError, 'period=4;.*next page timed out'):
                    collector.collect_ranking_index(source, None, out, 20, 1000007741, args)
                self.assertFalse((out / 'index.json').exists())
                self.assertEqual(source.load_json(out / 'ranking/3.json')['collection']['status'], 'complete')
                partial = source.load_json(out / 'ranking/4.json')
                self.assertEqual(partial['collection']['status'], 'incomplete')
                self.assertEqual(partial['products'][0]['product_id'], previously_seen)

                plans.update({'3': (['changed-week'], True), '4': (['new', 'month-next'], True)})
                with patch('sys.stderr', new=io.StringIO()) as stderr:
                    index = collector.collect_ranking_index(source, None, out, 20, 1000007741, args)
                self.assertIn('ranking changed' if previously_seen == 'old' else 'verified 1 saved pages', stderr.getvalue())
                self.assertEqual(calls, ['3', '4', '4'])
                self.assertEqual([p['product_id'] for p in index['3']], ['week'])
                self.assertEqual([p['product_id'] for p in index['4']], ['new', 'month-next'])
                self.assertEqual(source.load_json(out / 'index.json'), index)

    def test_legacy_complete_index_is_reused_as_is(self):
        with tempfile.TemporaryDirectory() as temp:
            out = Path(temp)
            source, calls = self.fixture({})
            frozen = {'3': [{'product_id': 'legacy', 'promotion_id': 'p'}], '4': []}
            source.save_json(out / 'index.json', frozen)
            self.assertEqual(collector.collect_ranking_index(source, None, out, 20, 1000007741,
                                                            {'3': None, '4': None}), frozen)
            self.assertEqual(calls, [])


class CollectorProtocolTests(unittest.TestCase):
    def run_fixture(self, root, out, endpoint=None, env=None, reply='{"type":"ack","productId":"1"}\n', read_only=False):
        config = {"industries": "4", "subcategories": "1000003282", "productsPerTarget": 1,
                  "videosPerProduct": 1, "creatorLevel": "3", "sort": "2", "timeRanges": ["3"]}
        command = [sys.executable, "-X", "utf8", str(Path(collector.__file__)),
                   "--collector-root", str(root), "--config", json.dumps(config),
                   "--out-dir", str(out), "--batch-date", "2026-12-01"]
        if endpoint:
            command += ["--cdp-url", endpoint]
        if read_only:
            guard = """
import os, runpy, sys
root = os.path.normcase(os.path.abspath(sys.argv.pop(1)))
def audit(event, args):
    if event not in ('open', 'os.mkdir', 'os.remove', 'os.rmdir', 'os.rename'):
        return
    if event == 'open' and not (args[2] & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC)):
        return
    for path in (args[:2] if event == 'os.rename' else args[:1]):
        if isinstance(path, (str, bytes)):
            path = os.path.normcase(os.path.abspath(os.fsdecode(path)))
            if path == root or path.startswith(root + os.sep):
                raise PermissionError('source tree is read-only')
sys.addaudithook(audit)
script = sys.argv.pop(1)
sys.argv[0] = script
runpy.run_path(script, run_name='__main__')
"""
            command = command[:3] + ["-c", guard, str(root)] + command[3:]
        return subprocess.run(command, input=reply, env={**os.environ, **(env or {})},
                              capture_output=True, encoding="utf8", timeout=20)

    def fixture_paths(self, directory):
        root = Path(directory) / "source"
        root.mkdir()
        fixture = Path(__file__).parent / "fixtures" / "buyin" / "buyin_hot_video.py"
        shutil.copyfile(fixture, root / "buyin_hot_video.py")
        return root, Path(directory) / "output"

    def test_web_login_runs_with_all_source_writes_denied(self):
        with tempfile.TemporaryDirectory() as directory:
            root, out = self.fixture_paths(directory)
            result = self.run_fixture(root, out, "http://127.0.0.1:9876", read_only=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertFalse((root / ".chrome-profile").exists())
            self.assertEqual(json.loads((out / "committed.json").read_text(encoding="utf8")), ["1"])

    def test_expired_login_and_disconnected_browser_never_commit(self):
        for flag, reason in [("BUYIN_FIXTURE_LOGIN_EXPIRED", "Buyin login required"),
                             ("BUYIN_FIXTURE_CDP_FAILURE", "fixture browser disconnected")]:
            with self.subTest(flag=flag), tempfile.TemporaryDirectory() as directory:
                root, out = self.fixture_paths(directory)
                result = self.run_fixture(root, out, "http://127.0.0.1:9876", env={flag: "1"})
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(reason, result.stderr)
                self.assertFalse((out / "committed.json").exists())
                self.assertFalse((root / ".chrome-profile").exists())

    def test_lost_ack_keeps_pending_then_successful_retry_finishes(self):
        with tempfile.TemporaryDirectory() as directory:
            root, out = self.fixture_paths(directory)
            failed = self.run_fixture(root, out, "http://127.0.0.1:9876", reply="")
            self.assertNotEqual(failed.returncode, 0)
            self.assertTrue((out / "pending.json").is_file())
            self.assertFalse((out / "committed.json").exists())
            resumed = self.run_fixture(root, out, "http://127.0.0.1:9876")
            self.assertEqual(resumed.returncode, 0, resumed.stderr)
            self.assertFalse((out / "pending.json").exists())
            self.assertEqual(json.loads((out / "committed.json").read_text(encoding="utf8")), ["1"])

    def test_confirmed_empty_ranking_finishes_without_product_delivery(self):
        with tempfile.TemporaryDirectory() as directory:
            root, out = self.fixture_paths(directory)
            result = self.run_fixture(root, out, "http://127.0.0.1:9876", env={"BUYIN_FIXTURE_EMPTY_PERIODS": "3"}, reply="")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual([json.loads(line) for line in result.stdout.splitlines()],
                             [{"type": "done", "products": 0, "skipped": 0, "emptyPeriods": ["3"]}])
            self.assertFalse((out / "committed.json").exists())

    def test_unwritable_output_fails_before_collection(self):
        with tempfile.TemporaryDirectory() as directory:
            root, out = self.fixture_paths(directory)
            out.write_text("not a directory", encoding="utf8")
            result = self.run_fixture(root, out, "http://127.0.0.1:9876")
            self.assertNotEqual(result.returncode, 0)
            self.assertNotIn('"type": "product"', result.stdout)

    def test_web_login_does_not_write_legacy_profile(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / "source"
            root.mkdir()
            fixture = Path(__file__).parent / "fixtures" / "buyin" / "buyin_hot_video.py"
            shutil.copyfile(fixture, root / "buyin_hot_video.py")
            # A file at the profile path rejects mkdir even under elevated test users.
            profile = root / ".chrome-profile"
            profile.write_text("must not touch", encoding="utf8")
            out = Path(directory) / "output"
            result = self.run_fixture(root, out, "http://127.0.0.1:9876")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(profile.read_text(encoding="utf8"), "must not touch")
            self.assertEqual((out / "browser-endpoint.txt").read_text(encoding="utf8"), "http://127.0.0.1:9876")
            self.assertEqual(json.loads(result.stdout.splitlines()[-1]), {"type": "done", "products": 1, "skipped": 0})

    def test_incomplete_product_retries_three_times_then_continues(self):
        calls, bundles, skips, delays = [], [], [], []
        def collect(product):
            calls.append(product['product_id'])
            if product['product_id'] == '1':
                raise collector.ProductCollectionIncomplete('4', 'product metrics missing')
            return {'productId': product['product_id']}
        completed, skipped = set(), set()
        collector.collect_sequence([{'product_id': '1'}, {'product_id': '2'}], completed,
            collect, bundles.append, lambda _: None, skipped, skips.append, delays.append)
        self.assertEqual(calls, ['1', '1', '1', '2'])
        self.assertEqual(delays, [2, 4])
        self.assertEqual(completed, {'2'})
        self.assertEqual(skipped, {'1'})
        self.assertEqual(bundles, [{'productId': '2'}])
        self.assertEqual(skips, [{'type': 'skipped', 'productId': '1', 'attempts': 3,
                                 'timeRange': '4', 'reason': 'product metrics missing'}])

    def test_transient_incomplete_product_succeeds_without_skip(self):
        attempts, committed, skipped = [], [], []
        def collect(product):
            attempts.append(1)
            if len(attempts) == 1:
                raise collector.ProductCollectionIncomplete('3', 'product metrics missing')
            return {'productId': '1'}
        collector.collect_sequence([{'product_id': '1'}], set(), collect, committed.append,
            lambda _: None, set(), skipped.append, lambda _: None)
        self.assertEqual(len(attempts), 2)
        self.assertEqual(len(committed), 1)
        self.assertEqual(skipped, [])

    def test_session_and_database_failures_are_not_retried_or_skipped(self):
        for failure in ['Buyin login required', 'Target page, context or browser has been closed', 'risk control']:
            calls, skips = [], []
            def collect(product):
                calls.append(1)
                raise RuntimeError(failure)
            with self.assertRaises(RuntimeError):
                collector.collect_sequence([{'product_id': '1'}, {'product_id': '2'}], set(), collect,
                    lambda _: None, lambda _: None, set(), skips.append, lambda _: None)
            self.assertEqual(len(calls), 1)
            self.assertEqual(skips, [])

    def test_confirmed_skips_are_not_collected_again(self):
        calls = []
        collector.collect_sequence([{'product_id': '1'}], set(), calls.append,
            calls.append, calls.append, {'1'}, calls.append)
        self.assertEqual(calls, [])

    def test_lost_skip_ack_replays_pending_skip_before_resuming(self):
        with tempfile.TemporaryDirectory() as directory:
            root, out = self.fixture_paths(directory)
            failed = self.run_fixture(root, out, 'http://127.0.0.1:9876',
                                      env={'BUYIN_FIXTURE_INCOMPLETE_FIRST': '1'}, reply='')
            self.assertNotEqual(failed.returncode, 0)
            self.assertEqual(json.loads((out / 'pending.json').read_text())['type'], 'skipped')
            self.assertFalse((out / 'skipped.json').exists())
            resumed = self.run_fixture(root, out, 'http://127.0.0.1:9876')
            self.assertEqual(resumed.returncode, 0, resumed.stderr)
            self.assertEqual(json.loads((out / 'skipped.json').read_text()), ['1'])
            self.assertFalse((out / 'committed.json').exists())
            self.assertEqual(json.loads(resumed.stdout.splitlines()[-1]), {'type': 'done', 'products': 0, 'skipped': 1})

    def test_standalone_collection_creates_owned_profile(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / "source"
            root.mkdir()
            fixture = Path(__file__).parent / "fixtures" / "buyin" / "buyin_hot_video.py"
            shutil.copyfile(fixture, root / "buyin_hot_video.py")
            result = self.run_fixture(root, Path(directory) / "output")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue((root / ".chrome-profile").is_dir())

    def test_next_product_waits_for_successful_ack(self):
        events = []
        waiting = threading.Event()
        acks = queue.Queue()

        class Incoming:
            def readline(self):
                waiting.set()
                return acks.get(timeout=5)

        def collect(product):
            events.append("collect:" + product["product_id"])
            return {"type": "product", "productId": product["product_id"], "periods": []}

        def commit(bundle):
            collector.deliver(bundle, None, lambda *_: None, Incoming(), io.StringIO())
            events.append("committed:" + bundle["productId"])

        errors = []
        def work():
            try:
                collector.collect_sequence([{"product_id": "1"}, {"product_id": "2"}], set(), collect, commit, lambda *_: None)
            except Exception as exc:
                errors.append(exc)
        thread = threading.Thread(target=work)
        thread.start()
        self.assertTrue(waiting.wait(2))
        self.assertEqual(events, ["collect:1"])
        acks.put(json.dumps({"type": "ack", "productId": "1"}))
        # Only a matching commit ACK permits collection of the next product.
        acks.put(json.dumps({"type": "ack", "productId": "2"}))
        thread.join(3)
        self.assertFalse(thread.is_alive())
        self.assertFalse(errors)
        self.assertEqual(events, ["collect:1", "committed:1", "collect:2", "committed:2"])

    def test_rejected_or_lost_ack_stops_before_next_product(self):
        for reply in ["", '{"type":"error"}', '{"type":"ack","productId":"wrong"}']:
            collected = []
            def collect(product):
                collected.append(product["product_id"])
                return {"productId": product["product_id"]}
            def commit(bundle):
                collector.deliver(bundle, None, lambda *_: None, io.StringIO(reply), io.StringIO())
            with self.assertRaises(RuntimeError):
                collector.collect_sequence([{"product_id": "1"}, {"product_id": "2"}], set(), collect, commit, lambda *_: None)
            self.assertEqual(collected, ["1"])

    def test_committed_checkpoint_skips_previous_product(self):
        collected = []
        collector.collect_sequence([{"product_id": "1"}, {"product_id": "2"}], {"1"},
            lambda p: collected.append(p["product_id"]), lambda _: None, lambda _: None)
        self.assertEqual(collected, ["2"])


if __name__ == "__main__":
    unittest.main()
