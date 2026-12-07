"""Exercise the production input driver on a local, non-verification surface."""
import asyncio
import importlib.util
from pathlib import Path

from playwright.async_api import async_playwright

spec = importlib.util.spec_from_file_location('login_driver', Path(__file__).parents[1] / 'scripts/buyin-browser-login.py')
driver = importlib.util.module_from_spec(spec)
spec.loader.exec_module(driver)


async def main():
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(channel='chrome', headless=True)
        try:
            page = await browser.new_page(viewport={'width': 1440, 'height': 900})
            await page.set_content('''<input type="range" min="0" max="100" value="0"
                style="position:absolute;left:100px;top:100px;width:400px">
                <script>window.events=[];for(const type of ['mousedown','mousemove','mouseup'])
                document.addEventListener(type,event=>events.push({type,x:event.clientX,buttons:event.buttons}));</script>''')
            pointer = driver.RemotePointer(page)
            await pointer.handle({'phase': 'down', 'x': 110, 'y': 110})
            await pointer.handle({'phase': 'move', 'x': 300, 'y': 110})
            value = int(await page.locator('input').input_value())
            assert 40 <= value <= 60, value
            assert pointer.pressed, 'range must change before release'
            await pointer.handle({'phase': 'up', 'x': 490, 'y': 110})
            assert int(await page.locator('input').input_value()) >= 95
            assert not pointer.pressed
            await pointer.handle({'phase': 'down', 'x': 300, 'y': 110})
            await pointer.handle({'phase': 'cancel'})
            assert not pointer.pressed
            events = await page.evaluate('events')
            assert sum(event['type'] == 'mouseup' for event in events) == 2
            assert any(event['type'] == 'mousemove' and event['buttons'] == 1 for event in events)
            print('PASS real Chrome: live movement before release, final position, cancellation')

            # The login-entry helper is exercised on ordinary local DOM only.
            driver.DOUYIN_LOGIN_URL = 'http://127.0.0.1:8765/'
            await page.route('http://127.0.0.1:8765/**', lambda route: route.fulfill(
                content_type='text/html', body='<body></body>'))
            await page.goto(driver.DOUYIN_LOGIN_URL)
            entry = '<button onclick="window.clicked=(window.clicked||0)+1">登录</button>'
            await page.set_content(entry)
            assert await driver.open_douyin_login(page)
            assert await page.evaluate('window.clicked') == 1
            for marker in ('扫码登录', '验证码登录', '密码登录', '请完成下列验证', '拖动滑块', '安全验证'):
                await page.set_content(entry + '<p>' + marker + '</p>')
                assert not await driver.open_douyin_login(page), marker
            await page.set_content('<button hidden>登录</button><a href="#" onclick="window.clicked++">登录</a>')
            assert await driver.open_douyin_login(page), 'use visible login entry, not a hidden duplicate'
            await page.set_content('<span>Home</span>')
            assert not await driver.open_douyin_login(page)
            driver.DOUYIN_LOGIN_URL = 'https://www.douyin.com/'
            await page.set_content(entry)
            assert not await driver.open_douyin_login(page), 'do not click on another host'
            print('PASS login entry: visible button/link, no duplicate login dialog, no verification interaction, host restriction')
        finally:
            await browser.close()


asyncio.run(main())
