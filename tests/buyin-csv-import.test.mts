import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildCsvCollection, readCollectedCsv, importBuyinCsv } from '../apps/server/src/modules/product-selection/csv-importer.ts';
import { projectCsvProduct, projectCsvVideo } from '../apps/server/src/modules/product-selection/csv-periods.ts';
import { searchImportedProducts, importedFilterOptions } from '../apps/server/src/modules/product-selection/providers/imported-product-store.ts';
import { scoreProductSelectionPool } from '../apps/server/src/modules/product-selection/scoring.ts';
import { withTransaction, query, closeDatabase } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { buildApp } from '../apps/server/src/app.ts';
import { closeQueues } from '../apps/server/src/infrastructure/jobs/queues.ts';
import { closeRedis } from '../apps/server/src/infrastructure/redis.ts';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.ts';
import { getWorkspaceSettings, settingsSections } from '../apps/server/src/modules/settings/service.ts';
import { billingTestDatabase } from './billing-test-database.mts';

let disposeDatabase: (() => Promise<void>) | undefined;
before(async () => { if (process.env.DATABASE_URL) disposeDatabase = await billingTestDatabase(); });

const originalSharedWorkspaceId = process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID;
process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID = '';

after(async () => {
  if (originalSharedWorkspaceId === undefined) delete process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID;
  else process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID = originalSharedWorkspaceId;
  await closeQueues();
  await closeRedis();
  await closeDatabase();
  await disposeDatabase?.();
});
const product = { 商品ID: '3843925423536865588', 商品标题: 'Product', 行业类目: '服装', 价格: '359', 销量: '9614', 总结算金额: '1468662.33', 近月结算金额: '1468662.33', 佣金率: '5%', 转化率: '2.5%~5%', 近周占比: '0.7489', 近周占比得分: '70.83', '千次播放结算金额（类目结算金额/总播放量）': '120', 千次播放结算排名: '128', 千次播放结算得分: '0.42', 加权综合得分: '35.62', 总播放量: '2500000', 类目结算金额: '10万-50万', 平台视频总数: '31' };
const video = { 商品ID: product.商品ID, 商品标题: product.商品标题, 行业类目: product.行业类目, 视频ID: '7690847101840456063', 视频标题: 'Title, with "quotes"\nand newline', 视频链接: 'https://www.douyin.com/video/7690847101840456063', 发布时间: '2026-09-29 14:54:41', 播放量: '2750471', '视频时长(秒)': '33.03', 下单转化率: '2.5%~5%', 本品结算金额: '25万+', 带货达人: 'Creator', 达人粉丝数: '21878' };
const csv = (row: Record<string, string>) => Object.keys(row).join(',') + '\n' + Object.values(row).map((value) => '"' + value.replaceAll('"', '""') + '"').join(',');

test('CSV parser preserves BOM, quoted commas/newlines and large string IDs', () => {
  assert.deepEqual(readCollectedCsv('\uFEFF' + csv(video)), [video]);
});

test('CSV all-period view keeps aggregate rows and explicit periods project snapshots', () => {
  const snapshots = {
    '\u8fd130\u5929': {
      title: 'Thirty days',
      metrics: { sales: 30 },
      metadata: { dataPeriod: '\u8fd130\u5929' },
    },
  };
  const productRow = {
    title: 'Aggregate product',
    metrics: { sales: 1 },
    metadata: { collectionFormat: 'buyin-csv-v1', dataPeriod: '\u8fd130\u5929', csvPeriods: snapshots },
  };
  const videoRow = {
    title: 'Aggregate video',
    creatorName: null,
    views: 1,
    conversionRate: 0,
    durationSeconds: 1,
    metadata: { collectionFormat: 'buyin-csv-v1', dataPeriod: '\u8fd130\u5929', csvPeriods: snapshots },
  };

  assert.strictEqual(projectCsvProduct(productRow, '\u5168\u90e8\u5468\u671f'), productRow);
  assert.equal(projectCsvProduct(productRow, '\u8fd130\u5929')?.title, 'Thirty days');
  assert.equal(projectCsvProduct(productRow, '\u8fd17\u5929'), null);
  assert.strictEqual(projectCsvVideo(videoRow, '\u5168\u90e8\u5468\u671f'), videoRow);
  assert.equal(projectCsvVideo(videoRow, '\u8fd130\u5929')?.title, 'Thirty days');
  assert.equal(projectCsvVideo(videoRow, '\u8fd17\u5929'), null);
});

test('maps original ranges, source scores, units and publication timezone without inventing exact values', () => {
  const plan = buildCsvCollection([product], [video], randomUUID());
  assert.equal(plan.items[0].metadata.productId, product.商品ID);
  assert.equal(plan.items[0].metadata.dataPeriod, '近30天');
  assert.equal(plan.videos[0].metadata.dataPeriod, '近30天');
  assert.equal(plan.videos[0].metadata.collectionPeriodDays, 30);
  assert.equal(plan.items[0].conversionRate, null);
  assert.equal(plan.videos[0].conversionRate, null);
  assert.equal(plan.videos[0].metadata.durationSecondsExact, 33.03);
  assert.equal(plan.videos[0].publishedAt, '2026-09-29T06:54:41.000Z');
  assert.equal(plan.videos[0].metadata.settlementAmountRaw, '25万+');
  const { ['视频链接']: _downloadOnlyUrl, ...collectedVideo } = video;
  assert.deepEqual(plan.videos[0].metadata.rawCsv, collectedVideo);
  assert.deepEqual((plan.items[0].metadata.rawCollection as Record<string, unknown>).rawCsv, product);
  const scored = scoreProductSelectionPool(plan.items)[0];
  assert.equal(scored.score, 70);
  assert.equal((scored.metadata.sourceScoring as Record<string, unknown>).total, 35.62);
  assert.equal((scored.metadata.scoring as Record<string, unknown>).recentWeekShareScore, 100);
  assert.equal((scored.metadata.scoring as Record<string, unknown>).categoryEfficiencyRank, 1);
  assert.deepEqual((scored.metadata.scoring as Record<string, unknown>).estimatedFields, ['categorySettlementWan']);
});

test('rejects empty files, duplicate IDs, unknown product references and mismatched video URLs', () => {
  const build = (products = [product], videos = [video]) => buildCsvCollection(products, videos, randomUUID());
  assert.throws(() => build([]), /non-empty/);
  assert.throws(() => build([product, product]), /Duplicate product/);
  assert.throws(() => build([product], [video, video]), /Duplicate product\/video/);
  assert.throws(() => build([product], [{ ...video, 商品ID: '123' }]), /unknown product/);
  assert.throws(() => build([product], [{ ...video, 视频链接: 'https://www.douyin.com/video/123' }]), /mismatch/);
});

test('video rows derive a canonical source URL while keeping download-only URLs out of raw CSV', () => {
  const { ['视频链接']: _downloadOnlyUrl, ...withoutDownloadUrl } = video;
  const plan = buildCsvCollection([product], [withoutDownloadUrl], randomUUID());
  assert.equal(plan.videos[0]!.sourceVideoId, video['视频ID']);
  assert.equal(plan.videos[0]!.metadata.sourceUrl, `https://www.douyin.com/video/${video['视频ID']}`);
  assert.equal('视频链接' in (plan.videos[0]!.metadata.rawCsv as Record<string, string>), false);
  const rawCollection = plan.items[0]!.metadata.rawCollection as { videoAppearances: { videos: Array<{ videoId: string; videoUrl?: string }> } };
  assert.equal(rawCollection.videoAppearances.videos[0]!.videoId, video['视频ID']);
  assert.equal(rawCollection.videoAppearances.videos[0]!.videoUrl, undefined);
});

test('keeps media URLs for immediate archive without exposing them in raw CSV', () => {
  const mediaUrl = 'https://v3-dy-o.zjcdn.com/video/tos/cn/tos-cn-ve-15/fixture/?mime_type=video_mp4';
  const plan = buildCsvCollection([product], [{ ...video, 视频媒体地址: mediaUrl }], randomUUID());
  assert.equal(plan.videos[0]!.metadata.mediaUrl, mediaUrl);
  assert.equal(plan.videos[0]!.metadata.sourceUrl, `https://www.douyin.com/video/${video['视频ID']}`);
  assert.equal('视频媒体地址' in (plan.videos[0]!.metadata.rawCsv as Record<string, string>), false);
  assert.throws(() => buildCsvCollection([product], [{ ...video, 视频媒体地址: 'https://127.0.0.1/private.mp4' }], randomUUID()), /media URL invalid/);
});

test('reports products without collected videos without omitting them', () => {
  const plan = buildCsvCollection([product, { ...product, 商品ID: '123' }], [video], randomUUID());
  assert.equal(plan.items.length, 2);
  assert.deepEqual(plan.productsWithoutVideos.map((item) => item.productId), ['123']);
});

test('CSV primary and secondary categories keep their names and IDs without inventing an industry', () => {
  const primary = { ...product, 一级类目ID: '4', 二级类目: '服装', 二级类目ID: '1000003282' };
  const clip = { ...video, 一级类目ID: '4', 二级类目: '服装', 二级类目ID: '1000003282' };
  const plan = buildCsvCollection([primary], [clip], randomUUID());
  assert.deepEqual(plan.items[0].categoryPath, ['服装', '服装']);
  assert.deepEqual(plan.items[0].categoryIds, ['4', '1000003282']);
  assert.equal(plan.items[0].industry, '');
  assert.equal(plan.items[0].metadata.categoryPathStartLevel, 'category');
  assert.equal(plan.items[0].metadata.primaryCategoryName, '服装');
  assert.equal(plan.items[0].metadata.secondaryCategoryName, '服装');
  assert.equal(plan.videos[0].metadata.categoryPath, '服装 / 服装');
});

test('imports untitled videos using an ID label while preserving the missing source title', () => {
  const untitled = { ...video, 视频标题: '' };
  const plan = buildCsvCollection([product], [untitled], randomUUID());
  assert.equal(plan.videos.length, 1);
  assert.equal(plan.videos[0].title, `抖音视频 ${video.视频ID}`);
  assert.equal(plan.videos[0].metadata.titleMissing, true);
  assert.equal(plan.videos[0].metadata.rawCsv.视频标题, '');
  assert.equal(buildCsvCollection([product], [video], randomUUID()).videos[0].metadata.titleMissing, false);
});

test('database import is repeatable, workspace-scoped and prevents approving link-only records', { skip: !process.env.DATABASE_URL }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'buyin-csv-test-'));
  const organizationId = randomUUID(), workspaceId = randomUUID(), userId = randomUUID();
  const app = buildApp();
  const options = { productsFile: join(directory, 'products.csv'), videosFile: join(directory, 'videos.csv'), workspaceId, replace: true, dataPeriod: '近30天' as const };
  try {
    await writeFile(options.productsFile, csv(product));
    await writeFile(options.videosFile, csv(video));
    await withTransaction(async (client) => {
      await client.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'CSV test']);
      await client.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspaceId, organizationId, 'CSV test']);
      await client.query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [userId, userId + '@test.invalid', 'CSV verifier']);
      await client.query('INSERT INTO platform_administrators(user_id) VALUES($1)', [userId]);
      await client.query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin')", [userId, workspaceId]);
    });
    await importBuyinCsv({ ...options, dryRun: true });
    assert.equal((await query('SELECT count(*)::int AS count FROM products WHERE workspace_id=$1', [workspaceId]))?.rows[0].count, 0);
    const first = await importBuyinCsv(options);
    const before = (await query('SELECT id FROM video_materials WHERE workspace_id=$1', [workspaceId]))?.rows[0].id;
    const coverAssetId = randomUUID();
    const storedCoverUrl = '/api/v1/assets/' + coverAssetId + '/content';
    await query(`UPDATE video_materials SET metadata=metadata || $1::jsonb WHERE workspace_id=$2 AND id=$3`,
      [JSON.stringify({ coverAssetId, coverUrl: storedCoverUrl, coverSource: 'storage' }), workspaceId, before]);
    await writeFile(options.videosFile, csv({ ...video, 视频封面: 'https://example.invalid/new-source-cover.jpg' }));
    await importBuyinCsv(options);
    await writeFile(options.videosFile, csv(video));
    const rows = (await query('SELECT * FROM video_materials WHERE workspace_id=$1', [workspaceId]))!.rows;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, before);
    assert.equal(rows[0].metadata.sourceUrl, `https://www.douyin.com/video/${video['视频ID']}`);
    assert.equal(rows[0].metadata.sourceVideoId, video['视频ID']);
    assert.equal(rows[0].asset_id, null);
    assert.equal(rows[0].metadata.archivedAt, undefined);
    assert.equal(rows[0].review_status, 'pending');
    assert.equal(rows[0].metadata.coverAssetId, coverAssetId);
    assert.equal(rows[0].metadata.coverUrl, storedCoverUrl);
    assert.equal(first.cleanup.products, 0);
    assert.equal(first.cleanup.videos, 0);
    const products = await searchImportedProducts({ workspaceId, page: 1, pageSize: 100, leaderboard: 'rank' });
    assert.equal(products?.total, 1);
    assert.equal(products?.items[0].score, 70);
    const session = await createSession(userId, workspaceId);
    const headers = { authorization: 'Bearer ' + session.token };
    const list = await app.inject({ method: 'GET', url: '/api/v1/video-materials', headers });
    assert.equal(list.statusCode, 200, list.body);
    assert.equal(list.json().data.total, 1);
    assert.equal(list.json().data.includeLegacyCatalogue, false);
    const approve = await app.inject({ method: 'POST', url: `/api/v1/video-materials/${before}/approve`, headers, payload: {} });
    assert.equal(approve.statusCode, 409, approve.body);
    assert.equal(approve.json().error.code, 'MATERIAL_ASSET_NOT_READY');
    const high = { ...product, 商品ID: '222', 商品标题: 'High', 行业类目: '食品饮料', 近月结算金额: '6500000', 总结算金额: '6500000', 近周占比: '0.4', 总播放量: '100000', 佣金率: '10%', 销量: '10' };
    const low = { ...product, 商品ID: '333', 商品标题: 'Low', 近月结算金额: '500000', 总结算金额: '500000', 近周占比: '0.1', 总播放量: '5000000', 佣金率: '1%', 销量: '50000' };
    await writeFile(options.productsFile, [csv(product), ...[high, low].map((row) => csv(row).slice(csv(row).indexOf('\n') + 1))].join('\n'));
    await importBuyinCsv(options);
    for (const [sourceId, path] of [[product.商品ID, ['服装', '女装', '上衣']], ['333', ['服装', '女装', '裤子']]] as const) {
      await query('UPDATE commerce.products SET category_path=$1 WHERE workspace_id=$2 AND external_id=$3', [path, workspaceId, `doubao-baiying:csv:${sourceId}`]);
    }
    const search = (extra = {}) => searchImportedProducts({ workspaceId, page: 1, pageSize: 100, ...extra });
    const defaultOrder = (await search())!.items;
    assert.deepEqual(defaultOrder.map((row) => row.metadata.productId), ['222', product.商品ID, '333']);
    assert.deepEqual(defaultOrder.map((row) => row.rank), [1, 2, 3]);
    assert.deepEqual(defaultOrder.map((row) => row.metrics.categoryEfficiencyRank), [1, 1, 2]);
    const initialSnapshot = (await query('SELECT values,updated_at FROM workspace_settings WHERE workspace_id=$1 AND section=$2', [workspaceId, 'product-selection-scores']))!.rows[0];
    assert.deepEqual(Object.keys(await getWorkspaceSettings(workspaceId)).sort(), [...settingsSections].sort(), 'internal scoring snapshots must not appear in user settings');
    assert.ok(defaultOrder.every((row) => typeof row.metadata.scoringUpdatedAt === 'string' && row.metadata.scoringScope === 'industry'));
    assert.deepEqual((await search({ leaderboard: 'rank' }))!.items.map((row) => row.id), defaultOrder.map((row) => row.id));
    const secondPage = (await search({ page: 2, pageSize: 1 }))!.items[0];
    assert.equal(secondPage.id, defaultOrder[1].id);
    assert.equal(secondPage.rank, 2);
    assert.equal(secondPage.score, defaultOrder[1].score);
    assert.equal(secondPage.metrics.categoryEfficiencyRank, 1);
    const filtered = (await search({ keyword: 'Product' }))!.items[0];
    assert.equal(filtered.score, 70);
    assert.equal(filtered.score, defaultOrder[1].score);
    assert.equal(filtered.metrics.categoryEfficiencyRank, 1);
    assert.equal(filtered.metadata.scoring.categoryEfficiencyScore, 100);
    assert.equal(filtered.settlement, defaultOrder[1].settlement);
    assert.deepEqual(filtered.metadata.sourceScoring, defaultOrder[1].metadata.sourceScoring);
    const industryPool = (await search({ category: '服装' }))!.items;
    assert.deepEqual(industryPool.map((row) => row.metadata.productId), [product.商品ID, '333']);
    assert.deepEqual(industryPool.map((row) => row.metrics.categoryEfficiencyRank), [1, 2]);
    const parentPool = (await search({ categoryPath: ['服装', '女装'] }))!.items;
    assert.deepEqual(parentPool.map((row) => row.metrics.categoryEfficiencyRank), [1, 2]);
    const taxonomy = (await importedFilterOptions(workspaceId))!;
    assert.deepEqual(taxonomy.industries, []);
    assert.deepEqual(taxonomy.categories.map(row => row.label).sort(), ['服装', '食品饮料']);
    assert.ok(taxonomy.categories.every(row => row.level === 'category' && row.parentId === null));
    const primaryCategory = taxonomy.categories.find(row => row.label === '服装')!;
    assert.equal(taxonomy.subcategories.find(row => row.label === '女装')!.parentId, primaryCategory.id);
    assert.deepEqual((await search({ category: '服装', subcategory: '女装' }))!.items, parentPool);
    assert.deepEqual((await search({ subcategory: '女装', categoryPath: ['女装'] }))!.items, parentPool);
    assert.equal((await search({ industry: '服装' }))!.total, 0);
    const scoped = await app.inject({ method: 'GET', url: '/api/v1/product-selection/products?' + new URLSearchParams({
      source: 'doubao_search', industry: '全部行业', category: '服装', subcategory: '女装', categoryPath: '服装,女装',
    }), headers });
    assert.equal(scoped.statusCode, 200, scoped.body);
    assert.deepEqual(scoped.json().data.items.map(row => row.metadata.productId), industryPool.map(row => row.metadata.productId));
    const leafPool = (await search({ categoryPath: ['服装', '女装', '裤子'] }))!.items;
    assert.equal(leafPool.length, 1);
    assert.equal(leafPool[0].metrics.categoryEfficiencyRank, 2);
    assert.equal(leafPool[0].score, defaultOrder[2].score);
    const industryPageTwo = (await search({ category: '服装', page: 2, pageSize: 1 }))!.items[0];
    assert.equal(industryPageTwo.metrics.categoryEfficiencyRank, 2);
    assert.equal(industryPageTwo.score, industryPool[1].score);
    assert.equal((await search({ period: '近7天' }))!.total, 0, 'an absent collection period must not reuse monthly data');
    assert.equal((await search({ period: '近30天' }))!.items[1].metrics.categoryEfficiencyRank, 1);
    assert.equal((await search({ keyword: 'no-matching-product' }))!.total, 0);
    assert.equal((await search({ gmvRange: '0-50K' }))!.total, 0);
    const productList = await app.inject({ method: 'GET', url: '/api/v1/product-selection/products?source=doubao_search&category=' + encodeURIComponent('服装'), headers });
    assert.equal(productList.statusCode, 200, productList.body);
    assert.deepEqual(productList.json().data.items.map((row) => row.metrics.categoryEfficiencyRank), [1, 2]);
    assert.deepEqual((await search({ leaderboard: 'gmv' }))!.items.map((row) => row.metadata.productId), ['222', '333', product.商品ID]);
    assert.deepEqual((await search({ leaderboard: 'sales' }))!.items.map((row) => row.metadata.productId), ['333', product.商品ID, '222']);
    assert.deepEqual((await search({ leaderboard: 'settlement' }))!.items.map((row) => row.metadata.productId), ['222', product.商品ID, '333']);
    assert.equal((await search({ gmvRange: '500K以上' }))!.total, 3);
    for (const extra of [{ keyword: 'Low' }, { keyword: 'Low', gmvRange: '500K以上' },
      { category: '服装' }, { page: 2, pageSize: 1 }, { period: '近30天' }, { leaderboard: 'sales' }]) {
      for (const item of (await search(extra))!.items) {
        const original = defaultOrder.find((row) => row.id === item.id)!;
        assert.equal(item.score, original.score);
        assert.equal(item.metrics.categoryEfficiencyRank, original.metrics.categoryEfficiencyRank);
        if (!('period' in extra)) assert.equal(item.metadata.scoringUpdatedAt, original.metadata.scoringUpdatedAt);
      }
    }
    const unchangedSnapshot = (await query('SELECT values,updated_at FROM workspace_settings WHERE workspace_id=$1 AND section=$2', [workspaceId, 'product-selection-scores']))!.rows[0];
    assert.deepEqual(unchangedSnapshot, initialSnapshot, 'filtering and API materialization must not rewrite the score snapshot');
    const changedLow = { ...low, 总播放量: '100000' };
    await writeFile(options.productsFile, [csv(product), ...[high, changedLow].map((row) => csv(row).slice(csv(row).indexOf('\n') + 1))].join('\n'));
    await importBuyinCsv(options);
    const refreshed = (await search())!.items;
    assert.equal(refreshed.find((row) => row.metadata.productId === '333')!.metrics.categoryEfficiencyRank, 1);
    assert.equal(refreshed.find((row) => row.metadata.productId === product.商品ID)!.metrics.categoryEfficiencyRank, 2);
    assert.equal(refreshed.find((row) => row.metadata.productId === '222')!.metadata.scoringUpdatedAt, defaultOrder[0].metadata.scoringUpdatedAt);
    assert.notEqual(refreshed.find((row) => row.metadata.productId === '333')!.metadata.scoringUpdatedAt, defaultOrder[2].metadata.scoringUpdatedAt);
    const materials = list.json().data.items;
    assert.equal(materials[0].score, 62);
    assert.deepEqual(materials[0].metadata.scoring.estimatedFields, ['videoSettlementYuan']);
    assert.ok(materials[0].metadata.selectionRule.pending.includes('merchantAccountType'));
    // Collection period must not be inferred from either import or publication date.
    const recent = await app.inject({ method: 'GET', url: '/api/v1/video-materials?period=' + encodeURIComponent('近7天'), headers });
    assert.equal(recent.json().data.total, 0);
    const monthBefore = (await search({ period: '近30天' }))!.items;
    const weekProduct = { ...product, 总结算金额: '90000', 近月结算金额: '90000', 总播放量: '80000' };
    const weekOnly = { ...product, 商品ID: '444', 商品标题: 'Weekly only' };
    const weekVideo = { ...video, 播放量: '123456' };
    const weekOnlyVideo = { ...video, 商品ID: '444', 视频ID: '7000000000000000001', 视频链接: 'https://www.douyin.com/video/7000000000000000001' };
    await writeFile(options.productsFile, csv(weekProduct) + '\n' + csv(weekOnly).split('\n').slice(1).join('\n'));
    await writeFile(options.videosFile, csv(weekVideo) + '\n' + csv(weekOnlyVideo).split('\n').slice(1).join('\n'));
    // A daily refresh of one leaderboard window must not archive the other
    // window's independent snapshots.
    await importBuyinCsv({ ...options, replace: true, dataPeriod: '近7天' });
    const weeks = (await search({ period: '近7天' }))!.items;
    const months = (await search({ period: '近30天' }))!.items;
    assert.equal(weeks.length, 2);
    assert.equal(months.length, 3);
    assert.deepEqual((await search({ period: '7d' }))!.items, weeks);
    assert.deepEqual((await search({ period: '30d' }))!.items, months);
    assert.equal((await search())!.total, 4);
    assert.equal(weeks.find(row => row.metadata.productId === product.商品ID)!.settlement, 90000);
    assert.deepEqual(months.map(row => [row.id, row.score, row.settlement, row.metadata.scoringUpdatedAt]),
      monthBefore.map(row => [row.id, row.score, row.settlement, row.metadata.scoringUpdatedAt]));
    const sourceRecordsBefore = (await query('SELECT * FROM products WHERE workspace_id=$1 ORDER BY id', [workspaceId]))!.rows;
    const sourceMetricsBefore = (await query('SELECT * FROM product_metrics WHERE workspace_id=$1 ORDER BY id', [workspaceId]))!.rows;
    for (const [period, expectedViews] of [['近7天', 123456], ['近30天', Number(video.播放量)]] as const) {
      // Period views reuse local IDs without writing display data over the latest import.
      const selected = await app.inject({ method: 'GET', url: '/api/v1/product-selection/products?source=doubao_search&period=' + encodeURIComponent(period), headers });
      assert.equal(selected.statusCode, 200, selected.body);
      const alias = await app.inject({ method: 'GET', url: '/api/v1/product-selection/products?source=doubao_search&period=' + (period === '近7天' ? '7d' : '30d'), headers });
      assert.equal(alias.statusCode, 200, alias.body);
      assert.deepEqual(alias.json().data.items, selected.json().data.items);
      const response = await app.inject({ method: 'GET', url: '/api/v1/video-materials?period=' + encodeURIComponent(period), headers });
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(response.json().data.items.find(row => row.id === before).views, expectedViews);
      assert.equal(response.json().data.items.find(row => row.id === before).metadata.dataPeriod, period);
      assert.equal(response.json().data.total, period === '近7天' ? 2 : 1);
    }
    assert.deepEqual((await query('SELECT * FROM products WHERE workspace_id=$1 ORDER BY id', [workspaceId]))!.rows, sourceRecordsBefore);
    assert.deepEqual((await query('SELECT * FROM product_metrics WHERE workspace_id=$1 ORDER BY id', [workspaceId]))!.rows, sourceMetricsBefore);
    assert.deepEqual((await search({ period: '近30天' }))!.items.map(row => [row.id, row.score, row.settlement]),
      monthBefore.map(row => [row.id, row.score, row.settlement]));
    assert.equal((await searchImportedProducts({ workspaceId: randomUUID(), page: 1, pageSize: 100 }))?.total, 0);
  } finally {
    await app.close();
    await withTransaction(async (client) => {
      for (const table of ['outbox_events', 'video_materials', 'product_metrics', 'products', 'workspace_settings', 'sessions', 'memberships']) await client.query(`DELETE FROM ${table} WHERE workspace_id=$1`, [workspaceId]);
      await client.query('DELETE FROM workspaces WHERE id=$1', [workspaceId]);
      await client.query('DELETE FROM organizations WHERE id=$1', [organizationId]);
      await client.query('DELETE FROM platform_administrators WHERE user_id=$1', [userId]);
      await client.query('DELETE FROM users WHERE id=$1', [userId]);
    });
    await rm(directory, { recursive: true, force: true });
  }
});

test('replacement prunes orphaned records and defers physical cleanup for shared safety', { skip: !process.env.DATABASE_URL }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'buyin-csv-prune-'));
  const organizationId = randomUUID(), workspaceId = randomUUID(), userId = randomUUID();
  const productsFile = join(directory, 'products.csv'), videosFile = join(directory, 'videos.csv');
  const csvRows = (rows: Record<string, string>[]) => rows.map((row, index) => index === 0 ? csv(row) : csv(row).slice(csv(row).indexOf('\n') + 1)).join('\n');
  const second = { ...product, 商品ID: '555', 商品标题: 'Referenced' };
  const deleted = { ...product, 商品ID: '666', 商品标题: 'Remove me' };
  const shared = { ...product, 商品ID: '777', 商品标题: 'Seven day only' };
  const videoFor = (item: Record<string, string>, id: string) => ({ ...video, 商品ID: item.商品ID, 商品标题: item.商品标题, 视频ID: id, 视频链接: `https://www.douyin.com/video/${id}` });
  const firstVideos = [video, videoFor(second, '7000000000000000002'), videoFor(deleted, '7000000000000000003')];
  const deletedObjects: string[] = [];
  const objectDeletion = t.mock.method(getObjectStorage(), 'deleteObject', async (bucket, objectKey) => {
    deletedObjects.push(`${bucket}/${objectKey}`);
    return true;
  });
  try {
    await withTransaction(async (client) => {
      await client.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'CSV prune']);
      await client.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspaceId, organizationId, 'CSV prune']);
      await client.query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [userId, userId + '@prune.invalid', 'CSV prune']);
    });
    await writeFile(productsFile, csvRows([product, second, deleted]));
    await writeFile(videosFile, csvRows(firstVideos));
    await importBuyinCsv({ productsFile, videosFile, workspaceId, dataPeriod: '近30天', replace: true });

    const staleVideo = (await query<{ id: string }>(`SELECT id FROM video_materials WHERE workspace_id=$1 AND metadata->>'sourceProductId'=$2`, [workspaceId, deleted.商品ID]))!.rows[0].id;
    const staleAssetId = randomUUID(), staleCoverId = randomUUID();
    await withTransaction(async (client) => {
      await client.query(`INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status)
        VALUES($1,$2,'prune-test','stale-video.mp4','video','video/mp4',1,'ready'),($3,$2,'prune-test','stale-cover.jpg','thumbnail','image/jpeg',1,'ready')`, [staleAssetId, workspaceId, staleCoverId]);
      await client.query('UPDATE assets SET source_asset_id=$1 WHERE id=$2', [staleAssetId, staleCoverId]);
      await client.query(`UPDATE video_materials SET asset_id=$1,metadata=metadata || $2::jsonb WHERE id=$3 AND workspace_id=$4`,
        [staleAssetId, JSON.stringify({ coverAssetId: staleCoverId }), staleVideo, workspaceId]);
      const referenced = await client.query<{ productId: string; videoId: string }>(`SELECT p.id AS "productId",v.id AS "videoId" FROM products p
        JOIN video_materials v ON v.product_id=p.id AND v.workspace_id=p.workspace_id
        WHERE p.workspace_id=$1 AND p.external_id=$2`, [workspaceId, `doubao-baiying:csv:${second.商品ID}`]);
      await client.query(`INSERT INTO generation_tasks(workspace_id,product_id,video_id,task_type,idempotency_key)
        VALUES($1,$2,$3,'video_generation',$4)`, [workspaceId, referenced.rows[0].productId, referenced.rows[0].videoId, randomUUID()]);
    });

    await writeFile(productsFile, csv(product));
    await writeFile(videosFile, csv(video));
    const replaced = await importBuyinCsv({ productsFile, videosFile, workspaceId, dataPeriod: '近30天', replace: true });
    assert.equal(replaced.cleanup.products, 1);
    assert.equal(replaced.cleanup.videos, 1);
    assert.equal(replaced.cleanup.assets, 2);
    assert.equal(deletedObjects.length, 0);
    assert.equal(replaced.cleanup.objectFilesDeleted, 0);
    assert.equal(replaced.cleanup.objectFilesPending, 2);
    assert.equal((await query('SELECT count(*)::int AS count FROM products WHERE workspace_id=$1 AND external_id=$2', [workspaceId, `doubao-baiying:csv:${deleted.商品ID}`]))!.rows[0].count, 0);
    assert.equal((await query('SELECT count(*)::int AS count FROM video_materials WHERE workspace_id=$1 AND metadata->>\'sourceProductId\'=$2', [workspaceId, deleted.商品ID]))!.rows[0].count, 0);
    assert.equal((await query('SELECT count(*)::int AS count FROM assets WHERE workspace_id=$1 AND id=ANY($2::uuid[])', [workspaceId, [staleAssetId, staleCoverId]]))!.rows[0].count, 0);
    const retained = (await query<{ status: string; metadata: Record<string, unknown>; archivedAt: string | null }>(`SELECT p.status,p.metadata,v.metadata->>'archivedAt' AS "archivedAt" FROM products p
      JOIN video_materials v ON v.product_id=p.id AND v.workspace_id=p.workspace_id
      WHERE p.workspace_id=$1 AND p.external_id=$2`, [workspaceId, `doubao-baiying:csv:${second.商品ID}`]))!.rows[0];
    assert.equal(retained.status, 'archived');
    assert.equal(retained.archivedAt === null, false);
    assert.equal('csvPeriods' in retained.metadata, false);

    const sharedVideo = videoFor(shared, '7000000000000000004');
    await writeFile(productsFile, csvRows([product, shared]));
    await writeFile(videosFile, csvRows([video, sharedVideo]));
    await importBuyinCsv({ productsFile, videosFile, workspaceId, dataPeriod: '近7天', replace: true });
    await writeFile(productsFile, csv(shared));
    await writeFile(videosFile, csv(sharedVideo));
    await importBuyinCsv({ productsFile, videosFile, workspaceId, dataPeriod: '近7天', replace: true });
    const periodState = (await query<{ productPeriods: Record<string, unknown>; videoPeriods: Record<string, unknown> }>(`SELECT p.metadata->'csvPeriods' AS "productPeriods",v.metadata->'csvPeriods' AS "videoPeriods" FROM products p
      JOIN video_materials v ON v.product_id=p.id AND v.workspace_id=p.workspace_id
      WHERE p.workspace_id=$1 AND p.external_id=$2`, [workspaceId, `doubao-baiying:csv:${product.商品ID}`]))!.rows[0];
    assert.deepEqual(Object.keys(periodState.productPeriods), ['近30天']);
    assert.deepEqual(Object.keys(periodState.videoPeriods), ['近30天']);
  } finally {
    objectDeletion.mock.restore();
    await withTransaction(async (client) => {
      await client.query(`DELETE FROM generation_task_events
        WHERE task_id IN (SELECT id FROM generation_tasks WHERE workspace_id=$1)`, [workspaceId]);
      for (const table of ['generation_tasks', 'video_materials', 'product_metrics', 'assets']) await client.query(`DELETE FROM ${table} WHERE workspace_id=$1`, [workspaceId]);
      await client.query('DELETE FROM products WHERE workspace_id=$1', [workspaceId]);
      await client.query('DELETE FROM workspace_settings WHERE workspace_id=$1', [workspaceId]);
      await client.query('DELETE FROM workspaces WHERE id=$1', [workspaceId]);
      await client.query('DELETE FROM organizations WHERE id=$1', [organizationId]);
      await client.query('DELETE FROM users WHERE id=$1', [userId]);
    });
    await rm(directory, { recursive: true, force: true });
  }
});
