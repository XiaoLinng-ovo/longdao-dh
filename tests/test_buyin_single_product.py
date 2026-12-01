import importlib.util
import io
import json
import queue
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("collector", Path(__file__).resolve().parents[1] / "scripts/buyin-single-product-collector.py")
collector = importlib.util.module_from_spec(spec)
spec.loader.exec_module(collector)


class CollectorProtocolTests(unittest.TestCase):
    def run_fixture(self, root, out, endpoint=None):
        config = {"industries": "4", "subcategories": "1000003282", "productsPerTarget": 1,
                  "videosPerProduct": 1, "creatorLevel": "3", "sort": "2", "timeRanges": ["3"]}
        command = [sys.executable, "-X", "utf8", str(Path(collector.__file__)),
                   "--collector-root", str(root), "--config", json.dumps(config),
                   "--out-dir", str(out), "--batch-date", "2026-12-01"]
        if endpoint:
            command += ["--cdp-url", endpoint]
        return subprocess.run(command, input='{"type":"ack","productId":"1"}\n',
                              capture_output=True, encoding="utf8", timeout=20)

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
            self.assertEqual(json.loads(result.stdout.splitlines()[-1]), {"type": "done", "products": 1})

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
