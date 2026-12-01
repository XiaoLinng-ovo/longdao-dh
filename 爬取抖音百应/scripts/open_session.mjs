/**
 * 打开带登录态的百应窗口，人工扫码登录后登录态写入 .chrome-profile/。
 * 后续脚本直接复用该 profile，不需要重复登录。
 */
import { openBuyinPage, waitForLogin } from '../src/browser.mjs';
import { LOGIN_URL, TARGET_URL, OUTPUT_DIR } from '../src/config.mjs';
import fs from 'node:fs';
import path from 'node:path';

const { context, page } = await openBuyinPage();

// 记录完整跳转链，用来确认到底落在哪个域
page.on('framenavigated', (frame) => {
  if (frame === page.mainFrame()) console.log(`[导航] ${frame.url()}`);
});

const shotDir = path.join(OUTPUT_DIR, 'logs');
fs.mkdirSync(shotDir, { recursive: true });

await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});

console.log(`[登录入口] ${LOGIN_URL}`);
console.log('窗口已打开。请在该窗口扫码登录巨量百应。');

const timeoutMinutes = Number(process.env.LOGIN_TIMEOUT_MIN || 30);
const ok = await waitForLogin(page, {
  timeoutMinutes,
  onLoginPage: async (p) => {
    console.log(`[截图] 页面标题: ${await p.title().catch(() => '')}`);
    await p.screenshot({ path: path.join(shotDir, 'login_page.png'), fullPage: false }).catch(() => {});
    console.log(`[截图] 已保存到 output/logs/login_page.png`);
  },
});
if (ok) {
  console.log('已检测到登录态，正在打开目标页校验...');
  await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(6000);
  const title = await page.title().catch(() => '');
  const bodyLen = await page
    .evaluate(() => (document.body ? document.body.innerText.length : 0))
    .catch(() => 0);
  console.log(`[校验] URL: ${page.url()}`);
  console.log(`[校验] 标题: ${title} | 正文长度: ${bodyLen}`);
  await page
    .screenshot({ path: path.join(shotDir, 'after_login.png'), fullPage: false })
    .catch(() => {});
  console.log('[校验] 截图已保存到 output/logs/after_login.png');
} else {
  console.log('等待登录超时，可重新运行 npm run login');
}

await context.close().catch(() => {});
process.exit(ok ? 0 : 1);
