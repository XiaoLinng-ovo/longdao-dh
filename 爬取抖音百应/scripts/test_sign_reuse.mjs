/**
 * 验证：a_bogus 是否只签名 URL（query）。
 * 若只签 URL，就能复用页面已签名的 URL，只改 POST body 翻页，
 * 采集脚本可完全走接口，不必驱动 UI。
 */
import { openBuyinPage, waitForLogin } from '../src/browser.mjs';

const DETAIL_ID = process.env.DETAIL_ID || '3843934664268054858';
const DETAIL_URL = `https://buyin.jinritemai.com/dashboard/merch-picking-library/merch-promoting?id=${DETAIL_ID}`;

const { context, page } = await openBuyinPage();

let signedUrl = null;
page.on('request', (req) => {
  if (signedUrl) return;
  if (req.url().includes('/pc/selection/decision/pack_detail') && req.method() === 'POST') {
    signedUrl = req.url();
  }
});

console.log('[打开] ' + DETAIL_URL);
await page.goto(DETAIL_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
await waitForLogin(page, { timeoutMinutes: 3 });

for (let i = 0; i < 40 && !signedUrl; i += 1) await page.waitForTimeout(1000);
if (!signedUrl) {
  console.log('未捕获到带签名的 pack_detail 请求');
  await context.close();
  process.exit(1);
}
console.log('[签名 URL] ' + signedUrl.replace(/&msToken=.*$/, '&msToken=...').slice(0, 220));

const makeBody = (pageNo, count) => ({
  scene_info: { request_page: 2 },
  other_params: {},
  biz_id: DETAIL_ID,
  biz_id_type: 2,
  enter_from: 'pc.unknow.unknow',
  data_module: 'dynamic',
  dynamic_params: {
    param_type: 12,
    sale_content_data_params: {
      content_type: 'video',
      time_range: '30',
      page_no: pageNo,
      count,
      query_key: '',
      sort_field: 'sales_amount',
      sort_type: 'desc',
    },
  },
  extra: {},
});

for (const [pageNo, count] of [[1, 20], [2, 20], [1, 5]]) {
  const out = await page.evaluate(
    async ({ url, body }) => {
      try {
        const res = await fetch(url, {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        const text = await res.text();
        let parsed = null;
        try {
          parsed = JSON.parse(text);
        } catch {
          /* ignore */
        }
        const scd = parsed?.data?.model?.sale_content_data;
        return {
          status: res.status,
          code: parsed?.code,
          msg: parsed?.msg,
          count_field: scd?.count,
          items: scd?.content_list?.length ?? 0,
          head: text.slice(0, 260),
        };
      } catch (e) {
        return { error: String(e) };
      }
    },
    { url: signedUrl, body: makeBody(pageNo, count) }
  );
  console.log(`[page_no=${pageNo} count=${count}]`, JSON.stringify(out));
}

await context.close();
