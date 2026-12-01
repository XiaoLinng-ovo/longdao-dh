import fs from 'node:fs';
import { chromium } from 'playwright';
import { PROFILE_DIR, LOGIN_URL } from './config.mjs';

export function launchArgs() {
  return ['--disable-blink-features=AutomationControlled', '--disable-popup-blocking'];
}

/**
 * 复用本地持久化 Chrome profile 打开百应，登录态留在 profile 里。
 * 不做任何登录绕过，首次需要人工扫码。
 */
export async function openBuyinPage({ headless = false } = {}) {
  fs.mkdirSync(PROFILE_DIR, { recursive: true });

  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless,
    channel: 'chrome',
    viewport: null,
    slowMo: 80,
    args: [...launchArgs(), headless ? '--start-minimized' : '--start-maximized'],
  });

  const pages = context.pages();
  const page =
    pages.find((p) => p.url().includes('buyin.jinritemai.com')) ||
    pages[0] ||
    (await context.newPage());

  await page.bringToFront().catch(() => {});
  if (!page.url().includes('buyin.jinritemai.com')) {
    // 入口走百应登录页；未登录时直接进 dashboard 会被弹到抖音电商营销站
    await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  }

  return { context, page };
}

export async function waitForLogin(page, { timeoutMinutes = 30, onLoginPage } = {}) {
  const deadline = Date.now() + timeoutMinutes * 60 * 1000;
  let tick = 0;
  let sawLoginPage = false;
  while (Date.now() < deadline) {
    let url;
    try {
      url = page.url();
    } catch {
      console.log('浏览器窗口已被关闭。');
      return false;
    }
    const loggedIn =
      url.includes('buyin.jinritemai.com') && !/passport|sso|account\/login|\/mpa\//i.test(url);
    tick += 1;
    if (tick % 4 === 1) console.log(`[状态] ${new Date().toLocaleTimeString('zh-CN')} ${url}`);
    if (loggedIn) {
      const text = await page
        .evaluate(() => (document.body ? document.body.innerText : ''))
        .catch(() => '');
      if (text && text.length > 200) return true;
    } else if (!sawLoginPage && onLoginPage) {
      sawLoginPage = true;
      console.log(`[登录页] 当前落地在非百应页面: ${url}`);
      await onLoginPage(page).catch(() => {});
    }
    await page.waitForTimeout(3000);
  }
  return false;
}
