import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Readable} from 'node:stream';
import sharp from 'sharp';
import {test} from 'node:test';
import {billingTestDatabase} from './billing-test-database.mts';
import {buildApp} from '../apps/server/src/app.ts';
import {query,withTransaction} from '../apps/server/src/infrastructure/postgres.ts';
import {createSession} from '../apps/server/src/infrastructure/session.ts';
import {getObjectStorage} from '../apps/server/src/infrastructure/storage.ts';
import {processOutboxDispatchJob} from '../apps/server/src/workers/outbox-dispatch.ts';
import {scanGenerationAnomalies} from '../apps/server/src/modules/generation-anomalies.ts';
import {readProductImages} from '../apps/server/src/modules/fission-original.ts';

test('generation appeal lifecycle, private evidence, manual ledger and reliable inbox',{skip:!process.env.DATABASE_URL,timeout:120000},async t=>{
  const dispose=await billingTestDatabase(),app=buildApp();app.log.level='silent';
  try{
    const org=randomUUID(),workspace=randomUUID(),owner=randomUUID(),peer=randomUUID(),admin=randomUUID(),task=randomUUID(),foreign=randomUUID();
    await query("INSERT INTO organizations(id,name) VALUES($1,'Appeal fixture')",[org]);
    await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Appeal fixture'),($3,$2,'Other')",[workspace,org,foreign]);
    for(const id of [owner,peer,admin]){await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Fixture')",[id,id+'@test.invalid']);await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[id,workspace]);}
    await query('INSERT INTO platform_administrators(user_id) VALUES($1)',[admin]);
    const tokens={owner:(await createSession(owner,workspace)).token,peer:(await createSession(peer,workspace)).token,admin:(await createSession(admin,null)).token};
    await query("INSERT INTO generation_tasks(id,workspace_id,created_by,task_type,status,idempotency_key,error_code,parameters,provider_result) VALUES($1,$2,$3,'product-video','failed',$1::uuid::text,'ORIGINAL_NATIVE_SCRIPT_MISMATCH',$4::jsonb,$5::jsonb)",[task,workspace,owner,JSON.stringify({apiKey:'must-not-leak',aiStructuredOutput:{title:'Saved script',shots:[{index:1,voiceover:'Saved words',visual:'Product'}]}}),JSON.stringify({metadata:{videoAttempt:{stage:'poll',model:'fixture',upstreamRequestId:'job-fixture',secret:'must-not-leak'}}})]);
    const call=async(path:string,method='GET',body?:unknown,token=tokens.owner,status=200)=>{const response=await app.inject({method:method as any,url:'/api/v1/'+path,headers:token?{authorization:'Bearer '+token}:{},...(body!==undefined?{payload:body}:{})});assert.equal(response.statusCode,status,response.body);return response.json().data;};
    let appeal:any;
    const submit={taskId:task,category:'billing',description:'Failed video with a charge question',requestKey:randomUUID()};
    await t.test('unauthenticated and another creator cannot submit; expired subscription does not block appeal',async()=>{
      await call('my/appeals','POST',submit,'',401);await call('my/appeals','POST',submit,tokens.peer,404);
      appeal=await call('my/appeals','POST',submit);assert.equal(appeal.status,'pending');assert.equal(appeal.evidence,undefined);assert.equal(appeal.canAccessTask,true);
    });
    await t.test('duplicate concurrent submissions reuse the same open case without a second event',async()=>{
      const copies=await Promise.all([call('my/appeals','POST',submit),call('my/appeals','POST',{...submit,requestKey:randomUUID()})]);assert.ok(copies.every(x=>x.id===appeal.id));
      assert.equal((await query('SELECT count(*)::int n FROM appeal_events'))!.rows[0].n,1);
    });
    const mine=()=>call('my/appeals/'+appeal.id);
    const full=()=>call('platform/generation-appeals/'+appeal.id,'GET',undefined,tokens.admin);
    const event=async(action:string,message='Public support response',adminMode=true,expected=200,key=randomUUID(),version?:number)=>{
      const current=await (adminMode?full():mine());const result=await call((adminMode?'platform/generation-appeals/':'my/appeals/')+appeal.id+'/events','POST',{action,message,requestKey:key,version:version??current.version},adminMode?tokens.admin:tokens.owner,expected);if(expected===200)appeal=result;return result;
    };
    await t.test('tenant administrators and peers cannot inspect others private cases',async()=>{
      await query("UPDATE memberships SET role='tenant_admin' WHERE user_id=$1",[peer]);
      await call('my/appeals/'+appeal.id,'GET',undefined,tokens.peer,404);
      await call('platform/generation-appeals/'+appeal.id,'GET',undefined,tokens.peer,403);
      assert.equal((await call('my/appeals','GET',undefined,tokens.peer)).total,0);
    });
    await t.test('support gets whitelisted execution evidence, no configuration secrets',async()=>{
      const data=await full();assert.equal(data.evidence.task.errorCode,'ORIGINAL_NATIVE_SCRIPT_MISMATCH');assert.equal(data.evidence.storyboard.shots[0].voiceover,'Saved words');assert.ok(!JSON.stringify(data).includes('must-not-leak'));
      await event('awaiting-confirmation','Cannot skip acceptance',true,409);
      await event('processing');assert.equal(appeal.status,'processing');
      await event('refresh-evidence','Collect updated execution evidence');
      assert.equal((await full()).evidenceHistory.length,2);
      assert.equal((await mine()).evidenceHistory,undefined);
    });
    await t.test('internal notes never enter user details or notification events; stale writes conflict',async()=>{
      const before=await mine();await event('internal','Internal diagnosis secret');
      assert.ok(!JSON.stringify(await mine()).includes('Internal diagnosis secret'));
      await event('reply','Stale public reply',true,409,randomUUID(),before.version);
      await event('needs-info');assert.equal(appeal.status,'needs-info');
      const key=randomUUID(),version=appeal.version;
      await event('supplement','More information from owner',false,200,key,version);
      await event('supplement','More information from owner',false,200,key,version);
      assert.equal((await mine()).status,'processing');
    });
    await t.test('private screenshot uploads are idempotent, scoped and absent from generic asset listing',async()=>{
      const bytes=await sharp({create:{width:8,height:8,channels:3,background:'#f00'}}).png().toBuffer();
      const storage=getObjectStorage();t.mock.method(storage,'putObject',async()=>({}));t.mock.method(storage,'openObject',async()=>({body:Readable.from(bytes),contentLength:bytes.length}));
      const key=randomUUID(),url='/api/v1/my/appeals/'+appeal.id+'/attachments';
      const upload=()=>app.inject({method:'POST',url,headers:{authorization:'Bearer '+tokens.owner,'content-type':'image/png','x-upload-attempt-id':key},payload:bytes});
      const response=await upload();assert.equal(response.statusCode,200,response.body);assert.equal((await upload()).statusCode,200);
      const asset=response.json().data.assetId;
      assert.equal((await app.inject({url:'/api/v1/assets/'+asset+'/content',headers:{authorization:'Bearer '+tokens.peer}})).statusCode,404);
      assert.equal((await app.inject({url:'/api/v1/my/appeals/'+appeal.id+'/attachments/'+asset,headers:{authorization:'Bearer '+tokens.owner}})).statusCode,200);
      assert.equal((await app.inject({url:'/api/v1/my/appeals/'+appeal.id+'/attachments/'+asset,headers:{authorization:'Bearer '+tokens.peer}})).statusCode,404);
      assert.equal((await app.inject({url:'/api/v1/platform/generation-appeals/'+appeal.id+'/attachments/'+asset,headers:{authorization:'Bearer '+tokens.admin}})).statusCode,200);
      assert.ok(!JSON.stringify(await call('assets')).includes(asset));
      await assert.rejects(()=>readProductImages(workspace,[asset]));
      await query('UPDATE appeal_events SET public=false WHERE id=(SELECT event_id FROM appeal_attachments WHERE asset_id=$1)',[asset]);
      assert.equal((await app.inject({url:'/api/v1/my/appeals/'+appeal.id+'/attachments/'+asset,headers:{authorization:'Bearer '+tokens.owner}})).statusCode,404);
      assert.equal((await app.inject({url:'/api/v1/platform/generation-appeals/'+appeal.id+'/attachments/'+asset,headers:{authorization:'Bearer '+tokens.admin}})).statusCode,200);
      await query('UPDATE appeal_events SET public=true WHERE id=(SELECT event_id FROM appeal_attachments WHERE asset_id=$1)',[asset]);
    });
    let usage:any;
    await t.test('finance permission is separate; ledger receipt is not a subscription payment',async()=>{
      const body={attemptKey:'attempt-1',computeAccount:'company-account',providerJobId:'job-fixture',ledgerId:'ledger-1',amount:'10.000000',unit:'credits',status:'charged',evidenceReference:'manual-case-1',requestKey:randomUUID(),version:(await full()).version};
      assert.equal((await full()).canManageFinance,false);
      await call('platform/generation-appeals/'+appeal.id+'/usage','POST',body,tokens.admin,403);
      await query('INSERT INTO platform_billing_operators(user_id) VALUES($1)',[admin]);
      assert.equal((await full()).canManageFinance,true);
      await call('platform/generation-appeals/'+appeal.id+'/usage','POST',body,tokens.admin);
      await call('platform/generation-appeals/'+appeal.id+'/usage','POST',body,tokens.admin);
      usage=(await full()).usage[0];assert.equal(usage.amount,'10.000000');
      assert.equal((await query('SELECT count(*)::int n FROM compute_usage_records'))!.rows[0].n,1);
      const pending={...body,ledgerId:'pending-ledger',status:'pending',amount:'0',requestKey:randomUUID(),version:(await full()).version};
      await call('platform/generation-appeals/'+appeal.id+'/usage','POST',pending,tokens.admin);
      const pendingRow=(await full()).usage.find((row:any)=>row.ledger_id==='pending-ledger');
      await call('platform/generation-appeals/'+appeal.id+'/usage','POST',{...pending,usageId:pendingRow.id,status:'not-charged',requestKey:randomUUID(),version:(await full()).version},tokens.admin);
      assert.equal((await full()).usage.find((row:any)=>row.id===pendingRow.id).status,'not-charged');
    });
    let adjustmentKey=randomUUID();
    await t.test('pending refunds reserve headroom; duplicate actions do not refund twice',async()=>{
      const path='platform/generation-appeals/'+appeal.id+'/adjustments';
      const body={usageId:usage.id,requestKey:adjustmentKey,amount:'6',status:'pending',note:'Waiting for manual receipt',version:(await full()).version};
      const a=await call(path,'POST',body,tokens.admin);const b=await call(path,'POST',body,tokens.admin);assert.equal(a.id,b.id);assert.equal(a.executedTransfer,false);
      await call(path,'POST',{...body,requestKey:randomUUID(),amount:'5',version:(await full()).version},tokens.admin,409);
      await event('awaiting-confirmation','Pending refund cannot close',true,409);
      await event('withdraw','Cannot strand a pending refund',false,409);
      await call(path,'POST',{...body,status:'completed',version:(await full()).version},tokens.admin,400);
      await call(path,'POST',{...body,status:'completed',externalReference:'verified-refund-1',version:(await full()).version},tokens.admin);
      await call(path,'POST',{...body,status:'completed',externalReference:'verified-refund-1',version:(await full()).version},tokens.admin);
      assert.equal((await query('SELECT count(*)::int n FROM appeal_adjustments'))!.rows[0].n,1);
      assert.equal((await mine()).adjustments[0].status,'completed');
    });
    await t.test('only explicit public results can be confirmed, and review retains history',async()=>{
      await event('awaiting-confirmation','Refund verified, partial clips remain available');
      await call('platform/generation-appeals/'+appeal.id+'/adjustments','POST',{usageId:usage.id,requestKey:randomUUID(),amount:'1',status:'pending',note:'Must return to processing first',version:(await full()).version},tokens.admin,409);
      await event('confirm','I confirm the issue is resolved',false);assert.equal(appeal.status,'resolved');
      await event('reopen','The remaining question needs another review',false);assert.equal(appeal.status,'processing');
    });
    await t.test('outbox redelivery creates one notification; list opening does not mark read',async()=>{
      const rows=(await query("SELECT id,workspace_id FROM outbox_events WHERE topic='appeal-notifications'"))!.rows;
      for(const row of rows){const job={data:{eventId:row.id,workspaceId:row.workspace_id},log:async()=>{},updateProgress:async()=>{}};await processOutboxDispatchJob(job as any);await processOutboxDispatchJob(job as any);}
      const first=await call('my/notifications');assert.ok(first.unread>0);assert.equal((await call('my/notifications')).unread,first.unread);
      const message=first.items[0];assert.equal((await call('my/notifications','GET',undefined,tokens.peer)).total,0);
      await call('my/notifications/read','POST',{id:message.id},tokens.peer);assert.equal((await call('my/notifications')).unread,first.unread);
      await call('my/notifications/read','POST',{id:message.id});assert.equal((await call('my/notifications')).unread,first.unread-1);
      assert.ok(!JSON.stringify(first).includes('Internal diagnosis secret'));
    });
    await t.test('notification insertion failure is retried durably without duplicate delivery',async()=>{
      await event('reply','Retry delivery fixture');
      const row=(await query("SELECT id,workspace_id FROM outbox_events WHERE topic='appeal-notifications' AND status='pending' ORDER BY created_at DESC LIMIT 1"))!.rows[0];
      await query("CREATE FUNCTION fail_notification_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture delivery failure'; END $$");
      await query('CREATE TRIGGER notification_failure BEFORE INSERT ON user_notifications FOR EACH ROW EXECUTE FUNCTION fail_notification_fixture()');
      const job={data:{eventId:row.id,workspaceId:row.workspace_id},log:async()=>{},updateProgress:async()=>{}};
      await assert.rejects(()=>processOutboxDispatchJob(job as any));
      assert.equal((await query('SELECT status FROM outbox_events WHERE id=$1',[row.id]))!.rows[0].status,'failed');
      await query('DROP TRIGGER notification_failure ON user_notifications');
      await processOutboxDispatchJob(job as any);await processOutboxDispatchJob(job as any);
      assert.equal((await query('SELECT count(*)::int n FROM user_notifications WHERE event_id=(SELECT (payload->>\'eventId\')::uuid FROM outbox_events WHERE id=$1)',[row.id]))!.rows[0].n,1);
    });
    await t.test('anomaly scans are read-only for generation and deduplicate records',async()=>{
      await scanGenerationAnomalies();await scanGenerationAnomalies();
      const queue=await call('platform/generation-anomalies','GET',undefined,tokens.admin);
      assert.equal(queue.items.filter((x:any)=>x.taskId===task&&x.reason==='failed-with-charge').length,1);
      assert.equal(queue.items[0].appealId,appeal.id);
    });
    await t.test('switching enterprise retains own case and messages but hides old media links',async()=>{
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[owner,foreign]);
      const token=(await createSession(owner,foreign)).token;
      const data=await call('my/appeals/'+appeal.id,'GET',undefined,token);assert.equal(data.canAccessTask,false);assert.equal(data.taskLink,null);assert.deepEqual(data.attachments,[]);assert.equal(data.evidence,undefined);
      assert.ok((await call('my/notifications','GET',undefined,token)).total>0);
    });
    await t.test('appeals never enqueue generation work or change the failed business task',async()=>{
      assert.equal((await query('SELECT status FROM generation_tasks WHERE id=$1',[task]))!.rows[0].status,'failed');
      assert.equal((await query("SELECT count(*)::int n FROM outbox_events WHERE topic='generation-tasks'"))!.rows[0].n,0);
    });
  }finally{await app.close();await dispose();}
});

