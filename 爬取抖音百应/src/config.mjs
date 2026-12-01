import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const ROOT = path.resolve(here, '..');
// 默认用独立 profile；接入本机已登录的 Chrome profile 时用 BUYIN_PROFILE_DIR 指过去
export const PROFILE_DIR = process.env.BUYIN_PROFILE_DIR
  ? path.resolve(process.env.BUYIN_PROFILE_DIR)
  : path.join(ROOT, '.chrome-profile');
export const OUTPUT_DIR = path.join(ROOT, 'output');

export const TIMEZONE = 'Asia/Shanghai';

// 百应登录入口。不要带 log_out=1，否则已登录状态下会被强制登出。
export const LOGIN_URL =
  process.env.LOGIN_URL || 'https://buyin.jinritemai.com/mpa/account/login?type=24';

// 目标页：灵感中心 - 热门视频
export const TARGET_URL =
  process.env.TARGET_URL ||
  'https://buyin.jinritemai.com/dashboard/inspiration-center/hot-video' +
    '?category_id=4&first_category_id=&level=3&duration=&special_select=&time_range_id=3' +
    '&sort_options=2&pre_universal_page_params_id=&universal_page_params_id=edbc451b-64a9-48be-b744-de9d6e231106';

export const LOGIN_MARKERS = ['account/login', 'passport', 'sso', 'login'];

// 响应体值得存下来的接口，命中任一关键词即保存
export const CAPTURE_KEYWORDS = [
  'hot_video',
  'hot-video',
  'inspiration',
  'material',
  'selection',
  'video',
  'rank',
  'product',
  'promotion',
];

export function nowStamp() {
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const g = (t) => p.find((x) => x.type === t)?.value || '';
  return `${g('year')}${g('month')}${g('day')}_${g('hour')}${g('minute')}${g('second')}`;
}

export function safeName(name) {
  return String(name || '')
    .replace(/[\\/:*?"<>|\n\r\t]+/g, '_')
    .trim()
    .slice(0, 120);
}

export function isLoginUrl(url) {
  return LOGIN_MARKERS.some((m) => url.includes(m));
}
