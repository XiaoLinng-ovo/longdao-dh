import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { billingTestDatabase } from './billing-test-database.mts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { commitBuyinProduct } from '../apps/server/src/modules/buyin-product-delivery.ts';
import { BUYIN_RETENTION_MS, cleanupExpiredBuyinCollections } from '../apps/server/src/modules/buyin-collection-retention.ts';
import { searchImportedProducts } from '../apps/server/src/modules/product-selection/providers/imported-product-store.ts';
import { rankingBundle, rankingConfig } from './buyin-product-delivery.test.mts';

test('retained products participate in combined industry scoring without renewing batch timestamps or expiry', { skip: !process.env.DATABASE_URL }, async () => {
  const dispose = await billingTestDatabase();
  const directory = await mkdtemp(join(tmpdir(), 'buyin-retention-'));
  const previousDirectory = process.env.BUYIN_COLLECTOR_RUNS_DIR;
  process.env.BUYIN_COLLECTOR_RUNS_DIR = directory;
  try {
    const workspace = randomUUID(), org = randomUUID();
    await query("INSERT INTO organizations(id,name) VALUES($1,'Retention')", [org]);
    await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Retention')", [workspace, org]);
    const config = { ...rankingConfig, productsPerTarget: 5 };
    const now = new Date();
    const first = new Date(now.getTime() - BUYIN_RETENTION_MS);
    const second = new Date(now.getTime() - 24 * 60 * 60_000);
    const run = async (time: Date, products: string[], period: '3' | '4' = '3') => {
      const id = randomUUID();
      const path = join(directory, workspace, id);
      await mkdir(path, { recursive: true });
      await writeFile(join(path, 'output.csv'), 'fixture');
      await query(`INSERT INTO buyin_collection_runs(id,workspace_id,trigger_source,status,config,started_at,output_directory)
        VALUES($1,$2,'manual','running',$3,$4,$5)`, [id, workspace, config, time, path]);
      for (const product of products) {
        const input = rankingBundle(product, period);
        Object.assign(input.periods[0].product, { '近月结算金额': '1468662.33', '总结算金额': '1468662.33', '近周占比': '0.5', '总播放量': product === '104' ? '100000' : '2500000', '类目结算金额': '100000' });
        await commitBuyinProduct(id, workspace, config, input);
      }
      await query("UPDATE buyin_collection_runs SET status='succeeded',finished_at=$2 WHERE id=$1", [id, time]);
      return { id, path };
    };
    const old = await run(first, ['101', '102', '103', '105']);
    // Age the original observations before committing any refreshes.
    for (const table of ['products', 'video_materials']) {
      await query(`UPDATE ${table} SET metadata=jsonb_set(jsonb_set(metadata,'{importedAt}',to_jsonb($2::text)),
        '{csvPeriods,近7天,metadata,importedAt}',to_jsonb($2::text)) WHERE workspace_id=$1`, [workspace, first.toISOString()]);
    }
    await query('UPDATE buyin_collection_snapshots SET collected_at=$2 WHERE run_id=$1', [old.id, first]);
    const catalogue = async (period?: string) => Object.fromEntries((await searchImportedProducts({ workspaceId: workspace, period, page: 1, pageSize: 20 }))!.items.map(item => [String(item.metadata.productId), item]));
    const before = await catalogue('7d');
    const recent = await run(second, ['102', '103', '104']);
    const monthlyOld = await run(first, ['104'], '4');
    for (const table of ['products', 'video_materials']) {
      await query(`UPDATE ${table} SET metadata=jsonb_set(jsonb_set(metadata,'{importedAt}',to_jsonb($2::text)),
        '{csvPeriods,近30天,metadata,importedAt}',to_jsonb($2::text)) WHERE workspace_id=$1 AND metadata->>'collectionRunId'=$3`, [workspace, first.toISOString(), monthlyOld.id]);
    }
    await query('UPDATE buyin_collection_snapshots SET collected_at=$2 WHERE run_id=$1', [monthlyOld.id, first]);
    const after = await catalogue('7d');
    assert.deepEqual(Object.keys(after).sort(), ['101', '102', '103', '104', '105']);
    assert.equal(after['101'].metadata.collectionRunId, old.id);
    assert.equal(after['101'].metadata.collectionBatchAt, first.toISOString());
    assert.notEqual(before['101'].metadata.scoringUpdatedAt, after['101'].metadata.scoringUpdatedAt);
    assert.equal(after['101'].metadata.scoringUpdatedAt, after['102'].metadata.scoringUpdatedAt);
    assert.equal(after['101'].metadata.scoringScope, 'industry');
    assert.notEqual(before['101'].score, null);
    assert.equal(before['101'].metrics.categoryEfficiencyRank, 1);
    assert.equal(after['104'].metrics.categoryEfficiencyRank, 1);
    assert.equal(after['101'].metrics.categoryEfficiencyRank, 2);
    assert.notEqual(before['101'].score, after['101'].score);
    assert.equal(after['102'].metrics.categoryEfficiencyRank, 3);
    for (const id of ['102', '103', '104']) {
      assert.equal(after[id].metadata.collectionRunId, recent.id);
      assert.equal(after[id].metadata.collectionBatchAt, second.toISOString());
    }
    const history = await query('SELECT run_id FROM buyin_collection_snapshots WHERE source_product_id=\'102\'');
    assert.deepEqual(new Set(history?.rows.map(row => row.run_id)), new Set([old.id, recent.id]));
    await query(`INSERT INTO resource_items(workspace_id,category,canonical_key,material_id,title)
      SELECT workspace_id,'video','retention-reference',id,'Keep linked material' FROM video_materials
      WHERE workspace_id=$1 AND metadata->>'sourceProductId'='101'`, [workspace]);
    const swept = await cleanupExpiredBuyinCollections(now);
    assert.equal(swept.errors, 0);
    assert.equal(swept.snapshots, 5);
    assert.equal(swept.products, 1);
    assert.equal(swept.videos, 1);
    assert.equal(swept.runs, 2);
    const remaining = await catalogue('7d');
    assert.deepEqual(Object.keys(remaining).sort(), ['102', '103', '104']);
    assert.equal(remaining['102'].metrics.categoryEfficiencyRank, 2);
    assert.equal(remaining['104'].metrics.categoryEfficiencyRank, 1);
    assert.equal(remaining['102'].metadata.collectionBatchAt, second.toISOString());
    assert.notEqual(remaining['102'].metadata.scoringUpdatedAt, after['102'].metadata.scoringUpdatedAt);
    assert.deepEqual(Object.keys(await catalogue('30d')), []);
    assert.equal((await catalogue())['104'].metadata.collectionRunId, recent.id);
    const archived = await query(`SELECT p.status, v.metadata->>'archivedAt' AS archived
      FROM products p JOIN video_materials v ON v.product_id=p.id WHERE p.workspace_id=$1 AND p.metadata->>'productId'='101'`, [workspace]);
    assert.equal(archived?.rows[0].status, 'archived');
    assert.ok(archived?.rows[0].archived);
    await assert.rejects(access(old.path), { code: 'ENOENT' });
    await access(recent.path);
    assert.equal((await cleanupExpiredBuyinCollections(now)).runs, 0);
  } finally {
    if (previousDirectory === undefined) delete process.env.BUYIN_COLLECTOR_RUNS_DIR;
    else process.env.BUYIN_COLLECTOR_RUNS_DIR = previousDirectory;
    await rm(directory, { recursive: true, force: true });
    await dispose();
  }
});
