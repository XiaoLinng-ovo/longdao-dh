import { chromium } from 'playwright';
import { downloadBuyinPythonMedia } from '../infrastructure/buyin-python-media.js';
import { mediaFromDetail, videoIdFromUrl } from '../infrastructure/douyin-player-media.js';

export class VideoBrowserInteractionRequired extends Error {}

export async function downloadBuyinVideo(endpoint: string, sourceUrl: string, download = downloadBuyinPythonMedia): Promise<Buffer> {
  const url = new URL(sourceUrl);
  const expectedId = videoIdFromUrl(sourceUrl);
  if (!expectedId || url.hostname !== 'www.douyin.com') throw new Error('视频链接不受支持');
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint)) throw new Error('浏览器连接地址不受支持');
  // This is a connection to the private login manager, not an owned browser.
  const browser = await chromium.connectOverCDP(endpoint, {timeout: 10000});
  let page;
  try {
    const context = browser.contexts()[0];
    if (!context) throw new Error('登录浏览器不可用');
    page = await context.newPage();
    await page.goto(`https://www.douyin.com/video/${expectedId}`, {waitUntil: 'domcontentloaded', timeout: 45000});
    const text = await page.locator('body').innerText({timeout: 10000});
    if (/passport\.douyin\.com|\/(?:login|signin)(?:[/?#]|$)/i.test(page.url())
      || /请先登录|登录已失效|登录后免费畅享|请完成.{0,8}验证|拖动滑块|验证后继续访问|访问过于频繁|安全验证/.test(text)) {
      throw new VideoBrowserInteractionRequired('需要在网页完成登录或验证');
    }
    await page.locator('video').first().waitFor({state: 'attached', timeout: 15000});
    if (videoIdFromUrl(page.url()) !== expectedId) throw new Error('视频页面编号不匹配，拒绝下载推荐视频');
    const ssr = await page.evaluate(() => (window as any).SSR_RENDER_DATA?.app?.videoDetail ?? null);
    let mediaUrl = mediaFromDetail(ssr, expectedId);
    if (!mediaUrl) {
      const detail = await page.evaluate(async id => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10000);
        try {
          const response = await fetch('/aweme/v1/web/aweme/detail/?aweme_id=' + id + '&aid=6383&channel=channel_pc_web&device_platform=webapp',
            {credentials: 'include', signal: controller.signal});
          const data = await response.json();
          return data.status_code === 0 ? data.aweme_detail : null;
        } catch { return null; } finally { clearTimeout(timer); }
      }, expectedId);
      mediaUrl = mediaFromDetail(detail, expectedId);
    }
    if (!mediaUrl) throw new Error('视频不可访问或未返回编号匹配的完整媒体文件');
    const agent = await page.evaluate(() => navigator.userAgent);
    return await download(mediaUrl, page.url(), agent);
  } finally {
    await page?.close().catch(() => undefined);
    // For connectOverCDP, close disconnects this client; the Python driver owns Chrome.
    await browser.close().catch(() => undefined);
  }
}
