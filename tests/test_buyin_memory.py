import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

import buyin_memory as memory


class CollectorMemoryTests(unittest.TestCase):
    def snapshot(self, host_kb, limit=None, current=None, inactive=0):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / "cgroup"
            root.mkdir()
            meminfo = Path(directory) / "meminfo"
            meminfo.write_text(f"MemTotal: 8388608 kB\nMemAvailable: {host_kb} kB\n", encoding="utf8")
            if limit is not None:
                (root / "memory.max").write_text(str(limit), encoding="utf8")
                if current is not None:
                    (root / "memory.current").write_text(str(current), encoding="utf8")
                (root / "memory.stat").write_text(f"inactive_file {inactive}\n", encoding="utf8")
            return memory.memory_snapshot(meminfo=meminfo, cgroup_root=root)

    def test_uses_host_available_when_cgroup_is_unlimited(self):
        snapshot = self.snapshot(3 * 1024 * 1024)
        self.assertEqual(snapshot["availableBytes"], 3 * 1024 * memory.MIB)
        self.assertIsNone(snapshot["cgroupAvailableBytes"])

    def test_cgroup_limit_is_tighter_than_host_memory(self):
        snapshot = self.snapshot(8 * 1024 * 1024, 1024 * memory.MIB, 800 * memory.MIB, 100 * memory.MIB)
        self.assertEqual(snapshot["cgroupAvailableBytes"], 324 * memory.MIB)
        self.assertEqual(snapshot["availableBytes"], 324 * memory.MIB)

    def test_low_memory_fails_with_clear_error(self):
        snapshot = self.snapshot(8 * 1024 * 1024, 1024 * memory.MIB, 900 * memory.MIB, 0)
        self.assertEqual(snapshot["availableBytes"], 124 * memory.MIB)
        with self.assertRaisesRegex(RuntimeError, "BUYIN_COLLECTOR_LOW_MEMORY.*124 MB.*512 MB"):
            memory.require_collector_memory({"BUYIN_COLLECTOR_MIN_AVAILABLE_MB": "512"}, snapshot=snapshot)

    def test_environment_threshold_is_bounded(self):
        self.assertEqual(memory.min_available_bytes({"BUYIN_COLLECTOR_MIN_AVAILABLE_MB": "1"}), 128 * memory.MIB)
        self.assertEqual(memory.min_available_bytes({"BUYIN_COLLECTOR_MIN_AVAILABLE_MB": "999999"}), 65536 * memory.MIB)
        self.assertEqual(memory.min_available_bytes({}), 512 * memory.MIB)


if __name__ == "__main__":
    unittest.main()
