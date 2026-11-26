import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdir, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { test, mock } from 'node:test';
import pg from 'pg';
import nodemailer from 'nodemailer';
import { initializeClosureLedger, appendClosureEvent, readClosureLedger } from '../apps/server/src/infrastructure/account-closure-ledger.ts';
import { assertClosureLedgerAccess, assertClosureRecoveryReady, assertRestoreTaskAccess, recordClosureEvent, inspectClosureRecovery } from '../apps/server/src/infrastructure/account-closure-access.ts';
import { replayAccountClosures } from '../apps/server/src/modules/account-closure-recovery.ts';
import { canResumeAccountTask } from '../apps/server/src/modules/account-lifecycle.ts';
import { sweepAccountLifecycle } from '../apps/server/src/workers/account-lifecycle.ts';
import { processGenerationJob } from '../apps/server/src/workers/generation.ts';
import { query, withTransaction, closeDatabase } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { hashPassword } from '../apps/server/src/infrastructure/password.ts';
import { hashAccountVerificationCode } from '../apps/server/src/modules/auth/email-verification.ts';
import { encryptSecret } from '../apps/server/src/modules/settings/secrets.ts';
import { buildApp } from '../apps/server/src/app.ts';
import { billingTestDatabase } from './billing-test-database.mts';
import { closureLedgerFixture } from './account-closure-test-fixture.mts';
import { useTestEmailVerificationSecret } from './registration-email-verification-test-helper.mts';

test('closure intent, rollback denial and actual old-backup restore replay', { skip:!process.env.DATABASE_URL,timeout:180000 },async t=>{
  const dispose=await billingTestDatabase(),fixture=await closureLedgerFixture(),restoreSecret=useTestEmailVerificationSecret();
  let sends=0;const transport=mock.method(nodemailer,'createTransport',()=>({sendMail:async()=>{sends++;return{};}}) as any);
  const app=buildApp();app.log.level='silent';
  const row=async(sql:string,values:unknown[]=[]) => (await query(sql,values))!.rows[0];
  const user=async()=>{const id=randomUUID();await query('INSERT INTO users(id,email,display_name,password_hash) VALUES($1,$2,$3,$4)',[id,id+'@restore.fixture.test','Restore fixture',await hashPassword('Restore-Fixture-123')]);return id;};
  try {
    await initializeClosureLedger();
    await t.test('unbound ledger blocks startup until explicit maintenance replay',async()=>{
      await assert.rejects(assertClosureRecoveryReady(),{code:'ACCOUNT_CLOSURE_LEDGER_UNAVAILABLE'});
      await replayAccountClosures(fixture.id);await assertClosureRecoveryReady();
      process.env.ENABLE_WORKERS='true';await assert.rejects(replayAccountClosures(fixture.id),/MAINTENANCE_MODE_REQUIRED/);fixture.maintenance();
    });
    await t.test('external intent survives DB rollback and blocks old sessions and credentials immediately',async()=>{
      const id=await user(),token=(await createSession(id,null)).token,job=randomUUID();
      await assert.rejects(withTransaction(async client=>{
        await client.query('SELECT pg_advisory_xact_lock(86718672)');
        await recordClosureEvent(client,id,job,'requested');throw Error('fixture rollback');
      }),/fixture rollback/);
      assert.equal((await row('SELECT lifecycle_status FROM users WHERE id=$1',[id])).lifecycle_status,'active');
      await assert.rejects(createSession(id,null),{code:'ACCOUNT_CLOSED'});
      assert.equal((await app.inject({method:'GET',url:'/api/auth/me',headers:{authorization:'Bearer '+token}})).statusCode,403);
      assert.equal((await app.inject({method:'POST',url:'/api/auth/login',payload:{email:id+'@restore.fixture.test',password:'Restore-Fixture-123'}})).statusCode,403);
      await assert.rejects(assertClosureRecoveryReady(),{code:'ACCOUNT_CLOSURE_LEDGER_UNAVAILABLE'});
      assert.equal((await replayAccountClosures(fixture.id)).replayed,1);await assertClosureRecoveryReady();
      const receipt=await app.inject({method:'POST',url:'/api/auth/account/closure-result',payload:{id:job,resultToken:'x'.repeat(32)}});assert.equal(receipt.statusCode,404);
      assert.equal(sends,0);
    });
    await t.test('authenticated closure writes requested/closed records, unavailable ledger rolls back acceptance',async()=>{
      const id=await user(),email=id+'@restore.fixture.test',code='125678';
      process.env.ACCOUNT_CLOSURE_ENABLED='true';
      await query("INSERT INTO registration_email_verification_codes(email,source_email,purpose,subject_user_id,code_hash,expires_at) VALUES($1,$1,'account_closure',$2,$3,now()+interval '10 minutes')",[email,id,hashAccountVerificationCode(email,code,{purpose:'account_closure',userId:id,currentEmail:email})]);
      const payload={email,currentPassword:'Restore-Fixture-123',verificationCode:code,confirmation:'注销账号',commandKey:randomUUID(),resultToken:randomUUID().replaceAll('-','')};
      const key=process.env.SETTINGS_ENCRYPTION_KEY!;process.env.SETTINGS_ENCRYPTION_KEY='invalid';
      assert.equal((await app.inject({method:'POST',url:'/api/auth/account/closure',payload})).statusCode,503);
      process.env.SETTINGS_ENCRYPTION_KEY=key;
      assert.equal((await row('SELECT lifecycle_status FROM users WHERE id=$1',[id])).lifecycle_status,'active');
      const lock=join(process.env.ACCOUNT_CLOSURE_LEDGER_DIR!,'.writer.lock');await writeFile(lock,'late write failure');
      try { assert.equal((await app.inject({method:'POST',url:'/api/auth/account/closure',payload})).statusCode,503); }
      finally { await unlink(lock); }
      assert.equal((await row('SELECT lifecycle_status FROM users WHERE id=$1',[id])).lifecycle_status,'active');
      assert.equal((await row('SELECT consumed_at FROM registration_email_verification_codes WHERE subject_user_id=$1',[id])).consumed_at,null);
      const response=await app.inject({method:'POST',url:'/api/auth/account/closure',payload});assert.equal(response.statusCode,200,response.body);
      await query("UPDATE account_lifecycle_jobs SET available_at=now()+interval '1 day' WHERE kind='notification'");
      await sweepAccountLifecycle(1);
      if((await row('SELECT lifecycle_status FROM users WHERE id=$1',[id])).lifecycle_status!=='closed')await sweepAccountLifecycle(1);
      assert.deepEqual((await readClosureLedger())!.events.filter(event=>event.userId===id).map(event=>event.kind),['requested','closed']);
      assert.equal((await row('SELECT lifecycle_status FROM users WHERE id=$1',[id])).lifecycle_status,'closed');
      fixture.maintenance();assert.equal(sends,0);
    });
    await t.test('valid older ledger cannot replace a newer DB watermark',async()=>{
      const file=join(process.env.ACCOUNT_CLOSURE_LEDGER_DIR!,'closures.json'),old=await readFile(file,'utf8');
      const id=await user();await withTransaction(async client=>{await client.query('SELECT pg_advisory_xact_lock(86718672)');await recordClosureEvent(client,id,randomUUID(),'requested');});
      const current=await readFile(file,'utf8');await writeFile(file,old);
      await assert.rejects(assertClosureLedgerAccess(id),{code:'ACCOUNT_CLOSURE_LEDGER_UNAVAILABLE'});
      await assert.rejects(replayAccountClosures(fixture.id),{code:'ACCOUNT_CLOSURE_LEDGER_UNAVAILABLE'});
      await writeFile(file,current);await replayAccountClosures(fixture.id);
    });
    await t.test('real pg_dump/pg_restore restores an active account but cannot restore access or replay mail/tasks',async()=>{
      const bin=process.env.ACCOUNT_RESTORE_PG_BIN;if(!bin)throw Error('ACCOUNT_RESTORE_PG_BIN_REQUIRED_FOR_DRILL');
      const originalUrl=process.env.DATABASE_URL!;assert.match(new URL(originalUrl).pathname,/^\/billing_test_[a-f0-9]+$/);
      const owner=await user(),other=await user(),workspace=randomUUID(),org=randomUUID(),asset=randomUUID(),task=randomUUID(),otherTask=randomUUID();
      await query('INSERT INTO organizations(id,name) VALUES($1,$2)',[org,'Restore-only organization']);
      await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)',[workspace,org,'Restore fixture']);
      for(const id of [owner,other]) await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)",[id,workspace,id===owner?'tenant_admin':'brand_operator']);
      await query('INSERT INTO platform_administrators(user_id) VALUES($1)',[owner]);
      await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'team',now()+interval '1 month')",[org,other]);
      await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture','preserved/image.png','image','image/png',12,'ready')",[asset,workspace]);
      for(const [id,creator] of [[task,owner],[otherTask,other]])await query("INSERT INTO generation_tasks(id,workspace_id,created_by,task_type,idempotency_key) VALUES($1,$2,$3,'storyboard',$4)",[id,workspace,creator,randomUUID()]);
      const token=(await createSession(owner,workspace)).token,job=randomUUID();
      const notice=(await row("INSERT INTO account_lifecycle_jobs(user_id,kind,payload) VALUES($1,'notification',$2) RETURNING id",[other,JSON.stringify({recipient:encryptSecret(other+'@restore.fixture.test'),subject:'never send on restore',text:'fixture'})])).id;
      const filename=join(fixture.directory,'before-closure.dump'),url=new URL(originalUrl),name='account_restore_'+randomUUID().replaceAll('-','');
      const adminUrl=new URL(url);adminUrl.pathname='/postgres';const admin=new pg.Client({connectionString:adminUrl.toString()});
      const env={...process.env,PGHOST:url.hostname,PGPORT:url.port||'5432',PGUSER:decodeURIComponent(url.username),PGPASSWORD:decodeURIComponent(url.password)};
      const tool=async(command:string,args:string[])=>{try{await promisify(execFile)(join(bin,command+(process.platform==='win32'?'.exe':'')),args,{env,windowsHide:true,timeout:120000});}catch{throw Error('ISOLATED_RESTORE_TOOL_FAILED');}};
      let created=false;await admin.connect();
      try {
        await tool('pg_dump',['--format=custom','--schema=commerce','--no-owner','--no-acl','--dbname='+decodeURIComponent(url.pathname.slice(1)),'--file='+filename]);
        await withTransaction(async client=>{await client.query('SELECT pg_advisory_xact_lock(86718672)');await recordClosureEvent(client,owner,job,'requested');});
        await replayAccountClosures(fixture.id);
        await admin.query('CREATE DATABASE "'+name+'"');created=true;
        const prerequisites=new pg.Client({connectionString:new URL('/'+name,url).toString()});
        await prerequisites.connect();try{await prerequisites.query('CREATE EXTENSION IF NOT EXISTS pgcrypto');}finally{await prerequisites.end();}
        await tool('pg_restore',['--exit-on-error','--no-owner','--no-acl','--dbname='+name,filename]);
        await closeDatabase();url.pathname='/'+name;process.env.DATABASE_URL=url.toString();
        assert.equal((await row('SELECT lifecycle_status FROM users WHERE id=$1',[owner])).lifecycle_status,'active');
        assert.equal((await app.inject({method:'GET',url:'/api/auth/me',headers:{authorization:'Bearer '+token}})).statusCode,403);
        await assert.rejects(createSession(owner,workspace),{code:'ACCOUNT_CLOSED'});
        assert.equal(await withTransaction(client=>canResumeAccountTask(client,task)),false);
        await assert.rejects(assertClosureRecoveryReady(),{code:'ACCOUNT_CLOSURE_LEDGER_UNAVAILABLE'});
        const before=await inspectClosureRecovery();assert.equal(before.status,'blocked');
        const replay=await replayAccountClosures(fixture.id);assert.equal(replay.replayed,1);assert.equal(replay.tasksQuarantined,2);assert.equal(replay.notificationsHeld,1);
        assert.equal((await row('SELECT lifecycle_status,password_hash FROM users WHERE id=$1',[owner])).lifecycle_status,'closed');
        assert.equal((await row('SELECT count(*)::int n FROM platform_administrators WHERE user_id=$1',[owner])).n,0);
        assert.equal((await row('SELECT status FROM memberships WHERE user_id=$1 AND workspace_id=$2',[owner,workspace])).status,'removed');
        assert.equal((await row('SELECT count(*)::int n FROM assets WHERE id=$1',[asset])).n,1);
        assert.equal((await row('SELECT owner_user_id FROM billing_accounts WHERE organization_id=$1',[org])).owner_user_id,other);
        assert.equal((await row('SELECT status FROM generation_tasks WHERE id=$1',[otherTask])).status,'queued');
        assert.equal((await row('SELECT notification_state,attempts FROM account_lifecycle_jobs WHERE id=$1',[notice])).notification_state,'unknown');
        await assert.rejects(assertRestoreTaskAccess(otherTask),{code:'ACCOUNT_RESTORE_TASK_QUARANTINED'});
        const skipped=await processGenerationJob({data:{taskId:otherTask,workspaceId:workspace,jobType:'storyboard'},log:async()=>{},updateProgress:async()=>{}} as never);
        assert.equal(skipped.action,'skipped');assert.equal((skipped as any).errorCode,'ACCOUNT_RESTORE_TASK_QUARANTINED');
        const newOwner=randomUUID();
        await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'New account same email')",[newOwner,owner+'@restore.fixture.test']);
        await query("INSERT INTO registration_email_verification_codes(email,subject_user_id,purpose,code_hash,expires_at) VALUES($1,$2,'password_reset','fixture',now()+interval '10 minutes')",[owner+'@restore.fixture.test',newOwner]);
        await query("INSERT INTO registration_email_verification_codes(email,subject_user_id,purpose,code_hash,expires_at) VALUES($1,$2,'password_reset','fixture',now()+interval '10 minutes')",['closed-'+owner+'@account.invalid',owner]);
        assert.equal((await replayAccountClosures(fixture.id)).replayed,0);
        assert.equal((await row('SELECT count(*)::int n FROM registration_email_verification_codes WHERE subject_user_id=$1',[newOwner])).n,1);
        assert.equal((await row('SELECT count(*)::int n FROM registration_email_verification_codes WHERE subject_user_id=$1',[owner])).n,0);
        await assertClosureRecoveryReady();assert.equal((await inspectClosureRecovery()).status,'recovery-check-passed');assert.equal(sends,0);
        const output=resolve('artifacts/account-lifecycle/account-restore-report.json');await mkdir(resolve('artifacts/account-lifecycle'),{recursive:true});
        await writeFile(output,JSON.stringify({checkedAt:new Date().toISOString(),status:'passed',scope:'synthetic-disposable-pg-dump-restore',oldSessionDenied:true,oldLoginDenied:true,repeatableReplay:true,sharedAssetAndBillingPreserved:true,allRestoredTasksQuarantined:true,mailSent:0,paidGenerationSubmitted:0,productionBackupVerified:false},null,2)+'\n');
      } finally {
        await closeDatabase();process.env.DATABASE_URL=originalUrl;
        if(created)await admin.query('DROP DATABASE "'+name+'"');await admin.end();
      }
    });
  } finally { transport.mock.restore();await app.close();restoreSecret();await fixture.restore();await dispose(); }
});
