import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { S3CompatibleStorage } from '../apps/server/src/infrastructure/storage.ts';
import { archiveCompletedGeneration } from '../apps/server/src/modules/resource-center-service.ts';
import { billingTestDatabase } from './billing-test-database.mts';

test('creations are private for all roles; only completed media is enterprise-shared', { skip: !process.env.DATABASE_URL, timeout: 90000 }, async t => {
  const dispose = await billingTestDatabase(), app = buildApp();
  app.log.level = 'silent';
  const org = randomUUID(), workspace = randomUUID(), outside = randomUUID();
  const owner = randomUUID(), peer = randomUUID(), outsider = randomUUID();
  const task = randomUUID(), completed = randomUUID(), peerTask = randomUUID();
  const clip = randomUUID(), final = randomUUID(), frame = randomUUID(), batch = randomUUID(), recreation = randomUUID();
  const tokens = new Map<string, string>();
  let storageCalls = 0;
  t.mock.method(S3CompatibleStorage.prototype, 'checkObject', async () => { storageCalls++; return true; });
  t.mock.method(S3CompatibleStorage.prototype, 'createDownloadUrl', async () => ({ url: 'https://storage.invalid/final.mp4', expiresAt: new Date().toISOString() }));
  t.mock.method(S3CompatibleStorage.prototype, 'openObject', async () => { storageCalls++; return { body: Readable.from(Buffer.alloc(16)), contentLength: 16 }; });
  async function call(user: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown, expected = 200) {
    const response = await app.inject({ method, url, headers: { authorization: 'Bearer ' + tokens.get(user) }, ...(payload === undefined ? {} : { payload }) });
    assert.equal(response.statusCode, expected, method + ' ' + url + ': ' + response.body);
    return response.headers['content-type']?.includes('application/json') ? response.json().data : response.rawPayload;
  }
  try {
    await query("INSERT INTO organizations(id,name) VALUES($1,'Privacy fixture')", [org]);
    for (const id of [workspace, outside]) await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Privacy workspace')", [id, org]);
    for (const id of [owner, peer, outsider]) {
      await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Privacy user')", [id, id + '@privacy.test']);
      const ws = id === outsider ? outside : workspace;
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')", [id, ws]);
      tokens.set(id, (await createSession(id, ws)).token);
    }
    await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'all_features',now()+interval '30 days')", [org, owner]);
    for (const [id, creator, status] of [[task, owner, 'failed'], [completed, owner, 'succeeded'], [peerTask, peer, 'succeeded']]) {
      await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,created_by,parameters) VALUES($1,$2,'product-video',$3,$1::uuid::text,$4,$5::jsonb)",
        [id, workspace, status, creator, JSON.stringify({ renderMode: 'ai-original', audioMode: 'model-native', privateScript: 'PRIVATE_CREATION_SENTINEL' })]);
    }
    for (const [id, kind] of [[clip, 'clip'], [final, 'final'], [frame, 'analysis-frame']]) {
      await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status,metadata) VALUES($1,$2,'fixture',$1::uuid::text,'video','video/mp4',16,'ready',$3::jsonb)",
        [id, workspace, JSON.stringify({ kind, ...(id === frame ? { taskId: task } : {}) })]);
    }
    await query("INSERT INTO fission_original_shots(workspace_id,task_id,variant_index,shot_index,plan_hash,provider_job_id,asset_id) VALUES($1,$2,1,1,'fixture','fixture',$3)", [workspace, task, clip]);
    await query('UPDATE generation_tasks SET output_asset_id=$2 WHERE id=$1', [completed, final]);
    await query('INSERT INTO fission_batches(id,workspace_id,created_by,request_key,selection_key) VALUES($1,$2,$3,$1::uuid::text,$1::uuid::text)', [batch, workspace, owner]);
    await query("INSERT INTO recreation_sessions(id,workspace_id,created_by,name,appearance,prohibited_claims) VALUES($1,$2,$3,'Private recreation','Private appearance','Private restrictions')", [recreation, workspace, owner]);
    await withTransaction(c => archiveCompletedGeneration(c, workspace, completed));

    await t.test('owner keeps task, clip, transcript endpoint and recreation access', async () => {
      assert.equal((await call(owner, 'GET', '/api/v1/generation-tasks')).total, 2);
      assert.equal((await call(owner, 'GET', '/api/v1/generation-tasks/' + task)).id, task);
      assert.equal((await call(owner, 'GET', '/api/v1/generation-tasks/' + task + '/clips')).clips[0].assetId, clip);
      assert.equal((await call(owner, 'GET', '/api/v1/recreation-sessions/' + recreation)).name, 'Private recreation');
      await call(owner, 'GET', '/api/v1/assets/' + clip + '/content');
    });
    for (const role of ['brand_operator', 'tenant_admin', 'platform_admin']) {
      await t.test(role + ' cannot access another creator even in the same workspace', async () => {
        await query('UPDATE memberships SET role=$2 WHERE user_id=$1 AND workspace_id=$3', [peer, role, workspace]);
        if (role === 'platform_admin') await query('INSERT INTO platform_administrators(user_id) VALUES($1)', [peer]);
        const list = await call(peer, 'GET', '/api/v1/generation-tasks');
        assert.equal(list.total, 1); assert.equal(list.items[0].id, peerTask);
        assert.equal((await call(peer, 'GET', '/api/v1/creation-history')).total, 0);
        assert.equal((await call(peer, 'GET', '/api/v1/creation-preparations')).total, 0);
        for (const suffix of ['', '/versions', '/clips', '/native-speech-review']) await call(peer, 'GET', '/api/v1/generation-tasks/' + task + suffix, undefined, 404);
        for (const command of ['cancel', 'retry']) await call(peer, 'POST', '/api/v1/generation-tasks/' + task + '/' + command, {}, 404);
        await call(peer, 'POST', '/api/v1/generation-tasks/' + completed + '/versions', { parameters: {} }, 404);
        await call(peer, 'POST', '/api/v1/generation-tasks/' + task + '/native-speech-review', { assetId: clip, receiptKey: null, action: 'recheck' }, 404);
        for (const suffix of ['', '/history']) await call(peer, 'GET', '/api/v1/fission-batches/' + batch + suffix, undefined, 404);
        await call(peer, 'PATCH', '/api/v1/fission-batches/' + batch + '/metadata', { title: 'Not mine' }, 404);
        await call(peer, 'POST', '/api/v1/fission-batches/' + batch + '/copy', { requestKey: randomUUID() }, 404);
        await call(peer, 'DELETE', '/api/v1/fission-batches/' + batch, undefined, 404);
        await call(peer, 'GET', '/api/v1/recreation-sessions/' + recreation, undefined, 404);
        await call(peer, 'PUT', '/api/v1/recreation-sessions/' + recreation + '/images', { imageAssetIds: [] }, 404);
        for (const suffix of ['', '/history']) await call(peer, 'GET', '/api/v1/fission-pipeline/transcripts/' + task + suffix, undefined, 404);
        const before = storageCalls;
        for (const id of [clip, frame]) for (const suffix of ['/content', '/download-url']) await call(peer, 'GET', '/api/v1/assets/' + id + suffix, undefined, 404);
        assert.equal(storageCalls, before, 'denied media must not reach storage');
        const assets = await call(peer, 'GET', '/api/v1/assets');
        assert.ok(!assets.items.some((a: { id: string }) => a.id === clip || a.id === frame || a.id === final));
      });
    }
    await t.test('shared final is visible and downloadable without exposing its private workspace', async () => {
      const list = await call(peer, 'GET', '/api/v1/resource-center/items?category=ai-video');
      assert.equal(list.total, 1);
      const item = list.items[0];
      assert.equal(item.assetId, final);
      for (const key of ['generationTaskId', 'batchId', 'batchItemId', 'taskStatus', 'progress', 'taskError', 'workspaceUrl']) assert.equal(item[key], null, key);
      assert.equal(item.permittedActions.openWorkspace, false);
      assert.equal(item.permittedActions.download, true);
      assert.equal(item.sources[0].id, null);
      assert.ok(!JSON.stringify(item).includes('PRIVATE_CREATION_SENTINEL'));
      assert.equal((await call(peer, 'GET', '/api/v1/resource-center/items/' + item.id)).assetId, final);
      await call(peer, 'GET', '/api/v1/assets/' + final + '/content');
      await call(peer, 'GET', '/api/v1/assets/' + final + '/download-url');
      await call(peer, 'DELETE', '/api/v1/assets/' + final, undefined, 404);
      await call(peer, 'GET', '/api/v1/resource-center/generation/' + completed, undefined, 404);
      assert.equal((await call(outsider, 'GET', '/api/v1/resource-center/items')).total, 0);
      await call(outsider, 'GET', '/api/v1/assets/' + final + '/content', undefined, 404);
    });
    await t.test('task references and idempotency cannot recover another users private task', async () => {
      await call(peer, 'POST', '/api/v1/generation-tasks', { type: 'storyboard', idempotencyKey: randomUUID(), parameters: { analysisTaskId: task } }, 404);
      await call(peer, 'POST', '/api/v1/generation-tasks/' + peerTask + '/versions', { parameters: {}, outputAssetIds: [clip] }, 404);
      await call(peer, 'POST', '/api/v1/generation-tasks/' + peerTask + '/versions', { parameters: {}, outputAssetIds: [final] }, 404);
      await call(peer, 'POST', '/api/v1/generation-tasks', { type: 'product-video', idempotencyKey: task, parameters: { renderMode: 'ai-original', audioMode: 'model-native', privateScript: 'PRIVATE_CREATION_SENTINEL' } }, 409);
      assert.equal((await query('SELECT count(*)::int AS n FROM generation_tasks'))!.rows[0].n, 3);
    });
    await t.test('personal correction evidence cannot be listed or disabled by peers', async () => {
      const product=randomUUID(), ruleIds:string[]=[];
      await query("INSERT INTO products(id,workspace_id,title) VALUES($1,$2,'Privacy product')",[product,workspace]);
      for(const [id,creator] of [[task,owner],[peerTask,peer]]) {
        const version=randomUUID(),review=randomUUID(),rule=randomUUID();ruleIds.push(rule);
        await query('INSERT INTO generation_versions(id,workspace_id,task_id,version) VALUES($1,$2,$3,1)',[version,workspace,id]);
        await query("INSERT INTO fission_transcript_reviews(id,workspace_id,analysis_task_id,analysis_version_id,transcript,confirmed_by) VALUES($1,$2,$3,$4,'{}'::jsonb,$5)",[review,workspace,id,version,creator]);
        await query("INSERT INTO fission_transcript_correction_memory(id,workspace_id,review_id,product_id,original,corrected) VALUES($1,$2,$3,$4,'Original','Corrected')",[rule,workspace,review,product]);
      }
      const url='/api/v1/fission-pipeline/correction-memory';
      const mine=await call(owner,'GET',url+'?productId='+product);
      assert.deepEqual(mine.items.map((item:{id:string})=>item.id),[ruleIds[0]]);
      const theirs=await call(peer,'GET',url+'?productId='+product);
      assert.deepEqual(theirs.items.map((item:{id:string})=>item.id),[ruleIds[1]]);
      await call(peer,'DELETE',url+'/'+ruleIds[0],undefined,404);
      await call(owner,'DELETE',url+'/'+ruleIds[0]);
      assert.equal((await query('SELECT enabled FROM fission_transcript_correction_memory WHERE id=$1',[ruleIds[1]]))!.rows[0].enabled,true);
    });
    await t.test('shared media does not grant partial clips or private task access', async () => {
      await query("INSERT INTO resource_items(workspace_id,canonical_key,category,title,asset_id,generation_task_id) VALUES($1,$2,'ai-video','Mislabelled checkpoint',$3,$4)", [workspace, 'asset:' + clip, clip, task]);
      const ri = (await query('SELECT id FROM resource_items WHERE asset_id=$1', [clip]))!.rows[0].id;
      await query("INSERT INTO resource_item_sources(workspace_id,user_id,resource_id,source_type,source_id,source_slot) VALUES($1,$2,$3,'generation',$4,$5)", [workspace, owner, ri, task, clip]);
      assert.equal((await call(peer, 'GET', '/api/v1/resource-center/items?category=ai-video')).total, 1);
      await call(peer, 'GET', '/api/v1/assets/' + clip + '/content', undefined, 404);
      await query('UPDATE assets SET deleted_at=now() WHERE id=$1', [final]);
      assert.equal((await call(peer, 'GET', '/api/v1/resource-center/items?category=ai-video')).total, 0);
      await query('UPDATE assets SET deleted_at=NULL WHERE id=$1', [final]);
      await query("UPDATE resource_item_sources SET created_at=now()-interval '16 days' WHERE source_id=$1", [completed]);
      assert.equal((await call(peer, 'GET', '/api/v1/resource-center/items?category=ai-video')).total, 0);
      await call(peer, 'GET', '/api/v1/assets/' + final + '/content', undefined, 404);
    });
  } finally { await app.close(); await dispose(); }
});
