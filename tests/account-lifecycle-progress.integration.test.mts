import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test, mock } from 'node:test';
import nodemailer from 'nodemailer';
import { buildApp } from '../apps/server/src/app.ts';
import { getPool, query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { encryptSecret } from '../apps/server/src/modules/settings/secrets.ts';
import { sweepAccountLifecycle } from '../apps/server/src/workers/account-lifecycle.ts';
import { billingTestDatabase } from './billing-test-database.mts';

test('independent lifecycle progress, checkpoints and safe notification reconciliation',{skip:!process.env.DATABASE_URL,timeout:120000},async t=>{
  const dispose=await billingTestDatabase();
  const names=['SMTP_HOST','SMTP_FROM','SMTP_USER','SMTP_PASS'];
  const previous=Object.fromEntries(names.map(name=>[name,process.env[name]]));
  process.env.SMTP_HOST='127.0.0.1';process.env.SMTP_FROM='fixture@phase3.test';delete process.env.SMTP_USER;delete process.env.SMTP_PASS;
  let sent=0;
  const transport=mock.method(nodemailer,'createTransport',()=>({sendMail:async()=>{sent++;return{};}}) as any);
  const app=buildApp();app.log.level='silent';let ip=1;
  async function user(platform=false){
    const id=randomUUID();await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[id,id+'@phase3.test','隔离测试']);
    if(platform)await query('INSERT INTO platform_administrators(user_id) VALUES($1)',[id]);
    return{id,token:(await createSession(id,null)).token};
  }
  async function call(path:string,payload?:unknown,token='',expected=200){
    const response=await app.inject({method:payload===undefined?'GET':'POST',url:path,...(payload===undefined?{}:{payload}),headers:token?{authorization:'Bearer '+token}:{},remoteAddress:'192.0.2.'+ip++});
    assert.equal(response.statusCode,expected,response.body);return response.json().data;
  }
  async function notice(userId:string){
    return (await query("INSERT INTO account_lifecycle_jobs(user_id,kind,payload) VALUES($1,'notification',$2) RETURNING id",[userId,JSON.stringify({recipient:encryptSecret(userId+'@phase3.test'),subject:'测试通知',text:'隔离测试'})]))!.rows[0].id as string;
  }
  try{
    const admin=await user(true),ordinary=await user();
    let closureId='',closedUser='',receipt:any;
    await t.test('atomic cleanup checkpoint is repeatable, manual review and failed mail do not roll back closure',async()=>{
      const target=await user();closedUser=target.id;const resultToken=randomUUID().replaceAll('-',''),commandKey=randomUUID();
      await query("UPDATE users SET lifecycle_status='closure_pending' WHERE id=$1",[target.id]);
      closureId=(await query("INSERT INTO account_lifecycle_jobs(user_id,kind,payload) VALUES($1,'closure',$2) RETURNING id",[target.id,JSON.stringify({resultHash:createHash('sha256').update(resultToken).digest('hex'),commandKey,recipient:encryptSecret(target.id+'@phase3.test')})]))!.rows[0].id;
      receipt={id:closureId,resultToken};
      transport.mock.mockImplementation(()=>({sendMail:async()=>{sent++;throw Object.assign(Error('private SMTP message'),{responseCode:550});}}) as any);
      await sweepAccountLifecycle(10);
      const result=await call('/api/auth/account/closure-result',receipt);
      assert.equal(result.status,'closed');assert.equal(result.cleanup,'complete');assert.equal(result.manual.pending,3);
      assert.deepEqual(result.notifications,[{state:'failed',count:1}]);assert.equal(JSON.stringify(result).includes('@phase3.test'),false);
      assert.equal((await query('SELECT count(*)::int n FROM account_lifecycle_checkpoints WHERE job_id=$1',[closureId]))!.rows[0].n,2);
      await query("UPDATE account_lifecycle_jobs SET status='pending',available_at=now() WHERE id=$1",[closureId]);
      await Promise.all([sweepAccountLifecycle(10),sweepAccountLifecycle(10)]);
      assert.equal((await query("SELECT count(*)::int n FROM account_lifecycle_jobs WHERE user_id=$1 AND kind='notification'",[target.id]))!.rows[0].n,1);
      assert.equal((await query("SELECT count(*)::int n FROM audit_logs WHERE resource_id=$1 AND action='account.identity.cleaned'",[target.id]))!.rows[0].n,1);
      await call('/api/auth/account/closure-result',{...receipt,resultToken:'x'.repeat(32)},'',404);
      const response=await app.inject({method:'POST',url:'/api/auth/account/closure-result',payload:receipt});assert.equal(response.headers['cache-control'],'no-store');
    });
    await t.test('manual evidence uses controlled ticket references, permissions and optimistic revision',async()=>{
      const data=await call('/api/v1/platform/account-governance',undefined,admin.token);
      const review=data.reviews.find((item:any)=>item.userId===closedUser);
      const path='/api/v1/platform/account-cleanup-reviews/'+review.id+'/resolve';
      await call(path,{revision:review.revision,outcome:'retained',evidenceRef:'OPS-123'},ordinary.token,403);
      await call(path,{revision:review.revision,outcome:'retained',evidenceRef:'email@example.test'},admin.token,400);
      const body={revision:review.revision,outcome:'retained',evidenceRef:'OPS/123'};
      await call(path,body,admin.token);await call(path,body,admin.token,409);
      const history=(await call('/api/v1/platform/account-governance',undefined,admin.token)).reviews.find((item:any)=>item.id===review.id);
      assert.equal(history.status,'resolved');assert.equal(history.outcome,'retained');assert.equal(history.evidenceRef,'OPS/123');
      const result=await call('/api/auth/account/closure-result',receipt);assert.equal(result.manual.pending,2);assert.equal(result.status,'closed');
    });
    await t.test('unknown SMTP outcome is not automatically retried or blindly resent',async()=>{
      const id=await notice(ordinary.id);let attempts=0;
      transport.mock.mockImplementation(()=>({sendMail:async()=>{attempts++;throw Error('timeout with secret recipient');}}) as any);
      await sweepAccountLifecycle(10);await sweepAccountLifecycle(10);assert.equal(attempts,1);
      const row=(await query('SELECT * FROM account_lifecycle_jobs WHERE id=$1',[id]))!.rows[0];
      assert.equal(row.notification_state,'unknown');assert.equal(row.last_error,'ACCOUNT_NOTIFICATION_UNKNOWN');
      await call('/api/v1/platform/account-lifecycle-jobs/'+id+'/retry',{revision:row.revision},admin.token,409);
      const path='/api/v1/platform/account-lifecycle-jobs/'+id+'/reconcile';
      await call(path,{revision:row.revision,decision:'not_submitted',evidenceRef:'SMTP/123'},ordinary.token,403);
      await call(path,{revision:row.revision,decision:'not_submitted',evidenceRef:'SMTP/123'},admin.token);
      await sweepAccountLifecycle(10);assert.equal(attempts,1,'manual reconciliation alone must not send');
      await call('/api/v1/platform/account-lifecycle-jobs/'+id+'/retry',{revision:row.revision},admin.token,409);
      const current=(await query('SELECT revision FROM account_lifecycle_jobs WHERE id=$1',[id]))!.rows[0];
      await call('/api/v1/platform/account-lifecycle-jobs/'+id+'/retry',{revision:current.revision},admin.token);
      transport.mock.mockImplementation(()=>({sendMail:async(message:any)=>{attempts++;assert.equal(message.messageId,'<account-'+id+'@notifications.longdao.invalid>');return{};}}) as any);
      await Promise.all([sweepAccountLifecycle(10),sweepAccountLifecycle(10)]);assert.equal(attempts,2);
      assert.equal((await query('SELECT notification_state,payload FROM account_lifecycle_jobs WHERE id=$1',[id]))!.rows[0].notification_state,'submitted');
    });
    await t.test('SMTP accepted but DB receipt commit failed becomes unknown without duplicate mail',async()=>{
      const id=await notice(ordinary.id);let attempts=0;
      await query(`CREATE FUNCTION phase3_receipt_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.id='${id}'::uuid AND NEW.notification_state='submitted' THEN RAISE EXCEPTION 'fixture'; END IF; RETURN NEW; END $$`);
      await query('CREATE TRIGGER phase3_receipt_failure BEFORE UPDATE ON account_lifecycle_jobs FOR EACH ROW EXECUTE FUNCTION phase3_receipt_failure()');
      transport.mock.mockImplementation(()=>({sendMail:async()=>{attempts++;return{};}}) as any);
      try{await sweepAccountLifecycle(10);}finally{await query('DROP TRIGGER phase3_receipt_failure ON account_lifecycle_jobs');await query('DROP FUNCTION phase3_receipt_failure()');}
      assert.equal(attempts,1);assert.equal((await query('SELECT notification_state FROM account_lifecycle_jobs WHERE id=$1',[id]))!.rows[0].notification_state,'submitting');
      await query("UPDATE account_lifecycle_jobs SET submission_started_at=now()-interval '3 minutes' WHERE id=$1",[id]);
      await sweepAccountLifecycle(10);assert.equal(attempts,1);
      const current=(await query('SELECT revision,notification_state FROM account_lifecycle_jobs WHERE id=$1',[id]))!.rows[0];assert.equal(current.notification_state,'unknown');
      await call('/api/v1/platform/account-lifecycle-jobs/'+id+'/reconcile',{revision:current.revision,decision:'submitted',evidenceRef:'SMTP/456'},admin.token);
      await sweepAccountLifecycle(10);assert.equal(attempts,1);
    });
    await t.test('process interruption and expired unknown notices remain queryable but not resendable',async()=>{
      const id=await notice(ordinary.id);
      await query("UPDATE account_lifecycle_jobs SET notification_state='submitting',submission_token=$2,submission_started_at=now()-interval '3 minutes',created_at=now()-interval '8 days' WHERE id=$1",[id,randomUUID()]);
      await sweepAccountLifecycle(10);
      const row=(await query("SELECT revision,notification_state,payload ? 'recipient' AS retained FROM account_lifecycle_jobs WHERE id=$1",[id]))!.rows[0];assert.equal(row.notification_state,'unknown');assert.equal(row.retained,false);
      await call('/api/v1/platform/account-lifecycle-jobs/'+id+'/retry',{revision:row.revision},admin.token,409);
      await call('/api/v1/platform/account-lifecycle-jobs/'+id+'/reconcile',{revision:row.revision,decision:'not_submitted',evidenceRef:'SMTP/789'},admin.token);
      const current=(await query('SELECT revision FROM account_lifecycle_jobs WHERE id=$1',[id]))!.rows[0];
      await call('/api/v1/platform/account-lifecycle-jobs/'+id+'/retry',{revision:current.revision},admin.token,410);
    });
    await t.test('migration treats old closed identities and failed mail as unverified instead of cleaned or retryable',async()=>{
      const client=await getPool()!.connect();
      try{
        await client.query('BEGIN');
        await client.query('DROP TABLE account_cleanup_reviews,account_lifecycle_checkpoints');
        await client.query('DROP INDEX account_lifecycle_jobs_user_kind');
        await client.query('ALTER TABLE account_lifecycle_jobs DROP COLUMN revision,DROP COLUMN notification_state,DROP COLUMN submission_token,DROP COLUMN submission_started_at');
        const id=randomUUID();await client.query("INSERT INTO users(id,email,display_name,lifecycle_status) VALUES($1,$2,'已注销用户','closed')",[id,'closed-'+id+'@account.invalid']);
        await client.query("INSERT INTO account_lifecycle_jobs(user_id,kind,status) VALUES($1,'notification','failed'),($1,'notification','pending')",[id]);
        await client.query(await readFile(new URL('../apps/server/migrations/postgres/0101_account_lifecycle_progress.sql',import.meta.url),'utf8'));
        const reviews=(await client.query('SELECT scope,status FROM account_cleanup_reviews WHERE user_id=$1',[id])).rows;
        assert.equal(reviews.length,4);assert.ok(reviews.every(row=>row.status==='pending'));
        assert.ok((await client.query('SELECT notification_state,status FROM account_lifecycle_jobs WHERE user_id=$1',[id])).rows.every(row=>row.notification_state==='unknown'&&row.status==='failed'));
      }finally{await client.query('ROLLBACK');client.release();}
    });
  }finally{
    transport.mock.restore();for(const name of names){if(previous[name]===undefined)delete process.env[name];else process.env[name]=previous[name];}
    await app.close();await dispose();
  }
});
