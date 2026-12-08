import { chromium, type Page } from 'playwright';
import { resolve } from 'node:path';
import { closeDatabase, query } from '../apps/server/src/infrastructure/postgres.js';
import { loadRootEnv } from '../apps/server/src/infrastructure/load-env.js';
import { cacheRemoteVideoCover } from '../apps/server/src/modules/video-cover-cache.js';

await loadRootEnv();

type PendingCover = {
  id: string;
  workspaceId: string;
  sourceVideoId: string;
};

type AwemeDetail = {
  aweme_id?: string;
  video?: {
    cover?: { url_list?: unknown[] };
    origin_cover?: { url_list?: unknown[] };
    dynamic_cover?: { url_list?: unknown[] };
  };
};
type AwemeDetailResponse = AwemeDetail & { aweme_detail?: AwemeDetail };

const option = (name: string) => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
};
const requestedLimit = Number(option('--limit') ?? 20);
if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100) {
  throw new Error('--limit 必须是 1 到 100 之间的整数');
}
const productId = option('--product-id');
const materialId = option('--material-id');
const workspaceId = option('--workspace');
const profile = resolve(process.env.DOUYIN_COVER_PROFILE ?? '.local/video-direct-login-profile');
const delayMs = Math.max(1_000, Number(option('--delay-ms') ?? 2_500) || 2_500);

function detailCover(detail: AwemeDetail): string | undefined {
  const video = detail.video;
  for (const group of [video?.cover, video?.origin_cover, video?.dynamic_cover]) {
    for (const value of group?.url_list ?? []) {
      if (typeof value === 'string' && /^https:\/\//i.test(value)) return value;
    }
  }
  return undefined;
}

async function readAwemeDetail(page: Page, sourceVideoId: string): Promise<AwemeDetail> {
  await page.goto('about:blank');
  const responsePromise = page.waitForResponse((response) => {
    try {
      const url = new URL(response.url());
      return response.status() === 200
        && url.pathname.includes('/aweme/v1/web/aweme/detail/')
        && url.searchParams.get('aweme_id') === sourceVideoId;
    } catch {
      return false;
    }
  }, { timeout: 30_000 });
  await page.goto(`https://www.douyin.com/video/${encodeURIComponent(sourceVideoId)}`, {
    waitUntil: 'domcontentloaded',
    timeout: 30_000,
  });
  const response = await responsePromise;
  const payload = await response.json() as AwemeDetailResponse;
  return payload.aweme_detail ?? payload;
}

async function loadPendingCovers(): Promise<PendingCover[]> {
  const filters = [
    "metadata->>'coverAssetId' IS NULL",
    "metadata->>'sourceVideoId' IS NOT NULL",
    "metadata->>'archivedAt' IS NULL",
  ];
  const values: string[] = [];
  if (workspaceId) {
    values.push(workspaceId);
    filters.push(`workspace_id=$${values.length}`);
  }
  if (productId) {
    values.push(productId);
    filters.push(`product_id=$${values.length}`);
  }
  if (materialId) {
    values.push(materialId);
    filters.push(`id=$${values.length}`);
  }
  values.push(String(requestedLimit));
  const result = await query<PendingCover>(
    `SELECT id::text AS id, workspace_id::text AS "workspaceId", metadata->>'sourceVideoId' AS "sourceVideoId"
       FROM video_materials
      WHERE ${filters.join(' AND ')}
      ORDER BY updated_at DESC
      LIMIT $${values.length}`,
    values,
  );
  return result.rows;
}

const pending = await loadPendingCovers();
if (!pending.length) {
  console.log('没有需要修复封面的素材。');
  await closeDatabase();
  process.exit(0);
}

const context = await chromium.launchPersistentContext(profile, {
  channel: 'msedge',
  headless: true,
  viewport: { width: 1280, height: 900 },
});
const page = context.pages()[0] ?? await context.newPage();
let repaired = 0;
let failed = 0;

try {
  for (const [index, material] of pending.entries()) {
    const label = `${index + 1}/${pending.length} ${material.sourceVideoId}`;
    try {
      const detail = await readAwemeDetail(page, material.sourceVideoId);
      if (String(detail.aweme_id ?? '') !== material.sourceVideoId) throw new Error('AWEME_ID_MISMATCH');
      const coverUrl = detailCover(detail);
      if (!coverUrl) throw new Error('COVER_NOT_FOUND');
      const cached = await cacheRemoteVideoCover(material.workspaceId, material.id, coverUrl);
      repaired += 1;
      console.log(`${label} OK ${cached.mimeType} ${Math.round(cached.bytes.length / 1024)}KB`);
    } catch (error) {
      failed += 1;
      console.error(`${label} FAILED ${error instanceof Error ? error.message : String(error)}`);
      if (await page.locator('text=/登录|验证码|访问频繁|安全验证/').count().catch(() => 0)) {
        console.error('检测到登录失效或平台风控，停止本批次；下次会从尚未修复的素材继续。');
        break;
      }
    }
    if (index < pending.length - 1) await page.waitForTimeout(delayMs);
  }
} finally {
  await context.close();
  await closeDatabase();
}

console.log(`封面修复完成：成功 ${repaired}，失败 ${failed}，未处理 ${pending.length - repaired - failed}。`);
if (!repaired && failed) process.exitCode = 1;
