/**
 * 探针：商品详情页 →「带货内容」→「视频」，抓带货视频列表接口。
 *
 * 用法：
 *   $env:DETAIL_ID="3843934664268054858"; node scripts/probe_content_videos.mjs
 *
 * 产物：output/probe-content/<时间戳>/
 */
import fs from 'node:fs';
import path from 'node:path';
import { openBuyinPage } from '../src/browser.mjs';
import { OUTPUT_DIR, nowStamp, safeName } from '../src/config.mjs';

const DETAIL_ID = process.env.DETAIL_ID || '3843934664268054858';
const DETAIL_URL = `https://buyin.jinritemai.com/dashboard/merch-picking-library/merch-promoting?id=${DETAIL_ID}`;
const MAX_BODY_BYTES = 4 * 1024 * 1024;

const outDir = path.join(OUTPUT_DIR, 'probe-content', nowStamp());
const respDir = path.join(outDir, 'responses');
fs.mkdirSync(respDir, { recursive: true });

const requestLog = [];
let saved = 0;
let phase = 'initial';

const shortUrl = (url) => {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
};

const { context, page } = await openBuyinPage();

page.on('request', (req) => {
  const type = req.resourceType();
  if (type !== 'xhr' && type !== 'fetch') return;
  requestLog.push({
    seq: requestLog.length + 1,
    phase,
    method: req.method(),
    path: shortUrl(req.url()),
    url: req.url(),
    postData: (() => {
      try {
        return req.postData();
      } catch {
        return null;
      }
    })(),
  });
});

page.on('response', async (res) => {
  const req = res.request();
  const type = req.resourceType();
  if (type !== 'xhr' && type !== 'fetch') return;
  let body = null;
  try {
    body = await res.text();
  } catch {
    return;
  }
  if (!body || body.length > MAX_BODY_BYTES) return;
  if (!/^\s*[{[]/.test(body)) return;

  const parsed = (() => {
    try {
      return JSON.parse(body);
    } catch {
      return null;
    }
  })();
  if (!parsed) return;

  const pathOnly = shortUrl(res.url());
  // 忽略纯埋点/配置类接口，保留可能承载业务数据的
  if (/btm_mapping|ab_param|monitor|metrics|survey|settings|get_did|check_login|sso/i.test(pathOnly)) {
    return;
  }
  saved += 1;
  const name = `${safeName(phase)}-${saved}-${safeName(pathOnly)}.json`;
  fs.writeFileSync(path.join(respDir, name), JSON.stringify(parsed, null, 2), 'utf8');
  console.log(`  [响应] (${phase}) ${pathOnly} -> ${name}`);
});

console.log(`[详情页] ${DETAIL_URL}`);
await page.goto(DETAIL_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForLoadState('networkidle', { timeout: 45000 }).catch(() => {});
await page.waitForTimeout(4000);

/**
 * SPA 里的 tab 常常不可见/被覆盖，走 DOM 直接派发 click，
 * 绕开 Playwright 的可见性等待。
 */
const clickByText = async (text) => {
  const info = await page.evaluate((needle) => {
    const all = [...document.querySelectorAll('div,span,li,a,button')];
    const exact = all.filter((el) => (el.textContent || '').trim() === needle);
    const visible = exact.filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const target = visible[visible.length - 1] || exact[exact.length - 1];
    if (!target) return { found: false, total: exact.length };
    target.scrollIntoView({ block: 'center' });
    target.click();
    return {
      found: true,
      total: exact.length,
      visible: visible.length,
      cls: String(target.className || '').slice(0, 120),
    };
  }, text);
  console.log(
    `[点击] ${text} -> found=${info.found} exact=${info.total} visible=${info.visible} cls=${info.cls || ''}`
  );
  return info.found;
};

phase = 'tab-content';
await clickByText('带货内容');
await page.waitForTimeout(5000);

phase = 'sub-video';
await clickByText('视频');
await page.waitForTimeout(6000);

phase = 'scroll-videos';
for (let i = 0; i < 12; i += 1) {
  await page.evaluate(() => {
    const boxes = [...document.querySelectorAll('div')].filter((el) => {
      const st = getComputedStyle(el);
      return (st.overflowY === 'auto' || st.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 80;
    });
    const scroller = boxes.length ? boxes.sort((a, b) => b.scrollHeight - a.scrollHeight)[0] : null;
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
    else window.scrollBy(0, 1200);
  });
  await page.waitForTimeout(1200 + Math.floor(Math.random() * 900));
}

const dump = await page.evaluate(() => {
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  return {
    url: location.href,
    title: document.title,
    bodyText: clean(document.body ? document.body.innerText : '').slice(0, 30000),
  };
});

fs.writeFileSync(path.join(outDir, 'requests.jsonl'), requestLog.map((r) => JSON.stringify(r)).join('\n'), 'utf8');
fs.writeFileSync(path.join(outDir, 'dom.json'), JSON.stringify(dump, null, 2), 'utf8');
fs.writeFileSync(path.join(outDir, 'page.html'), await page.content(), 'utf8');
await page.screenshot({ path: path.join(outDir, 'page.png'), fullPage: false }).catch(() => {});

const summary = [
  '# 带货内容-视频 探针',
  '',
  `- 详情页: ${DETAIL_URL}`,
  `- xhr/fetch: ${requestLog.length}`,
  `- 保存响应: ${saved}`,
  '',
  '## 请求清单（去重）',
  '',
  ...[...new Set(requestLog.map((r) => `${r.method} ${r.path}`))].map((s) => `- ${s}`),
  '',
].join('\n');
fs.writeFileSync(path.join(outDir, 'SUMMARY.md'), summary, 'utf8');

console.log('');
console.log(`完成: ${outDir}`);
console.log(`请求 ${requestLog.length} 条，保存响应 ${saved} 份`);

await context.close().catch(() => {});
