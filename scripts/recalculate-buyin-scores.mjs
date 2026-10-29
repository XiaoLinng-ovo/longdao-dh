import { parseArgs } from 'node:util';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { closeDatabase, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { importedRowToProduct } from '../apps/server/src/modules/product-selection/providers/imported-product-store.ts';
import { scoreProductSelectionPool } from '../apps/server/src/modules/product-selection/scoring.ts';
import { upsertProduct } from '../apps/server/src/modules/product-selection/persistence.ts';
import { scoreVideoPool } from '../apps/server/src/modules/video-scoring.ts';

const { values } = parseArgs({ options: { workspace: { type: 'string' }, apply: { type: 'boolean', default: false }, output: { type: 'string', default: 'artifacts' } } });
if (!values.workspace) throw new Error('--workspace is required');
const directory = resolve(values.output);
await mkdir(directory, { recursive: true });
const stamp = Date.now();
try {
  const report = await withTransaction(async (client) => {
    const workspace = values.workspace;
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`creator-import:${workspace}`]);
    const products = await client.query(`SELECT id, external_id AS "externalId", title, category_path AS "categoryPath", metadata
      FROM products WHERE workspace_id=$1 AND status='active' AND metadata->>'collectionFormat'='buyin-csv-v1' ORDER BY id FOR UPDATE`, [workspace]);
    const videos = await client.query(`SELECT id,product_id AS "productId",views,conversion_rate::float AS "conversionRate",metadata,created_at AS "createdAt"
      FROM video_materials WHERE workspace_id=$1 AND metadata->>'collectionFormat'='buyin-csv-v1' AND metadata->>'archivedAt' IS NULL ORDER BY id FOR UPDATE`, [workspace]);
    if (!products.rowCount || !videos.rowCount) throw new Error('No active CSV collection in this workspace');
    const metrics = await client.query('SELECT * FROM product_metrics WHERE workspace_id=$1 AND product_id=ANY($2::uuid[])', [workspace, products.rows.map((row) => row.id)]);
    const items = scoreProductSelectionPool(products.rows.map((row) => importedRowToProduct({ ...row, metrics: {} }, workspace)));
    const materials = scoreVideoPool(videos.rows);
    const backupPath = join(directory, `buyin-score-backup-${stamp}.json`);
    if (values.apply) {
      await writeFile(backupPath, JSON.stringify({ workspace, at: new Date().toISOString(), products: products.rows, productMetrics: metrics.rows, videos: videos.rows }, null, 2), { flag: 'wx' });
      for (const item of items) await upsertProduct(client, workspace, item);
      for (const video of materials) await client.query('UPDATE video_materials SET metadata=$3::jsonb,updated_at=now() WHERE workspace_id=$1 AND id=$2', [workspace, video.id, JSON.stringify(video.metadata)]);
    }
    const details = items.map((item) => {
      const source = item.metadata.sourceScoring;
      const scoring = item.metadata.scoring;
      const raw = item.metadata.rawCollection.rawCsv;
      return { productId: item.metadata.productId, title: item.title, category: item.industry,
        previousTotal: source.total, total: item.score, scoring,
        previousWeekShareScore: source.recentWeekShareScore, previousEfficiencyRank: source.categoryEfficiencyRank,
        previousEfficiencyScore: source.categoryEfficiencyScore,
        categorySettlementRaw: raw['类目结算金额'], reportedWeekShare: raw['近周占比'],
        sourceGmv: raw['GMV(结算/佣金)'], calculatedGmv: item.gmv,
        gmvDifference: item.gmv !== null && Number.isFinite(Number(raw['GMV(结算/佣金)'])) ? Number((item.gmv - Number(raw['GMV(结算/佣金)'])).toFixed(2)) : null,
      };
    }).sort((a, b) => (b.total ?? -1) - (a.total ?? -1) || a.productId.localeCompare(b.productId));
    return { workspace, applied: values.apply, ...(values.apply ? { backupPath } : {}), at: new Date().toISOString(),
      products: { count: items.length, changedTotals: details.filter((row) => row.previousTotal !== row.total).length,
        changedWeekShareScores: details.filter((row) => row.previousWeekShareScore !== row.scoring.recentWeekShareScore).length,
        changedEfficiencyRanks: details.filter((row) => row.previousEfficiencyRank !== row.scoring.categoryEfficiencyRank).length,
        changedEfficiencyScores: details.filter((row) => row.previousEfficiencyScore !== row.scoring.categoryEfficiencyScore).length,
        estimatedTotals: details.filter((row) => row.scoring.estimatedFields?.length).length,
        gmvDiscrepanciesOverOneCent: details.filter((row) => Math.abs(row.gmvDifference ?? 0) > .01).length, details },
      videos: { count: materials.length, scored: materials.filter((row) => row.score !== null).length,
        awaitingScoringRule: materials.filter((row) => row.score === null).length,
        invalidConversion: materials.filter((row) => row.metadata.conversionBounds === null).length,
        merchantStatusUnknown: materials.filter((row) => row.metadata.selectionRule.pending.includes('merchantAccountType')).length,
        topFiveVerified: materials.filter((row) => row.metadata.selectionRule.topFiveQualified).length,
        ruleIneligible: materials.filter((row) => row.metadata.selectionRule.failures.length).length,
        details: materials.map((row) => ({ id: row.id, sourceVideoId: row.metadata.sourceVideoId, score: row.score,
          scoring: row.metadata.scoring, selectionRule: row.metadata.selectionRule })) },
      limitations: ['Product category settlement and video settlement use explicitly labelled lower-bound estimates, not exact amounts.',
        'Weekly settlement amount is absent: the CSV week/month ratio is used but cannot be independently verified.',
        'Category efficiency ranking covers the complete imported category pool, not the platform-wide catalogue.',
        'GMV follows CSV settlement/commission estimate; trend growth is unavailable and is not fabricated.',
        'Fans over 50000 have no unambiguous scoring rule; conversion rank has no specified composite weight.',
        'Merchant status and most exact conversion rates are unavailable; do not claim verified non-merchant top-five picks.'] };
  });
  const reportPath = join(directory, `buyin-score-audit-${stamp}.json`);
  await writeFile(reportPath, JSON.stringify(report, null, 2), { flag: 'wx' });
  console.log(JSON.stringify({ ...report, products: { ...report.products, details: undefined }, videos: { ...report.videos, details: undefined }, reportPath }, null, 2));
} finally {
  await closeDatabase();
}
