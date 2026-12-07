"""Login navigation resilience, without visiting a third-party login page."""
import importlib.util
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, Mock

from playwright.async_api import Error, TimeoutError

spec = importlib.util.spec_from_file_location('login_driver', Path(__file__).parents[1] / 'scripts/buyin-browser-login.py')
driver = importlib.util.module_from_spec(spec)
spec.loader.exec_module(driver)


class LoginProbeTests(unittest.IsolatedAsyncioTestCase):
    def fixture(self):
        page = Mock()
        page.url = driver.DOUYIN_LOGIN_URL
        page.is_closed.return_value = False
        body = Mock(inner_text=AsyncMock(return_value='Home'))
        video = Mock(evaluate_all=AsyncMock(return_value=True))
        page.locator.side_effect = lambda name: body if name == 'body' else video
        context = Mock(cookies=AsyncMock(return_value=[{'name': 'sessionid', 'value': 'fixture-only'}]))
        return page, context, body, video

    async def test_navigation_errors_keep_session_alive_and_next_probe_recovers(self):
        for failure in (Error('Execution context was destroyed'), TimeoutError('body is not ready')):
            page, context, body, _ = self.fixture()
            body.inner_text.side_effect = [failure, 'Home']
            self.assertFalse(await driver.douyin_authenticated(page, context))
            self.assertTrue(await driver.douyin_authenticated(page, context))

    async def test_navigation_during_cookie_or_video_probe_is_retryable(self):
        page, context, _, video = self.fixture()
        context.cookies.side_effect = [Error('navigation'), [{'name': 'sessionid', 'value': 'fixture-only'}]]
        self.assertFalse(await driver.douyin_authenticated(page, context))
        page.url = 'https://www.douyin.com/video/123456'
        video.evaluate_all.side_effect = Error('navigation')
        self.assertFalse(await driver.douyin_authenticated(page, context, challenge=True))

    async def test_verification_pass_without_account_cookie_is_not_login(self):
        page, context, _, video = self.fixture()
        context.cookies.return_value = []
        self.assertFalse(await driver.douyin_authenticated(page, context))
        video.evaluate_all.assert_not_awaited()

    async def test_expired_challenge_video_does_not_require_playback_or_another_scan(self):
        for message in ('你要找的视频不存在', '你要找的视频不见了', '该视频已被作者删除'):
            page, context, body, video = self.fixture()
            body.inner_text.return_value = message
            video.evaluate_all.return_value = False
            self.assertTrue(await driver.douyin_authenticated(page, context, challenge=True))
            video.evaluate_all.assert_not_awaited()
            context.cookies.return_value = []
            self.assertFalse(await driver.douyin_authenticated(page, context, challenge=True))
            context.cookies.return_value = [{'name': 'sessionid', 'value': 'fixture-only'}]
            body.inner_text.return_value = message + '\n安全验证'
            self.assertFalse(await driver.douyin_authenticated(page, context, challenge=True))

    async def test_closed_browser_is_not_reported_as_transient_navigation(self):
        page, context, body, _ = self.fixture()
        page.is_closed.return_value = True
        body.inner_text.side_effect = Error('page closed')
        with self.assertRaises(Error):
            await driver.douyin_authenticated(page, context)

    async def test_challenge_and_host_checks_remain_required(self):
        page, context, body, video = self.fixture()
        body.inner_text.return_value = '安全验证'
        self.assertFalse(await driver.douyin_authenticated(page, context))
        body.inner_text.return_value = 'Home'
        video.evaluate_all.return_value = False
        # A completed official challenge can redirect the shared page home;
        # that redirect must not force another scan or login navigation.
        self.assertTrue(await driver.douyin_authenticated(page, context, challenge=True))
        page.url = 'https://example.invalid/'
        self.assertFalse(await driver.douyin_authenticated(page, context))


if __name__ == '__main__':
    unittest.main()
