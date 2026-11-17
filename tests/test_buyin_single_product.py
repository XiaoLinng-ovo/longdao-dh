import importlib.util
import io
import json
import queue
import threading
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("collector", Path(__file__).resolve().parents[1] / "scripts/buyin-single-product-collector.py")
collector = importlib.util.module_from_spec(spec)
spec.loader.exec_module(collector)


class CollectorProtocolTests(unittest.TestCase):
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
