import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class BuyinRuntimeTests(unittest.TestCase):
    def run_probe(self, source, out, scripts=ROOT / "scripts"):
        result = subprocess.run([
            sys.executable, "-X", "utf8", str(ROOT / "scripts/check-buyin-runtime.py"),
            "--collector-root", str(source), "--runs-dir", str(out),
            "--scripts-root", str(scripts), "--skip-browser",
        ], capture_output=True, encoding="utf8", timeout=20)
        return result, json.loads(result.stdout)

    def test_skipping_browser_never_claims_full_readiness(self):
        with tempfile.TemporaryDirectory() as directory:
            result, report = self.run_probe(ROOT / "tests/fixtures/buyin", Path(directory) / "out")
            self.assertEqual(result.returncode, 1)
            self.assertEqual(report["status"], "not-ready")
            self.assertFalse(report["accountCollectionVerified"])
            self.assertEqual(report["checks"][-1]["status"], "skipped")
            self.assertTrue(all(check["status"] == "passed" for check in report["checks"][:-1]))
            self.assertEqual(list((Path(directory) / "out").iterdir()), [])

    def test_missing_runtime_scripts_fail_the_probe(self):
        with tempfile.TemporaryDirectory() as directory:
            result, report = self.run_probe(ROOT / "tests/fixtures/buyin", Path(directory) / "out", Path(directory) / "missing")
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(next(item for item in report["checks"] if item["name"] == "collector-and-bridge-scripts")["status"], "failed")

    def test_output_that_is_not_a_directory_fails_the_probe(self):
        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory) / "blocked"
            out.write_text("blocked", encoding="utf8")
            result, report = self.run_probe(ROOT / "tests/fixtures/buyin", out)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(next(item for item in report["checks"] if item["name"] == "output-write-and-rename")["status"], "failed")


if __name__ == "__main__":
    unittest.main()
