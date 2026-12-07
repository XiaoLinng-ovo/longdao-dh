import { chromium, type Page } from 'playwright';
import { downloadBuyinPythonMedia } from '../infrastructure/buyin-python-media.js';
import { mediaFromDetail, videoIdFromUrl } from '../infrastructure/douyin-player-media.js';

export class VideoBrowserInteractionRequired extends Error {}
export class VideoSourceUnavailable extends Error {}

// Runs in the page for both polling and failure classification; verification takes precedence over a player.
export function videoPageState(): false | 'interaction' | 'unavailable' | 'video' {
  if (location.hostname === 'passport.douyin.com' || location.hostname === 'sso.douyin.com'
    || location.hostname === 'verify.snssdk.com' || /\/(?:login|signin)(?:[/?#]|$)/i.test(location.pathname)
    || /请先登录|登录已失效|登录后免费畅享|请完成.{0,8}验证|拖动滑块|验证后继续访问|访问过于频繁|安全验证/.test(document.body?.innerText ?? '')) {
    return 'interaction';
  }
  for (const element of document.querySelectorAll('#captcha_container, #captcha-verify-container, iframe[src*="verify.snssdk.com/"]')) {
    if (element.checkVisibility({checkOpacity: true, checkVisibilityCSS: true})) return 'interaction';
  }
  const missing = /^(?:你(?:要找|想找|要|想|找)的|该|此|当前)?(?:视频|作品)(?:已被(?:作者)?删除|已删除|不存在|不存在了|不见了|已下架|已失效)[！!。\s]*$/;
  if (location.hostname === 'www.douyin.com' && /^\/video\/\d+\/?$/.test(location.pathname)
    && (document.body?.innerText ?? '').split('\n').some(line => missing.test(line.trim()))) return 'unavailable';
  return document.querySelector('video') ? 'video' : false;
}

async function assertVideoAccess(page: Page) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const state = await Promise.race([
      page.evaluate(videoPageState),
      new Promise<never>((_resolve, reject) => {timer = setTimeout(() => reject(new Error('Video page state check timed out')), 1000);}),
    ]);
    if (state === 'interaction') throw new VideoBrowserInteractionRequired('需要在网页完成登录或验证');
    if (state === 'unavailable') throw new VideoSourceUnavailable('抖音明确提示视频已删除或不存在');
  } finally {clearTimeout(timer);}
}

export async function downloadBuyinVideo(endpoint: string, sourceUrl: string, download = downloadBuyinPythonMedia): Promise<Buffer> {
  const url = new URL(sourceUrl);
  const expectedId = videoIdFromUrl(sourceUrl);
  if (!expectedId || url.hostname !== 'www.douyin.com') throw new Error('视频链接不受支持');
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint)) throw new Error('浏览器连接地址不受支持');
  // This is a connection to the private login manager, not an owned browser.
  const browser = await chromium.connectOverCDP(endpoint, {timeout: 10000});
  let page: Page | undefined;
  try {
    const context = browser.contexts()[0];
    if (!context) throw new Error('登录浏览器不可用');
    page = await context.newPage();
    await page.goto(`https://www.douyin.com/video/${expectedId}`, {waitUntil: 'domcontentloaded', timeout: 45000});
    const state = await page.waitForFunction(videoPageState, undefined, {polling: 300, timeout: 15000});
    try {
      const value = await state.jsonValue();
      if (value === 'interaction') throw new VideoBrowserInteractionRequired('需要在网页完成登录或验证');
      if (value === 'unavailable') throw new VideoSourceUnavailable('抖音明确提示视频已删除或不存在');
    } finally {await state.dispose().catch(() => undefined);}
    await assertVideoAccess(page);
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
    await assertVideoAccess(page);
    return await download(mediaUrl, page.url(), agent);
  } catch (error) {
    if (!(error instanceof VideoBrowserInteractionRequired) && page && !page.isClosed() && browser.isConnected()) {
      try {await assertVideoAccess(page);} catch (checkError) {
        if (checkError instanceof VideoBrowserInteractionRequired || checkError instanceof VideoSourceUnavailable) throw checkError;
        // An unavailable page must not hide the original download or disconnection error.
      }
    }
    throw error;
  } finally {
    await page?.close().catch(() => undefined);
    // For connectOverCDP, close disconnects this client; the Python driver owns Chrome.
    await browser.close().catch(() => undefined);
  }
}
