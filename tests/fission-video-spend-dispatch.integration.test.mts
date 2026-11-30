import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { billingTestDatabase } from './billing-test-database.mts';
import { query,withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.ts';
import { withGenerationExecution } from '../apps/server/src/infrastructure/generation-execution.ts';
import { requireEnterpriseCapability,ENTERPRISE_AI_ORIGIN } from '../apps/server/src/infrastructure/ai-providers/enterprise-config.ts';
import { encryptSecret } from '../apps/server/src/modules/settings/secrets.ts';
import { authorizeFissionSpendAccount,authorizeFissionTaskBudget,readFissionSpendBudget,linkFissionSpendRecovery } from '../apps/server/src/modules/fission-spend-commitments.ts';
import { copyShotAttempts } from '../apps/server/src/modules/original-shot-attempts.ts';
import { authorizeFissionVideoSpend } from '../apps/server/src/modules/fission-chat-spend-dispatch.ts';
import { originalShot } from '../apps/server/src/modules/original-shot-service.ts';
import { defaultVideoSettings } from '../apps/server/src/modules/fission-original.ts';

test('real shot service reserves video money atomically, preserves paid jobs and fences uncertain dispatch',{skip:!process.env.DATABASE_URL,timeout:120000},async t=>{
  const dispose=await billingTestDatabase(),org=randomUUID(),workspace=randomUUID(),sibling=randomUUID(),actor=randomUUID(),reader=randomUUID(),source=randomUUID();
  const storage=getObjectStorage(),saved={isConfigured:storage.isConfigured,readObject:storage.readObject,putObject:storage.putObject,deleteObject:storage.deleteObject};
  const objects=new Map<string,Buffer>();storage.isConfigured=()=>true;
  storage.readObject=async(_bucket,key)=>{const bytes=objects.get(key);assert.ok(bytes);return bytes;};
  storage.putObject=async value=>{const bytes=Buffer.from(value.body);objects.set(value.objectKey,bytes);return {bucket:'fixture',objectKey:value.objectKey,byteSize:bytes.length};};
  storage.deleteObject=async(_bucket,key)=>objects.delete(key);
  let mode='valid',quotes=0,posts=0,polls=0,downloads=0;
  let atSubmit:(()=>Promise<void>)|undefined,atQuote:(()=>Promise<void>)|undefined;
  let bytes:Buffer=Buffer.alloc(0);
  t.mock.method(globalThis,'fetch',async(url:Parameters<typeof fetch>[0],options?:RequestInit)=>{
    const target=new URL(String(url));assert.equal(target.origin,ENTERPRISE_AI_ORIGIN,'no external provider calls');
    if(target.pathname==='/v1/sub2api/videos/pricing'){
      quotes++;await atQuote?.();
      if(mode==='quote-error')return new Response('{}',{status:503});
      const parameters=JSON.parse(String(options?.body));
      return new Response(JSON.stringify({...parameters,pricing_version:'fixture-pricing',amount:mode==='expensive'?'0.3':mode==='missing-amount'?undefined:'0.1',currency:mode==='wrong-currency'?'CNY':'USD'}));
    }
    if(options?.method==='POST'){
      assert.equal(target.pathname,'/v1/videos');posts++;await atSubmit?.();
      assert.ok(options.body instanceof FormData);assert.equal(options.body.get('seconds'),'5');assert.equal(options.body.get('model'),'seedance-2.0-mini');
      assert.ok(new Headers(options.headers).get('Idempotency-Key'));
      if(mode==='disconnect')throw new TypeError('mock video submission lost');
      if(mode==='503')return new Response('{}',{status:503});
      if(mode==='rejected')return new Response('{"error":{"code":"invalid_request_error"}}',{status:400});
      return new Response(JSON.stringify({id:'cash-video-job-'+posts,status:'completed',seconds:5}));
    }
    assert.equal(options?.method,'GET');
    if(target.pathname.endsWith('/content')){downloads++;return mode==='download-failure'?new Response('{}',{status:403}):new Response(new Uint8Array(bytes));}
    polls++;return new Response(JSON.stringify({id:target.pathname.split('/').at(-1),status:'completed',seconds:5}));
  });
  try{
    bytes=execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i','color=c=green:s=64x64:r=24:d=5','-an','-c:v','libx264','-threads','1','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],{windowsHide:true,timeout:20000,maxBuffer:1024*1024});
    await query("INSERT INTO organizations(id,name) VALUES($1,'Video cash fixture')",[org]);
    for(const id of [workspace,sibling])await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')",[id,org]);
    for(const id of [actor,reader])await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Fixture')",[id,id+'@fixture.invalid']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin'),($1,$3,'tenant_admin'),($4,$2,'brand_operator')",[actor,workspace,sibling,reader]);
    await query('INSERT INTO enterprise_ai_settings(organization_id,enabled) VALUES($1,true)',[org]);
    await query("INSERT INTO enterprise_ai_configs(id,organization_id,name,model,secret) VALUES($1,$2,'Video fixture','seedance-2.0-mini',$3::jsonb)",[source,org,JSON.stringify(encryptSecret('mock-video-key'))]);
    await query("INSERT INTO enterprise_ai_bindings(organization_id,capability,config_id) VALUES($1,'video_generation',$2)",[org,source]);
    const until=new Date(Date.now()+3600000).toISOString(),digest='a'.repeat(64),basis='b'.repeat(64),supplier='c'.repeat(64),quoteEvidence='d'.repeat(64);
    const account=await authorizeFissionSpendAccount({workspaceId:workspace,actorId:actor,currency:'USD',limit:'100',validUntil:until,expectedRevision:0,evidenceSha256:digest,enabled:true});
    const config={...defaultVideoSettings,...await requireEnterpriseCapability(workspace,'video_generation'),configId:'platform:video_generation'};
    const make=async(limit='0.4',grant=true)=>{
      const taskId=randomUUID(),token=randomUUID();
      await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,parameters,idempotency_key,execution_token,created_by) VALUES($1,$2,'product-video','running','{\"videoQuoteJournalVersion\":1}'::jsonb,$3,$4,$5)",[taskId,workspace,randomUUID(),token,actor]);
      const scope={workspaceId:workspace,taskId};await authorizeFissionTaskBudget({...scope,actorId:actor,accountId:account.id,limit,evidenceSha256:digest});
      const authorization={...scope,actorId:actor,sourceConfigId:source,sourceRevision:1,bindingRevision:1,enterpriseRevision:1,maxRequestAmount:'0.2',costBasisSha256:basis,supplierAccountSha256:supplier,validUntil:until,videoMaxClipSeconds:5,videoQuoteNoChargeSha256:quoteEvidence};
      if(grant)await authorizeFissionVideoSpend(authorization);
      const input={...scope,variantIndex:1,shot:{index:1,durationSeconds:5,visual:'White cup',videoPrompt:'Show the cup on a desk',voiceover:'A cup',sellingPoint:'500ml',factIds:[1]},
        brief:{name:'Cup',facts:['500ml'],appearance:'White cup',prohibitedClaims:'',imageAssetIds:[randomUUID()]},config,
        reference:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4ZkAAAAASUVORK5CYII=','base64'),onProgress:async()=>undefined};
      return {scope,authorization,input,token,run:()=>withGenerationExecution(token,()=>originalShot(input))};
    };
    const rows=async(taskId:string)=>(await query('SELECT * FROM fission_spend_commitments WHERE task_id=$1',[taskId]))!.rows;
    const attempt=async(taskId:string)=>(await query('SELECT a.*,s.provider_job_id AS shot_job FROM original_shot_attempts a JOIN fission_original_shots s ON s.current_attempt_id=a.id WHERE s.task_id=$1',[taskId]))!.rows[0];
    const network=()=>({quotes,posts,polls,downloads});
    await t.test('pause after quote prevents video POST, resumes the same prepared attempt and leaves cached paid media readable',async()=>{
      const value=await make(),before=network();
      await query('UPDATE generation_tasks SET input_snapshot=$2::jsonb WHERE id=$1',[value.scope.taskId,JSON.stringify({outputQualityPolicy:{qualityResilienceVersion:2}})]);
      atQuote=async()=>{await query('INSERT INTO quality_resilience_dispatch_controls(workspace_id,paused,updated_by) VALUES($1,true,$2) ON CONFLICT(workspace_id) DO UPDATE SET paused=true',[workspace,actor]);};
      try{
        await assert.rejects(value.run(),{code:'QUALITY_RESILIENCE_DISPATCH_PAUSED'});
        const pending=await attempt(value.scope.taskId);assert.equal(pending.status,'prepared');assert.equal(posts,before.posts);
        const money=(await rows(value.scope.taskId))[0];assert.equal(money.status,'held');
        atQuote=undefined;await query('UPDATE quality_resilience_dispatch_controls SET paused=false WHERE workspace_id=$1',[workspace]);
        const result=await value.run();assert.equal(posts,before.posts+1);assert.equal((await attempt(value.scope.taskId)).id,pending.id);
        assert.equal((await rows(value.scope.taskId))[0].id,money.id);
        await query('UPDATE quality_resilience_dispatch_controls SET paused=true WHERE workspace_id=$1',[workspace]);
        const paid=network();assert.equal((await value.run()).generatedAssetId,result.generatedAssetId);assert.deepEqual(network(),paid);
      }finally{atQuote=undefined;await query('DELETE FROM quality_resilience_dispatch_controls WHERE workspace_id=$1',[workspace]);}
    });
    await t.test('video authorization is explicit, scoped, immutable and cannot omit quote no-charge or change duration',async()=>{
      const value=await make('0.4',false);
      await assert.rejects(authorizeFissionVideoSpend({...value.authorization,actorId:reader}),{code:'FISSION_SPEND_ADMIN_REQUIRED'});
      await assert.rejects(authorizeFissionVideoSpend({...value.authorization,workspaceId:sibling}),{code:'FISSION_SPEND_BUDGET_REQUIRED'});
      for(const extra of [{videoQuoteNoChargeSha256:''},{videoMaxClipSeconds:0},{videoMaxClipSeconds:61}])await assert.rejects(authorizeFissionVideoSpend({...value.authorization,...extra}),{code:'FISSION_SPEND_STAGE_AUTHORIZATION_INVALID'});
      const first=await authorizeFissionVideoSpend(value.authorization);assert.deepEqual(await authorizeFissionVideoSpend(value.authorization),{id:first.id,reused:true});
      await assert.rejects(authorizeFissionVideoSpend({...value.authorization,videoMaxClipSeconds:6}),{code:'FISSION_SPEND_STAGE_AUTHORIZATION_CHANGED'});
      await assert.rejects(query('UPDATE fission_chat_spend_authorizations SET video_max_clip_seconds=6 WHERE id=$1',[first.id]),/append only/);
    });
    await t.test('actual paid POST observes both submitting attempt and dispatching reservation, then cached shot costs nothing extra',async()=>{
      const value=await make(),before=network();
      atSubmit=async()=>{const money=await rows(value.scope.taskId),shot=await attempt(value.scope.taskId);assert.equal(money.length,1);assert.equal(money[0].status,'dispatching');assert.equal(money[0].reserved_amount,'0.200000000000');assert.equal(money[0].request_key,shot.id);assert.equal(shot.status,'submitting');};
      try{
        const first=await value.run(),second=await value.run();assert.equal(first.generatedAssetId,second.generatedAssetId);assert.equal(first.generatedSeconds,5);
        assert.equal(posts-before.posts,1);assert.equal(quotes-before.quotes,1);assert.equal(downloads-before.downloads,1);
        const money=(await rows(value.scope.taskId))[0];assert.equal(money.status,'dispatching');assert.equal(money.settled_amount,null);assert.equal(money.provider_request_id,first.providerJobId);
        assert.equal((await readFissionSpendBudget({...value.scope,actorId:actor})).taskOccupied,'0.200000000000');
        const quote=(await query('SELECT evidence FROM original_video_quote_observations WHERE task_id=$1',[value.scope.taskId]))!.rows[0].evidence;assert.equal(quote.amount,'0.1','quote is observed separately, not substituted for fixed risk reservation');
      }finally{atSubmit=undefined;}
    });
    for(const invalid of ['expensive','wrong-currency','missing-amount','quote-error'])await t.test(invalid+' quote never crosses paid dispatch and the original prepared attempt can recover',async()=>{
      const value=await make(),before=network();mode=invalid;
      try{await assert.rejects(value.run());assert.equal(posts,before.posts);assert.deepEqual(await rows(value.scope.taskId),[]);const pending=await attempt(value.scope.taskId);assert.equal(pending.status,'prepared');
        mode='valid';await value.run();assert.equal(posts-before.posts,1);assert.equal((await attempt(value.scope.taskId)).id,pending.id);
      }finally{mode='valid';}
    });
    await t.test('missing grant and insufficient budget stop without submitting; missing grant can be explicitly authorized later',async()=>{
      const value=await make('0.4',false),before=network();await assert.rejects(value.run(),{code:'FISSION_SPEND_VIDEO_AUTHORIZATION_REQUIRED'});assert.deepEqual(network(),before);
      const id=(await attempt(value.scope.taskId)).id;await authorizeFissionVideoSpend(value.authorization);await value.run();assert.equal((await attempt(value.scope.taskId)).id,id);
      const small=await make('0.1'),paidBefore=posts;await assert.rejects(small.run(),{code:'FISSION_SPEND_TASK_EXHAUSTED'});assert.equal(posts,paidBefore);assert.equal((await attempt(small.scope.taskId)).status,'prepared');assert.deepEqual(await rows(small.scope.taskId),[]);
      const longer=await make(),beforeLong=network();longer.input.shot.durationSeconds=6;
      await assert.rejects(longer.run(),{code:'FISSION_SPEND_VIDEO_DURATION_UNAUTHORIZED'});assert.deepEqual(network(),beforeLong);assert.deepEqual(await rows(longer.scope.taskId),[]);
    });
    await t.test('cash rejection inside the shared transaction rolls back attempt submission and resumes the same held request',async()=>{
      const value=await make(),before=posts;let changed=false;
      value.input.onProgress=async()=>undefined;
      // The final account check runs after reserve inside the same transaction as the shot transition.
      await query("CREATE FUNCTION deny_fixture_video_dispatch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.status='dispatching' THEN RAISE EXCEPTION 'FIXTURE_DISPATCH_STOPPED'; END IF; RETURN NEW; END $$");
      await query('CREATE TRIGGER deny_fixture_video_dispatch BEFORE UPDATE ON fission_spend_commitments FOR EACH ROW EXECUTE FUNCTION deny_fixture_video_dispatch()');
      try{await assert.rejects(value.run(),/FIXTURE_DISPATCH_STOPPED/);changed=true;assert.equal(posts,before);assert.equal((await attempt(value.scope.taskId)).status,'prepared');assert.equal((await rows(value.scope.taskId))[0].status,'held');}
      finally{await query('DROP TRIGGER deny_fixture_video_dispatch ON fission_spend_commitments');await query('DROP FUNCTION deny_fixture_video_dispatch()');}
      assert.equal(changed,true);const id=(await attempt(value.scope.taskId)).id;await value.run();assert.equal(posts-before,1);assert.equal((await attempt(value.scope.taskId)).id,id);assert.equal((await rows(value.scope.taskId)).length,1);
    });
    await t.test('execution replacement after atomic dispatch marking is fenced before the HTTP POST and never freed for resend',async()=>{
      const value=await make(),before=posts;
      await query("CREATE FUNCTION replace_fixture_video_owner() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.status='dispatching' THEN UPDATE generation_tasks SET execution_token=gen_random_uuid() WHERE id=NEW.task_id; END IF; RETURN NEW; END $$");
      await query('CREATE TRIGGER replace_fixture_video_owner AFTER UPDATE ON fission_spend_commitments FOR EACH ROW EXECUTE FUNCTION replace_fixture_video_owner()');
      try{await assert.rejects(value.run(),{code:'GENERATION_EXECUTION_REPLACED'});assert.equal(posts,before);assert.equal((await attempt(value.scope.taskId)).status,'unknown');assert.equal((await rows(value.scope.taskId))[0].status,'unknown-execution');}
      finally{await query('DROP TRIGGER replace_fixture_video_owner ON fission_spend_commitments');await query('DROP FUNCTION replace_fixture_video_owner()');}
      const token=(await query('SELECT execution_token FROM generation_tasks WHERE id=$1',[value.scope.taskId]))!.rows[0].execution_token;
      const snapshot=network();await assert.rejects(withGenerationExecution(token,()=>originalShot(value.input)),{code:'VIDEO_SUBMISSION_UNCERTAIN'});assert.deepEqual(network(),snapshot);
    });
    for(const failure of ['disconnect','503','rejected'])await t.test(failure+' keeps uncertain money occupied and cannot requote or resubmit',async()=>{
      const value=await make(),before=network();mode=failure;
      try{await assert.rejects(value.run());assert.equal(posts-before.posts,1);assert.equal((await rows(value.scope.taskId))[0].status,'unknown-execution');
        const used=await readFissionSpendBudget({...value.scope,actorId:actor});assert.equal(used.taskOccupied,'0.200000000000');const after=network();mode='valid';await assert.rejects(value.run());assert.deepEqual(network(),after);
      }finally{mode='valid';}
    });
    await t.test('copied recovery tasks retain the original monetary request key and cannot spend again after uncertain charges',async()=>{
      const value=await make();mode='rejected';await assert.rejects(value.run());mode='valid';
      const original=await attempt(value.scope.taskId),money=(await rows(value.scope.taskId))[0];assert.equal(original.status,'prepared');
      await query("UPDATE generation_tasks SET status='failed' WHERE id=$1",[value.scope.taskId]);
      const recovered=randomUUID(),token=randomUUID();await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,parameters,idempotency_key,execution_token,created_by) VALUES($1,$2,'product-video','queued','{\"videoQuoteJournalVersion\":1}'::jsonb,$3,$4,$5)",[recovered,workspace,randomUUID(),token,actor]);
      await linkFissionSpendRecovery({workspaceId:workspace,fromTaskId:value.scope.taskId,toTaskId:recovered,actorId:actor});
      await withTransaction(c=>copyShotAttempts(c,value.scope.taskId,recovered));
      const copied=await attempt(recovered);assert.notEqual(copied.id,original.id);assert.equal(copied.spend_origin_attempt_id,original.id);
      await assert.rejects(query('UPDATE original_shot_attempts SET spend_origin_attempt_id=NULL WHERE id=$1',[copied.id]),/VIDEO_SPEND_ORIGIN_IMMUTABLE/);
      await query("UPDATE generation_tasks SET status='running' WHERE id=$1",[recovered]);const before=network();
      await assert.rejects(withGenerationExecution(token,()=>originalShot({...value.input,taskId:recovered})),{code:'FISSION_SPEND_INHERITED_REQUEST'});assert.deepEqual(network(),before);assert.deepEqual(await rows(recovered),[]);
      assert.equal((await rows(value.scope.taskId))[0].id,money.id);assert.equal((await readFissionSpendBudget({workspaceId:workspace,taskId:recovered,actorId:actor})).taskOccupied,'0.200000000000');
    });
    await t.test('download failure resumes the paid job with no new quote, POST or reservation even after account is closed',async()=>{
      const value=await make(),before=network();mode='download-failure';await assert.rejects(value.run());const money=(await rows(value.scope.taskId))[0];assert.equal(money.status,'unknown-execution');
      const savedJob=(await attempt(value.scope.taskId)).shot_job;assert.match(savedJob,/cash-video-job-/);
      await query('UPDATE fission_spend_accounts SET accept_reservations=false WHERE id=$1',[account.id]);
      try{mode='valid';const restored=await value.run();assert.equal(restored.providerJobId,savedJob);assert.equal(quotes-before.quotes,1);assert.equal(posts-before.posts,1);assert.equal((await rows(value.scope.taskId)).length,1);assert.equal((await rows(value.scope.taskId))[0].id,money.id);}
      finally{await query('UPDATE fission_spend_accounts SET accept_reservations=true WHERE id=$1',[account.id]);mode='valid';}
    });
    await t.test('source change after quote prevents submission and does not consume a declared cash request',async()=>{
      const value=await make(),before=posts;atQuote=async()=>{await query('UPDATE enterprise_ai_configs SET runtime_revision=2 WHERE id=$1',[source]);};
      try{await assert.rejects(value.run(),{code:'FISSION_SPEND_VIDEO_SOURCE_CHANGED'});assert.equal(posts,before);assert.deepEqual(await rows(value.scope.taskId),[]);assert.equal((await attempt(value.scope.taskId)).status,'prepared');}
      finally{atQuote=undefined;await query('UPDATE enterprise_ai_configs SET runtime_revision=1 WHERE id=$1',[source]);}
    });
    await t.test('concurrent actual shots share the enterprise remainder and only one paid POST is admitted',async()=>{
      const left=await make(),right=await make(),before=posts;
      const limit=(await query("SELECT (COALESCE(sum(CASE WHEN status='settled' THEN settled_amount WHEN status='released' THEN 0 ELSE reserved_amount END),0)+0.2)::text AS amount FROM fission_spend_commitments WHERE account_id=$1",[account.id]))!.rows[0].amount;
      await authorizeFissionSpendAccount({workspaceId:workspace,actorId:actor,currency:'USD',limit,validUntil:until,expectedRevision:1,evidenceSha256:digest,enabled:true});
      let arrived=0,release!:()=>void;const barrier=new Promise<void>(resolve=>{release=resolve;});
      atQuote=async()=>{if(++arrived===2)release();await barrier;};
      try{
        const results=await Promise.allSettled([left.run(),right.run()]);
        assert.equal(results.filter(value=>value.status==='fulfilled').length,1);
        const rejected=results.find(value=>value.status==='rejected');assert.ok(rejected?.status==='rejected');
        assert.equal(rejected.reason.code,'FISSION_SPEND_ENTERPRISE_EXHAUSTED');assert.equal(posts-before,1);
        assert.equal((await rows(left.scope.taskId)).length+(await rows(right.scope.taskId)).length,1);
      }finally{atQuote=undefined;await authorizeFissionSpendAccount({workspaceId:workspace,actorId:actor,currency:'USD',limit:'100',validUntil:until,expectedRevision:2,evidenceSha256:digest,enabled:true});}
    });
    assert.equal((await query('SELECT count(*)::int AS n FROM billing_ledger'))!.rows[0].n,0,'cash commitments never masquerade as platform credits');
  }finally{Object.assign(storage,saved);await dispose();}
});
