/**
 * 探针（详情页）：在爆款视频页点开一个商品，抓商品详情接口。
 *
 * 列表接口 /api/anchor/creative/search_videos 没有价格/佣金/转化率，
 * 这些字段只在商品详情页（选品广场商品详情 + 带货数据）里。
 *
 * 产物：output/probe-detail/<时间戳>/
 */
import fs from 'node:fs';
import path from 'node:path';
import { openBuyinPage, waitForLogin } from '../src/browser.mjs';
import { TARGET_URL, OUTPUT_DIR, CAPTURE_KEYWORDS, nowStamp, safeName } from '../src/config.mjs';

const MAX_BODY_BYTES = 4 * 1024 * 1024;

const outDir = path.join(OUTPUT_DIR, 'probe-detail', nowStamp());
const respDir = path.join(outDir, 'responses');
fs.mkdirSync(respDir, { recursive: true });

const requestLog = [];
const requestByKey = new Map();
let saved = 0;
let firstProduct = null;

const matchesCapture = (url) => {
  const u = url.toLowerCase();
  return CAPTURE_KEYWORDS.some((k) => u.includes(k));
};
const shortUrl = (url) => {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
};

function attach(page) {
  page.on('request', (req) => {
    const type = req.resourceType();
    if (type !== 'xhr' && type !== 'fetch') return;
    let postData = null;
    try {
      postData = req.postData();
    } catch {
      postData = null;
    }
    const entry = {
      seq: requestLog.length + 1,
      page: page.url(),
      method: req.method(),
      path: shortUrl(req.url()),
      url: req.url(),
      postData,
      captured: matchesCapture(req.url()),
    };
    requestLog.push(entry);
    requestByKey.set(`${req.method()} ${req.url()}`, entry);
  });

  page.on('response', async (res) => {
    const req = res.request();
    const type = req.resourceType();
    if (type !== 'xhr' && type !== 'fetch') return;

    // 顺手从列表接口里捞一个真实商品，用来点击
    if (res.url().includes('/api/anchor/creative/search_videos') && !firstProduct) {
      try {
        const j = JSON.parse(await res.text());
        const v = j?.data?.video_list?.[0];
        const p = v?.video_basic?.product_list?.[0];
        if (p) {
          firstProduct = {
            name: p.name,
            product_id: p.product_id,
            promotion_id: p.promotion_id,
            video_id: v?.video_basic?.id,
          };
          console.log(`[商品] 取到: ${firstProduct.name}`);
        }
      } catch {
        /* ignore */
      }
    }

    if (!matchesCapture(res.url())) return;
    let body = null;
    try {
      body = await res.text();
    } catch {
      return;
    }
    if (!body || body.length > MAX_BODY_BYTES) return;
    if (!/^\s*[{[]/.test(body)) return;
    saved += 1;
    const entry = requestByKey.get(`${req.method()} ${res.url()}`);
    const idx = entry ? entry.seq : 0;
    const name = `${String(idx).padStart(4, '0')}-${safeName(shortUrl(res.url()))}-${saved}.json`;
    fs.writeFileSync(path.join(respDir, name), body, 'utf8');
    console.log(`  [响应] ${shortUrl(res.url())} -> ${name}`);
  });
}

const { context, page } = await openBuyinPage({ headless: process.env.BUYIN_HEADLESS === '1' });
const allPages = [page];
attach(page);
context.on('page', (p) => {
  console.log(`[新标签页] ${p.url()}`);
  allPages.push(p);
  attach(p);
});

console.log(`[入口] ${TARGET_URL}`);
await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
const ok = await waitForLogin(page, { timeoutMinutes: Number(process.env.LOGIN_TIMEOUT_MIN || 10) });
if (!ok) {
  console.log('未登录。先运行 npm run login。');
  await context.close().catch(() => {});
  process.exit(2);
}

// 等列表接口回一次，拿到真实商品
for (let i = 0; i < 20 && !firstProduct; i += 1) await page.waitForTimeout(1000);

let detailPage = page;
if (firstProduct) {
  console.log(`[点击] 商品名: ${firstProduct.name}`);
  const before = allPages.length;
  const target = page.getByText(firstProduct.name, { exact: false }).first();
  const clickable = (await target.count()) > 0;
  if (clickable) {
    await target.click({ timeout: 15000 }).catch((e) => console.log(`[点击失败] ${e.message}`));
  } else {
    console.log('[点击] 未找到商品文本节点，改为点卡片图片');
    await page
      .locator('img[src*="ecombdimg.com"]')
      .first()
      .click({ timeout: 15000 })
      .catch((e) => console.log(`[点击失败] ${e.message}`));
  }
  await page.waitForTimeout(6000);
  if (allPages.length > before) {
    detailPage = allPages[allPages.length - 1];
    await detailPage.bringToFront().catch(() => {});
    // 详情页是 SPA，JS chunk 加载完才会打数据接口
    await detailPage.waitForLoadState('domcontentloaded', { timeout: 30000 }).catch(() => {});
    await detailPage.waitForLoadState('networkidle', { timeout: 45000 }).catch(() => {});
    console.log('[详情页] 首次加载完成，等待数据接口...');
    await detailPage
      .getByText('带货数据', { exact: false })
      .first()
      .click({ timeout: 8000 })
      .catch(() => console.log('[详情页] 未点到「带货数据」标签，继续等待'));
    await detailPage.waitForTimeout(15000);
  }
}

await detailPage.waitForTimeout(5000);

const dump = await detailPage.evaluate(() => {
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  return {
    url: location.href,
    title: document.title,
    bodyText: clean(document.body ? document.body.innerText : '').slice(0, 20000),
  };
});

fs.writeFileSync(
  path.join(outDir, 'requests.jsonl'),
  requestLog.map((r) => JSON.stringify(r)).join('\n'),
  'utf8'
);
fs.writeFileSync(path.join(outDir, 'detail-dom.json'), JSON.stringify(dump, null, 2), 'utf8');
fs.writeFileSync(path.join(outDir, 'detail.html'), await detailPage.content(), 'utf8');
await detailPage.screenshot({ path: path.join(outDir, 'detail.png'), fullPage: false }).catch(() => {});

const summary = [
  '# 详情页探针',
  '',
  `- 商品: ${firstProduct?.name || '(未取到)'}`,
  `- product_id: ${firstProduct?.product_id || ''}`,
  `- promotion_id: ${firstProduct?.promotion_id || ''}`,
  `- 详情页 URL: ${dump.url}`,
  `- 详情页标题: ${dump.title}`,
  `- 打开的标签页数: ${allPages.length}`,
  `- xhr/fetch 请求数: ${requestLog.length}`,
  `- 保存响应体数: ${saved}`,
  '',
  '## 请求清单',
  '',
  ...requestLog.map((r) => `- [${r.seq}] ${r.method} ${r.path}`),
  '',
].join('\n');
fs.writeFileSync(path.join(outDir, 'SUMMARY.md'), summary, 'utf8');

console.log('');
console.log(`完成，产物目录: ${outDir}`);
console.log(`详情页 URL: ${dump.url}`);
console.log(`请求 ${requestLog.length} 条，保存响应体 ${saved} 份`);

await context.close().catch(() => {});
