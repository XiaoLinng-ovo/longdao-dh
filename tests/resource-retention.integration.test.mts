import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { S3CompatibleStorage } from '../apps/server/src/infrastructure/storage.ts';
import { archiveAsset, archiveCompletedGeneration, archiveMaterial } from '../apps/server/src/modules/resource-center-service.ts';
import { resourceProjection } from '../apps/server/src/modules/resource-center.ts';
import { sweepResourceRetention } from '../apps/server/src/modules/resource-retention.ts';
import { billingTestDatabase } from './billing-test-database.mts';

test('15-day resource retention, shared storage safety and durable cleanup retries', {skip: !process.env.DATABASE_URL, timeout: 120000}, async t => {
  const dispose = await billingTestDatabase();
  const workspace = randomUUID(), peerWorkspace = randomUUID(), user = randomUUID(), peer = randomUUID(), org = randomUUID();
  const app = buildApp(); app.log.level = 'silent';
  const originalDelete = S3CompatibleStorage.prototype.deleteObject;
  const originalCheck = S3CompatibleStorage.prototype.checkObject;
  const removed: string[] = [];
  let rejectDeletion = false;
  let missingObject = false;
  let checkFails = false;
  S3CompatibleStorage.prototype.deleteObject = async (_bucket, key) => { if (rejectDeletion) return false; removed.push(key); return true; };
  S3CompatibleStorage.prototype.checkObject = async () => { if (checkFails) throw new Error('Storage unavailable'); return !missingObject; };
  let token = '';
  const list = async () => {
    const response = await app.inject({method: 'GET', url: '/api/v1/resource-center/items', headers: {authorization: 'Bearer ' + token}});
    assert.equal(response.statusCode, 200, response.body); return response.json().data;
  };
  const asset = async (type = 'image', ws = workspace, key = randomUUID(), parent: string | null = null) => {
    const id = randomUUID();
    await query(`INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status,source_asset_id)
      VALUES($1,$2,'retention-test',$3,$4,$5,10,'ready',$6)`, [id, ws, key, type, type === 'video' ? 'video/mp4' : 'image/png', parent]);
    return {id, key};
  };
  const save = (id: string, days: number, who = user) => withTransaction(client => archiveAsset(client,
    {workspaceId: workspace, userId: who, type: 'upload', sourceId: id, createdAt: new Date(Date.now() - days * 86400000).toISOString()}, id));
  const isDeleted = async (id: string) => Boolean((await query('SELECT deleted_at FROM assets WHERE id=$1', [id]))!.rows[0].deleted_at);
  try {
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [org, 'Retention test']);
    for (const ws of [workspace, peerWorkspace]) await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [ws, org, 'Retention test']);
    for (const who of [user, peer]) {
      await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [who, who + '@test.invalid', 'Retention user']);
      await query(`INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')`, [who, workspace]);
    }
    await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'all_features',now()+interval '30 days')",[org,user]);
    token = (await createSession(user, workspace)).token;
    const old = await asset(), thumbnail = await asset('thumbnail', workspace, randomUUID(), old.id);
    const oldResource = await save(old.id, 16);
    const fresh = await asset(); await save(fresh.id, 14.5);
    const shared = await asset('video'); await save(shared.id, 16);
    const alias = await asset('video', peerWorkspace, shared.key);
    const coworker = await asset(); await save(coworker.id, 16); await save(coworker.id, 1, peer);
    const task = randomUUID(), generated = await asset('video');
    await query(`INSERT INTO generation_tasks(id,workspace_id,created_by,task_type,idempotency_key,status,output_asset_id,created_at)
      VALUES($1::uuid,$2,$3,'product-video',$1::text,'succeeded',$4,now()-interval '16 days')`, [task, workspace, user, generated.id]);
    await withTransaction(client => archiveCompletedGeneration(client, workspace, task));
    await query(`UPDATE resource_item_sources SET created_at=now()-interval '16 days' WHERE source_id=$1`, [task]);
    const material = randomUUID();
    await query(`INSERT INTO video_materials(id,workspace_id,title,review_status,metadata)
      VALUES($1,$2,'Link only','pending','{"sourceUrl":"https://example.invalid/retention","requiresIngest":true,"downloadStatus":"link_only"}')`, [material, workspace]);
    await query('INSERT INTO video_favorites(workspace_id,user_id,material_id) VALUES($1,$2,$3)', [workspace, user, material]);
    await withTransaction(client => archiveMaterial(client, {workspaceId: workspace, userId: user, type: 'favorite', sourceId: material,
      createdAt: new Date(Date.now() - 16 * 86400000).toISOString()}, material));

    await t.test('all categories expire from first save and new sources cannot extend it', async () => {
      await withTransaction(client => archiveAsset(client, {workspaceId: workspace, userId: user, type: 'manual', sourceId: old.id}, old.id));
      const page = await list();
      assert.equal(page.total, 1);
      assert.equal(page.items[0].assetId, fresh.id);
      assert.equal(Date.parse(page.items[0].expiresAt) - Date.parse(page.items[0].savedAt), 15 * 86400000);
      const detail = await app.inject({method: 'GET', url: '/api/v1/resource-center/items/' + oldResource, headers: {authorization: 'Bearer ' + token}});
      assert.equal(detail.statusCode, 404);
      const summary = await app.inject({method: 'GET', url: '/api/v1/resource-center/summary', headers: {authorization: 'Bearer ' + token}});
      assert.deepEqual(summary.json().data.categories, {image: 1, video: 0, 'ai-video': 0});
      await assert.rejects(withTransaction(client => archiveAsset(client,
        {workspaceId: workspace, userId: user, type: 'manual', sourceId: old.id, restore: true}, old.id)), /15 天/);
    });
    await t.test('exactly 15 days is expired even before a cleanup sweep', async () => {
      await withTransaction(async client => {
        await client.query(`UPDATE resource_item_sources SET created_at=now()-interval '15 days' WHERE source_id=$1`, [fresh.id]);
        const rows = await client.query(resourceProjection + ' SELECT * FROM visible', [workspace, user, null]);
        assert.equal(rows.rowCount, 0);
        await client.query(`UPDATE resource_item_sources SET created_at=now()-interval '14 days 12 hours' WHERE source_id=$1`, [fresh.id]);
      });
    });
    const activeTask = randomUUID();
    await query(`INSERT INTO generation_tasks(id,workspace_id,created_by,task_type,idempotency_key,status,input_asset_id)
      VALUES($1::uuid,$2,$3,'image-edit',$1::text,'running',$4)`, [activeTask, workspace, user, old.id]);
    await t.test('expired entries disappear, but live tasks and other users keep their files', async () => {
      await sweepResourceRetention();
      assert.equal(await isDeleted(old.id), false);
      assert.equal(await isDeleted(thumbnail.id), false);
      assert.equal(await isDeleted(coworker.id), false);
      assert.equal(await isDeleted(fresh.id), false);
      assert.equal(await isDeleted(shared.id), true);
      assert.equal(await isDeleted(alias.id), false);
      assert.ok(!removed.includes(shared.key));
      assert.equal(await isDeleted(generated.id), true);
      assert.ok(removed.includes(generated.key));
    });
    await t.test('cleanup retries failed physical deletes, includes derivatives and blocks retired-key reuse', async () => {
      await query(`UPDATE generation_tasks SET status='cancelled' WHERE id=$1`, [activeTask]);
      rejectDeletion = true;
      const failed = await sweepResourceRetention();
      assert.equal(await isDeleted(old.id), true);
      assert.equal(await isDeleted(thumbnail.id), true);
      assert.equal(failed.failed, 2);
      assert.ok(!removed.includes(old.key));
      await assert.rejects(asset('image', peerWorkspace, old.key), /expired/);
      rejectDeletion = false;
      await query('UPDATE resource_storage_cleanup SET next_attempt_at=now() WHERE deleted_at IS NULL');
      assert.equal((await sweepResourceRetention()).deleted, 2);
      assert.ok(removed.includes(old.key)); assert.ok(removed.includes(thumbnail.key));
      assert.equal((await sweepResourceRetention()).deleted, 0);
    });
    await t.test('archive repair cannot resurrect expired generation records', async () => {
      await withTransaction(client => archiveCompletedGeneration(client, workspace, task));
      assert.equal((await list()).total, 1);
    });
    await t.test('an already absent object or bucket completes cleanup without endless retries', async () => {
      const absent = await asset(); await save(absent.id, 16);
      rejectDeletion = true; checkFails = true;
      assert.equal((await sweepResourceRetention()).failed, 1);
      checkFails = false;
      await query('UPDATE resource_storage_cleanup SET next_attempt_at=now() WHERE deleted_at IS NULL');
      rejectDeletion = true; missingObject = true;
      const result = await sweepResourceRetention();
      assert.equal(result.deleted, 1); assert.equal(result.failed, 0);
      assert.equal(await isDeleted(absent.id), true);
      rejectDeletion = false; missingObject = false;
    });
    await t.test('a live material source protects a derived video even before its resource asset ID is backfilled', async () => {
      const parent = await asset('video'); await save(parent.id, 16);
      const child = await asset('video', workspace, randomUUID(), parent.id), childMaterial = randomUUID();
      await query(`INSERT INTO video_materials(id,workspace_id,asset_id,title,review_status)
        VALUES($1,$2,$3,'Derived video','pending')`, [childMaterial, workspace, child.id]);
      await query('INSERT INTO video_favorites(workspace_id,user_id,material_id) VALUES($1,$2,$3)', [workspace, user, childMaterial]);
      const childResource = await withTransaction(client => archiveMaterial(client,
        {workspaceId:workspace,userId:user,type:'favorite',sourceId:childMaterial}, childMaterial));
      await query('UPDATE resource_items SET asset_id=NULL WHERE id=$1', [childResource]);
      await sweepResourceRetention();
      assert.equal(await isDeleted(parent.id), false); assert.equal(await isDeleted(child.id), false);
      assert.ok(!removed.includes(parent.key)); assert.ok(!removed.includes(child.key));
    });
    await t.test('private appeal evidence survives open cases and expires thirty days after closure', async () => {
      const screenshot=await asset(),caseId=randomUUID(),eventId=randomUUID();
      await query("UPDATE assets SET metadata=jsonb_build_object('kind','appeal-private','ownerUserId',$2::text),created_at=now()-interval '60 days' WHERE id=$1",[screenshot.id,user]);
      await query("INSERT INTO generation_appeals(id,user_id,workspace_id,task_id,category,description,status,request_key,evidence) VALUES($1,$2,$3,$4,'other','Retention evidence','processing',$5,'{}')",[caseId,user,workspace,task,randomUUID()]);
      await query("INSERT INTO appeal_events(id,appeal_id,actor_id,action,message,request_key) VALUES($1,$2,$3,'supplement','Screenshot evidence',$4)",[eventId,caseId,user,randomUUID()]);
      await query('INSERT INTO appeal_attachments(appeal_id,event_id,asset_id) VALUES($1,$2,$3)',[caseId,eventId,screenshot.id]);
      await sweepResourceRetention();assert.equal(await isDeleted(screenshot.id),false);
      await query("UPDATE generation_appeals SET status='resolved',updated_at=now()-interval '29 days' WHERE id=$1",[caseId]);
      await sweepResourceRetention();assert.equal(await isDeleted(screenshot.id),false);
      await query("UPDATE generation_appeals SET updated_at=now()-interval '31 days' WHERE id=$1",[caseId]);
      await sweepResourceRetention();assert.equal(await isDeleted(screenshot.id),true);assert.ok(removed.includes(screenshot.key));
    });
  } finally {
    S3CompatibleStorage.prototype.deleteObject = originalDelete;
    S3CompatibleStorage.prototype.checkObject = originalCheck;
    await app.close(); await dispose();
  }
});
