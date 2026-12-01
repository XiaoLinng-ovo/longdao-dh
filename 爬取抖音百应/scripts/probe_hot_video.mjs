/**
 * 探针：一次性摸清「灵感中心-热门视频」页面的数据来源。
 *
 * 做三件事：
 *  1. 记录所有 xhr/fetch 请求（URL、方法、POST body）
 *  2. 把命中关键词的接口响应体原样存下来 —— 这是判断字段能不能拿的唯一依据
 *  3. 慢速滚动触底，让分页接口暴露出来；同时 dump 首页 DOM、卡片 HTML、整页截图
 *
 * 产物目录：output/probe/<时间戳>/
 */
import fs from 'node:fs';
import path from 'node:path';
import { openBuyinPage, waitForLogin } from '../src/browser.mjs';
import {
  TARGET_URL,
  OUTPUT_DIR,
  CAPTURE_KEYWORDS,
  nowStamp,
  safeName,
} from '../src/config.mjs';

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MAX_REQUESTS = 4000;
const LOGIN_TIMEOUT_MIN = Number(process.env.LOGIN_TIMEOUT_MIN || 20);

const stamp = nowStamp();
const outDir = path.join(OUTPUT_DIR, 'probe', stamp);
const respDir = path.join(outDir, 'responses');
fs.mkdirSync(respDir, { recursive: true });

const requestLog = [];
const requestByKey = new Map();
let savedResponses = 0;

function matchesCapture(url) {
  const u = url.toLowerCase();
  return CAPTURE_KEYWORDS.some((k) => u.includes(k));
}

function shortUrl(url) {
  try {
    const u = new URL(url);
    return u.pathname;
  } catch {
    return url;
  }
}

function keyOf(url, method) {
  return `${method} ${url}`;
}

const { context, page } = await openBuyinPage({ headless: process.env.BUYIN_HEADLESS === '1' });

page.on('request', (req) => {
  const type = req.resourceType();
  if (type !== 'xhr' && type !== 'fetch') return;
  if (requestLog.length >= MAX_REQUESTS) return;

  let postData = null;
  try {
    postData = req.postData();
  } catch {
    postData = null;
  }

  const entry = {
    seq: requestLog.length + 1,
    method: req.method(),
    path: shortUrl(req.url()),
    url: req.url(),
    resourceType: type,
    postData,
    captured: matchesCapture(req.url()),
  };
  requestLog.push(entry);
  requestByKey.set(keyOf(req.url(), req.method()), entry);
});

page.on('response', async (res) => {
  const req = res.request();
  const type = req.resourceType();
  if (type !== 'xhr' && type !== 'fetch') return;
  if (!matchesCapture(res.url())) return;

  const entry = requestByKey.get(keyOf(res.url(), req.method()));
  const idx = entry ? entry.seq : 0;

  let body = null;
  try {
    body = await res.text();
  } catch {
    return;
  }
  if (!body || body.length > MAX_BODY_BYTES) return;

  const looksJson = body.trimStart().startsWith('{') || body.trimStart().startsWith('[');
  if (!looksJson) return;

  savedResponses += 1;
  const name = `${String(idx).padStart(4, '0')}-${safeName(shortUrl(res.url()))}-${savedResponses}.json`;
  fs.writeFileSync(path.join(respDir, name), body, 'utf8');
  console.log(`  [响应已保存] ${shortUrl(res.url())} -> ${name} (${body.length} bytes)`);
});

console.log(`目标页: ${TARGET_URL}`);
await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});

console.log('等待登录态 / 页面渲染...');
const ok = await waitForLogin(page, { timeoutMinutes: LOGIN_TIMEOUT_MIN });

if (!ok) {
  console.log('未检测到登录态。请先运行 npm run login 完成登录。');
} else {
  await page.waitForTimeout(4000);
}

// 慢速滚动触底，触发分页接口
const maxScrolls = ok ? Number(process.env.PROBE_SCROLLS || 40) : 0;
let prevHeight = 0;
let stable = 0;
for (let i = 0; i < maxScrolls; i += 1) {
  const height = await page.evaluate(() => {
    const candidates = Array.from(document.querySelectorAll('div')).filter((el) => {
      const st = getComputedStyle(el);
      if (!(st.overflowY === 'auto' || st.overflowY === 'scroll')) return false;
      return el.scrollHeight > el.clientHeight + 80;
    });
    const scroller = candidates.length
      ? candidates.sort((a, b) => b.scrollHeight - a.scrollHeight)[0]
      : null;
    if (scroller) {
      scroller.scrollTop = Math.min(scroller.scrollHeight, scroller.scrollTop + 800);
      return scroller.scrollHeight;
    }
    window.scrollBy(0, 800);
    return document.body.scrollHeight;
  });

  if (height === prevHeight) {
    stable += 1;
  } else {
    stable = 0;
    prevHeight = height;
  }
  if (stable >= 8) break;
  await page.waitForTimeout(900 + Math.floor(Math.random() * 900));
}

// 抓 DOM：整页文本、卡片候选的 outerHTML
const domDump = await page.evaluate(() => {
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

  // 出现次数 >= 5 的 class 视为列表卡片候选
  const counts = new Map();
  for (const el of document.querySelectorAll('div[class], li[class]')) {
    const cls = (el.className || '').toString().split(/\s+/).filter(Boolean).join(' ');
    if (!cls) continue;
    counts.set(cls, (counts.get(cls) || 0) + 1);
  }
  const candidates = [...counts.entries()]
    .filter(([, n]) => n >= 5)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8);

  const samples = candidates.map(([cls, n]) => {
    const el = document.querySelector(`.${cls.split(' ')[0]}`);
    return {
      class: cls,
      count: n,
      outerHTML: el ? el.outerHTML.slice(0, 6000) : '',
      innerText: el ? clean(el.innerText).slice(0, 1200) : '',
    };
  });

  const imgs = Array.from(document.querySelectorAll('img'))
    .slice(0, 30)
    .map((img) => ({ src: img.currentSrc || img.src, alt: img.alt || '', cls: img.className }));

  return {
    url: location.href,
    title: document.title,
    bodyText: clean(document.body ? document.body.innerText : '').slice(0, 20000),
    cardSamples: samples,
    images: imgs,
  };
});

fs.writeFileSync(path.join(outDir, 'requests.jsonl'), requestLog.map((r) => JSON.stringify(r)).join('\n'), 'utf8');
fs.writeFileSync(path.join(outDir, 'dom.json'), JSON.stringify(domDump, null, 2), 'utf8');
fs.writeFileSync(path.join(outDir, 'page.html'), await page.content(), 'utf8');
await page.screenshot({ path: path.join(outDir, 'page.png'), fullPage: true }).catch(() => {});

const xhrOnly = requestLog.filter((r) => r.captured);
const summary = [
  '# 探针结果',
  '',
  `- 登录态: ${ok ? '已登录' : '未登录（本次未采集页面内容）'}`,
  `- 目标页: ${TARGET_URL}`,
  `- 实际落地 URL: ${domDump.url}`,
  `- 页面标题: ${domDump.title}`,
  `- xhr/fetch 请求数: ${requestLog.length}`,
  `- 命中关键词的请求数: ${xhrOnly.length}`,
  `- 已保存响应体数: ${savedResponses}`,
  '',
  '## 命中的请求',
  '',
  ...xhrOnly.map((r) => `- [${r.seq}] ${r.method} ${r.path}`),
  '',
  '## 全部 xhr/fetch',
  '',
  ...requestLog.map((r) => `- [${r.seq}] ${r.method} ${r.path}`),
  '',
].join('\n');

fs.writeFileSync(path.join(outDir, 'SUMMARY.md'), summary, 'utf8');

console.log('');
console.log(`探针完成，产物目录: ${outDir}`);
console.log(`xhr/fetch 请求 ${requestLog.length} 条，命中关键词 ${xhrOnly.length} 条，保存响应体 ${savedResponses} 份。`);

await context.close().catch(() => {});
process.exit(ok ? 0 : 2);
