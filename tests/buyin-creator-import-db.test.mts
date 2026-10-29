import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep, basename } from 'node:path';
import { getPool, closeDatabase, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { importCreatorCollection } from '../apps/server/src/modules/product-selection/creator-importer.ts';
after(closeDatabase);
test('creator replacement is scoped, backed up, append-idempotent and atomic on failure', { skip: !process.env.DATABASE_URL }, async () => {
  const client = await getPool()!.connect();
  const directory = await mkdtemp(join(tmpdir(), 'buyin-creator-test-'));
  let seq = 0;
  const transaction: typeof withTransaction = async (callback) => {
    const savepoint = `creator_import_${seq++}`;
    await client.query(`SAVEPOINT ${savepoint}`);
    try {
      const result = await callback(client);
      await client.query(`RELEASE SAVEPOINT ${savepoint}`);
      return result;
    } catch (error) {
      await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
      await client.query(`RELEASE SAVEPOINT ${savepoint}`);
      throw error;
    }
  };
  try {
    await client.query('BEGIN');
    const org = randomUUID(), workspace = randomUUID(), otherWorkspace = randomUUID();
    await client.query('INSERT INTO organizations (id,name) VALUES ($1,$2)', [org, '达人导入测试']);
    for (const id of [workspace, otherWorkspace]) await client.query('INSERT INTO workspaces (id,organization_id,name) VALUES ($1,$2,$3)', [id,org,'临时工作区']);
    const legacy = async (id: string, scope = workspace, mode = 'creator', source = 'doubao_search') => {
      const result = await client.query(`INSERT INTO products (workspace_id,external_platform,external_id,title,category_path,metadata,status)
        VALUES ($1,$2,$3,$3,'{服装}',$4::jsonb,'active') RETURNING id`, [scope,source,id,JSON.stringify({importedFrom:'final_products.json',selectionMode:mode})]);
      return result.rows[0].id;
    };
    const oldId = await legacy('legacy-creator');
    const protectedIds = [await legacy('legacy-merchant',workspace,'merchant'),await legacy('mock',workspace,'creator','mock'),await legacy('other',otherWorkspace)];
    const file = join(directory,'products.json');
    const collection = (title = '新达人商品') => ({sourcePlatform:'巨量百应',targetMode:'creator',products:[{sourceProductId:'3842458838368387430',title,category:'服装',periodMetrics:{'7d':{salesVolume:'256'}},price:{value:109}}]});
    await writeFile(file,JSON.stringify(collection()));
    const options = {backupDirectory:directory,transaction};
    const result = await importCreatorCollection(file,workspace,{...options,replace:true});
    assert.equal(result.archivedCount,1); assert.equal(result.activeCount,1);
    const backup = JSON.parse(await readFile(result.backupPath!,'utf8'));
    assert.equal(backup.products[0].id,oldId);
    const status = async (id: string) => (await client.query('SELECT status FROM products WHERE id=$1',[id])).rows[0].status;
    assert.equal(await status(oldId),'archived');
    for (const id of protectedIds) assert.equal(await status(id),'active');
    await writeFile(file,JSON.stringify(collection('追加更新标题')));
    const append = await importCreatorCollection(file,workspace,options);
    assert.equal(append.activeCount,1); assert.deepEqual(append.productIds,result.productIds);
    const failingTransaction: typeof withTransaction = (callback) => transaction(async (db) => {
      const proxy = new Proxy(db,{get(target,key) {
        if (key==='query') return (...args: unknown[]) => {
          if (String(args[0]).includes('INSERT INTO products')) throw new Error('forced-upsert-failure');
          return (target.query as Function).apply(target,args);
        };
        return Reflect.get(target,key);
      }});
      return callback(proxy);
    });
    await assert.rejects(importCreatorCollection(file,workspace,{...options,replace:true,transaction:failingTransaction}),/forced-upsert-failure/);
    assert.equal(await status(result.productIds![0]),'active');
    for (const id of protectedIds) assert.equal(await status(id),'active');
  } finally {
    await client.query('ROLLBACK').catch(()=>undefined); client.release();
    const resolvedDirectory = resolve(directory);
    assert.ok(resolvedDirectory.startsWith(resolve(tmpdir()) + sep) && basename(resolvedDirectory).startsWith('buyin-creator-test-'), 'Only remove our resolved temporary test directory');
    await rm(resolvedDirectory,{recursive:true,force:true});
  }
});
