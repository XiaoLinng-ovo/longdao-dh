import importlib.util
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("browser_login", Path(__file__).resolve().parents[1] / "scripts/buyin-browser-login.py")
login = importlib.util.module_from_spec(spec)
spec.loader.exec_module(login)


class BrowserLoginTests(unittest.TestCase):
    def test_requires_exact_buyin_host_and_non_login_path(self):
        self.assertTrue(login.authenticated_url("https://buyin.jinritemai.com/dashboard/inspiration-center/hot-video"))
        for url in [
            "https://buyin.jinritemai.com/mpa/account/login?type=24",
            "https://buyin.jinritemai.com/dashboard/login",
            "https://buyin.jinritemai.com/verify",
            "https://buyin.jinritemai.com.evil.invalid/dashboard",
            "https://sso.douyin.com/dashboard",
        ]:
            self.assertFalse(login.authenticated_url(url), url)


if __name__ == "__main__":
    unittest.main()
