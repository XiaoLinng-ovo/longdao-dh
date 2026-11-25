import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { factAuditVersion } from '../apps/server/src/infrastructure/fission-facts.ts';
import { grantCredits } from '../apps/server/src/modules/billing/service.ts';
import { loadFissionReference } from '../apps/server/src/modules/fission-reference.ts';
import { assertRecreationSnapshot } from '../apps/server/src/infrastructure/recreation-policy.ts';
import { billingTestDatabase } from './billing-test-database.mts';

test('independent recreation strategies persist and invalidate script confirmation, retry and both pending quotes', {
  skip: !process.env.DATABASE_URL, timeout: 60000,
}, async () => {
  const dispose = await billingTestDatabase();
  const app = buildApp(); app.log.level = 'silent';
  const [org, workspace, owner, asset, picture, video] = Array.from({length:6}, () => randomUUID());
  let token = '';
  const call = async (method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, payload?: unknown, status = 200, code?: string) => {
    const response = await app.inject({ method, url, headers: { authorization: 'Bearer ' + token }, ...(payload ? { payload } : {}) });
    assert.equal(response.statusCode, status, response.body);
    const parsed = response.json();
    if (code) assert.equal(parsed.error?.code, code, response.body);
    return parsed.data;
  };
  try {
    await withTransaction(async c => {
      await c.query("INSERT INTO organizations(id,name) VALUES($1,'Policy fixture')", [org]);
      await c.query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Policy workspace')", [workspace,org]);
      await c.query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Policy operator')", [owner,owner+'@test.invalid']);
      await c.query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')", [owner,workspace]);
      await c.query("INSERT INTO user_access_policies(user_id,can_generate_video) VALUES($1,true)", [owner]);
      await c.query("INSERT INTO platform_ai_capabilities(capability,base_url,api_key,model,voice,enabled) VALUES('speech','http://127.0.0.1:9','fixture','fixture-speech','fixture-voice',true)");
      await c.query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'trial',now()+interval '1 month')", [org,owner]);
      await grantCredits(c,{ organizationId:org,workspaceId:workspace,actorId:owner,credits:1000,kind:'gift',key:'recreation-policy',note:'Fixture' });
      for (const [id,key,type,mime] of [[asset,'ref.mp4','video','video/mp4'],[picture,'cup.png','image','image/png']]) {
        await c.query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture',$3,$4,$5,100,'ready')",[id,workspace,key,type,mime]);
      }
      await c.query("INSERT INTO video_materials(id,workspace_id,asset_id,title,duration_seconds) VALUES($1,$2,$3,'Policy source',5)",[video,workspace,asset]);
    });
    token = (await createSession(owner, workspace)).token;
    const createdSession = await call('POST','/api/v1/recreation-sessions', {});
    const session = { id:createdSession.id, ...await call('PUT','/api/v1/recreation-sessions/'+createdSession.id, { ...createdSession, name:'白色水杯', appearance:'白色杯身', facts:['容量500ml'], imageAssetIds:[picture] }) };
    let batch = await call('POST','/api/v1/fission-batches',{ sourceIds:[video],requestKey:randomUUID(),recreationSessionId:session.id });
    const path = '/api/v1/fission-batches/'+batch.id;
    const item = () => batch.items[0];
    const save = (fields:Record<string,unknown>, status=200, code?:string) => call('PATCH',path+'/items/'+item().id,{ revision:item().revision,...fields },status,code);
    const quote = (stage:string) => call('POST',path+'/plan',{ stage,itemIds:[item().id],requestKey:randomUUID() });
    const seed = async (stage:string,type:string,status:string,parameters:Record<string,unknown>,version?:Record<string,unknown>) => {
      const id=randomUUID(), key=randomUUID(), variant=stage==='generate'?1:0;
      await query('INSERT INTO generation_tasks(id,workspace_id,video_id,task_type,status,idempotency_key,parameters,created_by) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8)',[id,workspace,video,type,status,key,JSON.stringify(parameters),owner]);
      await query('INSERT INTO fission_batch_tasks(task_id,batch_id,item_id,workspace_id,stage,variant,revision,dispatched) VALUES($1,$2,$3,$4,$5,$6,$7,true)',[id,batch.id,item().id,workspace,stage,variant,item().revision]);
      if(version)await query('INSERT INTO generation_versions(workspace_id,task_id,version,parameters) VALUES($1,$2,1,$3::jsonb)',[workspace,id,JSON.stringify(version)]);
      return { id,key };
    };
    const initial = { version:1,variants:['structure','structure'] };
    const changed = { version:1,variants:['opening','scene'] };
    batch = await save({count:2});
    for(const policy of [{ version:1,variants:['scene'] },{ ...initial,prompt:'injection' },{ version:1,variants:['scene','unknown'] }])
      await save({draft:{recreationPolicy:policy}},400,'RECREATION_POLICY_INVALID');
    const productBatch = await call('POST','/api/v1/fission-batches',{ sourceIds:[video],requestKey:randomUUID() });
    await call('PATCH','/api/v1/fission-batches/'+productBatch.id+'/items/'+productBatch.items[0].id,{ revision:1,draft:{ recreationPolicy:{version:1,variants:['scene']} } },400,'RECREATION_POLICY_UNSUPPORTED');
    const originalQuote = await quote('create');
    const scriptParameters = originalQuote.specs.find((spec:any)=>spec.stage==='storyboard')?.body.parameters;
    assert.deepEqual(scriptParameters?.recreationPolicy,initial,JSON.stringify(originalQuote.skipped));
    assert.ok(assertRecreationSnapshot(scriptParameters));
    assert.equal(originalQuote.specs.find((spec:any)=>spec.stage==='transcript').body.parameters.recreationPolicy,undefined);
    batch = await save({draft:{recreationPolicy:changed}});
    await call('POST',path+'/commit',{ operationId:originalQuote.operationId },409,'BATCH_PLAN_CHANGED');
    batch = await save({count:3});
    assert.deepEqual(item().draft.recreationPolicy.variants,['opening','scene','structure']);
    batch = await save({count:2});
    batch = await call('GET',path);
    assert.deepEqual(item().draft.recreationPolicy,changed);
    const copied = await call('POST',path+'/copy',{requestKey:randomUUID()});
    assert.deepEqual(copied.items[0].draft.recreationPolicy,changed);
    batch = await save({draft:{recreationPolicy:initial}});

    const reference = await seed('transcript','frame-analysis','succeeded',{ workflowVersion:2,transcribeAudio:true },{
      analysisEvidence:{ analysisBasis:'video-frames',audioAnalyzed:true,videoId:video,inputAssetId:asset,durationSeconds:5,
        frames:[{assetId:asset,timeSeconds:0},{assetId:asset,timeSeconds:4}],referenceCoverage:{mode:'visual-only',omittedSegments:1} },
      aiStructuredOutput:{ scene:'桌边展示水杯外观与容量',creativeMethod:{hookPattern:'Question',pacing:'Fast',demonstration:'Details',conversion:'Specifications',reusableTechniques:['Close ups'],avoidCopying:['Original creator']},
        shots:[{visual:'Reference clip',sellingPoint:'Example',sourceStartSeconds:0,sourceEndSeconds:5}] },
    });
    const transcriptRevision=(await loadFissionReference(workspace,reference.id)).revision;
    const output={variants:[{title:'桌边水杯',creativeConcept:'展示办公环境中的水杯',adaptationNotes:'采用细节镜头',shots:[{durationSeconds:5,visual:'特写桌边杯身',videoPrompt:'白杯置于深色办公桌，固定侧光',voiceover:'喝水可以用这只五百毫升的杯子。',sellingPoint:'容量500ml',factIds:[1]}]},
      {title:'晨间备水',creativeConcept:'从晨间整理切入容量展示',adaptationNotes:'采用动作开场',shots:[{durationSeconds:5,visual:'取出杯具并转动杯身',videoPrompt:'明亮窗边，镜头仰拍杯身，缓慢横移',voiceover:'看这只白杯，容量五百毫升。',sellingPoint:'容量500ml',factIds:[1]}]}]};
    const { generationSnapshot: _snapshot,recreationPolicy: _policy,recreationVariantCount: _count,adaptationPolicyVersion: _adaptation,...legacy } = scriptParameters;
    const board = await seed('storyboard','storyboard','succeeded',{ ...legacy,referenceAnalysisKey:reference.key },{
      ...legacy,analysisTaskId:reference.id,transcriptRevision,productBrief:{revision:session.revision},sourceContext:{videoId:video},aiStructuredOutput:output,factAuditVersion,
    });
    batch = await call('GET',path);
    const oldToken = item().storyboardToken;
    assert.ok(oldToken,item().readiness);
    assert.equal(item().storyboardPolicy,undefined,'old default scripts remain compatible');
    await query('UPDATE fission_batch_items SET storyboard_confirmation=$2 WHERE id=$1',[item().id,oldToken]);
    const videoQuote = await quote('generate');
    assert.equal(videoQuote.specs.length,2,JSON.stringify(videoQuote.skipped));
    for(const [index,spec] of videoQuote.specs.entries()) {
      assert.ok(assertRecreationSnapshot(spec.body.parameters));
      assert.equal(spec.body.parameters.generationSnapshot.storyboardVariantIndex,index);
      assert.equal(spec.body.parameters.generationSnapshot.storyboardConfirmation,oldToken);
    }
    batch = await save({draft:{recreationPolicy:changed}});
    assert.equal(item().storyboardToken,null);
    assert.equal(item().storyboardConfirmed,false);
    assert.deepEqual(item().draft.storyboardOutput,output);
    await call('POST',path+'/confirm-storyboard',{ itemId:item().id,token:oldToken },409,'STORYBOARD_POLICY_CHANGED');
    await call('POST',path+'/commit',{ operationId:videoQuote.operationId },409,'BATCH_PLAN_CHANGED');
    const newQuote = await quote('create');
    assert.deepEqual(newQuote.specs.map((spec:any)=>spec.stage),['storyboard']);
    assert.deepEqual(newQuote.specs[0].body.parameters.recreationPolicy,changed);
    assert.equal(newQuote.specs[0].body.parameters.generationSnapshot.reference,reference.key);
    await query("UPDATE generation_tasks SET status='running' WHERE id=$1",[board.id]);
    await save({draft:{recreationPolicy:initial}},409,'FISSION_ITEM_LOCKED');
    await query("UPDATE generation_tasks SET status='failed' WHERE id=$1",[board.id]);
    assert.match((await quote('retry')).skipped[0].reason,/不能复用旧策略断点/);
    const newerParameters=newQuote.specs[0].body.parameters;
    const adaptedOutput={variants:output.variants.map(plan=>({...plan,adaptation:{strategyVersion:1,sourceDurationSeconds:5,targetDurationSeconds:5,
      coreObjective:'展示容量',selectedFactIds:[1],retainedMethods:['demonstration'],
      omittedMethods:['hookPattern','pacing','conversion'].map(method=>({method,reason:'time-budget'})),
      actionOutline:[{shotIndex:1,action:'连续展示杯身'}]}}))};
    const newer=await seed('storyboard','storyboard','succeeded',newerParameters,{
      ...newerParameters,analysisTaskId:reference.id,transcriptRevision,productBrief:{revision:session.revision},sourceContext:{videoId:video},aiStructuredOutput:adaptedOutput,factAuditVersion,
    });
    batch = await call('GET',path);
    assert.deepEqual(item().storyboardPolicy,changed);
    assert.ok(item().storyboardToken,item().readiness);
    assert.notEqual(item().storyboardToken,oldToken);
    await call('POST',path+'/confirm-storyboard',{ itemId:item().id,token:oldToken },409,'STORYBOARD_STALE');
    await seed('generate','product-video','failed',{storyboardTaskId:newer.id});
    await save({draft:{recreationPolicy:initial}},409,'FISSION_ITEM_LOCKED');
    assert.equal((await query('SELECT count(*)::int AS n FROM billing_reservations'))!.rows[0].n,0,'stale quotes never reserve credits');
    assert.equal((await query('SELECT count(*)::int AS n FROM generation_tasks'))!.rows[0].n,4,'only test fixtures exist');
  } finally {
    try { await app.close(); } finally { await dispose(); }
  }
});
