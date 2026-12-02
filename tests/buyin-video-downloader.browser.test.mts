import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { downloadBuyinVideo, VideoBrowserInteractionRequired } from '../apps/server/src/modules/buyin-video-downloader.js';

test('server browser extractor validates identity, handles challenges and disconnects without closing the owned browser', {timeout: 90000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'archive-browser-test-'));
  const context = await chromium.launchPersistentContext(root, {channel: 'chrome', headless: true,
    args: ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0']});
  try {
    const {readFile} = await import('node:fs/promises');
    const port = (await readFile(join(root, 'DevToolsActivePort'), 'utf8')).split('\n')[0];
    const endpoint = 'http://127.0.0.1:' + port;
    let state = 'success';
    await context.route('https://www.douyin.com/**', async route => {
      if (route.request().url().includes('/aweme/')) return route.fulfill({json: {status_code: 0, aweme_detail: {aweme_id: state === 'mismatch' ? '999' : '123456', video: {play_addr: {url_list: ['https://media.example.com/original.mp4']}}}}});
      return route.fulfill({contentType: 'text/html; charset=utf-8', body: state === 'challenge' ? '<body>安全验证</body>' : `<body><video></video><script>window.SSR_RENDER_DATA={app:{videoDetail:{awemeId:'${state === 'mismatch' ? '999' : '123456'}',video:{playApi:'https://media.example.com/original.mp4'}}}}</script></body>`});
    });
    let downloads = 0;
    const read = async (url: string, referer: string) => {downloads++; assert.equal(url, 'https://media.example.com/original.mp4'); assert.match(referer, /123456/); return Buffer.from('synthetic-video');};
    await t.test('extracts matching media and keeps the login browser alive', async () => {
      const bytes = await downloadBuyinVideo(endpoint, 'https://www.douyin.com/video/123456', read);
      assert.equal(bytes.toString(), 'synthetic-video');
      const page = await context.newPage(); await page.close();
    });
    await t.test('never downloads a recommended video with another ID', async () => {
      state = 'mismatch';
      await assert.rejects(downloadBuyinVideo(endpoint, 'https://www.douyin.com/video/123456', read), /编号匹配/);
      assert.equal(downloads, 1);
    });
    await t.test('requests interactive verification instead of treating a login page as video', async () => {
      state = 'challenge';
      await assert.rejects(downloadBuyinVideo(endpoint, 'https://www.douyin.com/video/123456', read), VideoBrowserInteractionRequired);
      assert.equal(downloads, 1);
    });
  } finally {await context.close(); await rm(root, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});}
});
