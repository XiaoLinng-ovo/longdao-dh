import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { downloadBuyinVideo, VideoBrowserInteractionRequired } from '../apps/server/src/modules/buyin-video-downloader.js';

test('server browser extractor validates identity, handles challenges and disconnects without closing the owned browser', {timeout: 120000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'archive-browser-test-'));
  const context = await chromium.launchPersistentContext(root, {channel: 'chrome', headless: true,
    args: ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0']});
  try {
    const {readFile} = await import('node:fs/promises');
    const port = (await readFile(join(root, 'DevToolsActivePort'), 'utf8')).split('\n')[0];
    const endpoint = 'http://127.0.0.1:' + port;
    let state = 'success';
    await context.route('**/*', async route => {
      if (new URL(route.request().url()).hostname !== 'www.douyin.com') return route.abort();
      if (route.request().url().includes('/aweme/')) {
        if (state === 'detail-challenge' || state === 'detail-player-challenge') {
          await route.request().frame().evaluate(() => {document.body.textContent = '安全验证';});
          if (state === 'detail-challenge') return route.fulfill({json: {status_code: 1}});
        }
        return route.fulfill({json: {status_code: 0, aweme_detail: {aweme_id: state === 'mismatch' ? '999' : '123456', video: {play_addr: {url_list: ['https://media.example.com/original.mp4']}}}}});
      }
      const fixtures: Record<string, string> = {
        'late-challenge': '<body>Loading<script>setTimeout(()=>document.body.textContent="安全验证",200)</script></body>',
        'player-challenge': '<body><video></video>请完成下列验证</body>',
        'detail-challenge': '<body><video></video></body>',
        'detail-player-challenge': '<body><video></video></body>',
        'late-player': '<body><script>window.SSR_RENDER_DATA={app:{videoDetail:{awemeId:"123456",video:{playApi:"https://media.example.com/original.mp4"}}}};setTimeout(()=>document.body.append(document.createElement("video")),200)</script></body>',
        'empty': '<body>Video unavailable</body>',
        'redirect': '<body><script>location.replace("/account/login")</script></body>',
        'container-challenge': '<body><video></video><div id="captcha_container" style="width:200px;height:100px"></div></body>',
      };
      if (state === 'redirect' && new URL(route.request().url()).pathname === '/account/login') return route.fulfill({contentType: 'text/html', body: '<body>Account access</body>'});
      if (fixtures[state]) return route.fulfill({contentType: 'text/html; charset=utf-8', body: fixtures[state]});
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
    for (const scenario of ['late-challenge', 'player-challenge', 'detail-challenge', 'detail-player-challenge', 'redirect', 'container-challenge']) {
      await t.test(`recognizes ${scenario} without downloading media`, async () => {
        state = scenario;
        await assert.rejects(downloadBuyinVideo(endpoint, 'https://www.douyin.com/video/123456', read), VideoBrowserInteractionRequired);
        assert.equal(downloads, 1);
      });
    }
    await t.test('ordinary player timeout remains a timeout with a bounded total wait', async () => {
      state = 'empty';
      const started = Date.now();
      await assert.rejects(downloadBuyinVideo(endpoint, 'https://www.douyin.com/video/123456', read), error => {
        assert.ok(error instanceof Error);
        assert.ok(!(error instanceof VideoBrowserInteractionRequired));
        assert.match(error.name, /Timeout/);
        return true;
      });
      assert.ok(Date.now() - started < 22000, 'polling must not reset the 15 second deadline');
      assert.equal(downloads, 1);
    });
    await t.test('rechecks verification when the media download fails', async () => {
      state = 'success';
      const failure = new Error('fixture media failure');
      await assert.rejects(downloadBuyinVideo(endpoint, 'https://www.douyin.com/video/123456', async () => {
        const page = context.pages().find(page => page.url().includes('/video/123456'))!;
        await page.evaluate(() => {document.body.textContent = '安全验证';});
        throw failure;
      }), VideoBrowserInteractionRequired);
    });
    await t.test('preserves the original media error without verification evidence', async () => {
      state = 'success';
      const failure = new Error('fixture network failure');
      await assert.rejects(downloadBuyinVideo(endpoint, 'https://www.douyin.com/video/123456', async () => {throw failure;}), error => error === failure);
    });
    await t.test('preserves errors when the extractor page has already closed', async () => {
      state = 'success';
      const failure = new Error('Target page, context or browser has been closed');
      await assert.rejects(downloadBuyinVideo(endpoint, 'https://www.douyin.com/video/123456', async () => {
        await context.pages().find(page => page.url().includes('/video/123456'))!.close();
        throw failure;
      }), error => error === failure);
      const page = await context.newPage(); await page.close();
    });
    await t.test('generic login button and hidden challenge do not block a recovered video', async () => {
      state = 'late-player';
      assert.equal((await downloadBuyinVideo(endpoint, 'https://www.douyin.com/video/123456', read)).toString(), 'synthetic-video');
      await context.unroute('**/*');
      await context.route('**/*', route => route.fulfill({contentType: 'text/html; charset=utf-8', body: '<body><button>登录</button><div id="captcha_container" style="display:none">安全验证</div><div style="opacity:0"><div id="captcha-verify-container" style="width:200px;height:100px"></div></div><video></video><script>window.SSR_RENDER_DATA={app:{videoDetail:{awemeId:"123456",video:{playApi:"https://media.example.com/original.mp4"}}}}</script></body>'}));
      assert.equal((await downloadBuyinVideo(endpoint, 'https://www.douyin.com/video/123456', read)).toString(), 'synthetic-video');
      assert.equal(downloads, 3);
      assert.equal(context.pages().length, 1, 'all extractor tabs must be closed');
    });
  } finally {await context.close(); await rm(root, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});}
});
