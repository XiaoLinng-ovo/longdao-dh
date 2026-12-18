import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { getPool, query } from '../apps/server/src/infrastructure/postgres.ts';
import { flushMonitor, recordMonitor, replayMonitorSpool } from '../apps/server/src/infrastructure/platform-monitor.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { billingTestDatabase } from './billing-test-database.mts';

test('error monitor migration, access and journal replay against PostgreSQL', {skip:!process.env.DATABASE_URL,timeout:90000}, async t=>{
  assert.equal(new URL(process.env.DATABASE_URL!).hostname,'127.0.0.1','Run against a local disposable test database server');
  const dispose=await billingTestDatabase();
  const spool=await mkdtemp(join(tmpdir(),'longdao-monitor-test-'));
  const previousSpool=process.env.PLATFORM_MONITOR_SPOOL_DIR;
  process.env.PLATFORM_MONITOR_SPOOL_DIR=spool;
  const app=buildApp();app.log.level='silent';
  const endpoint='/api/v1/platform/error-monitor';
  try{
    const admin=randomUUID(),member=randomUUID(),org=randomUUID(),workspace=randomUUID(),taskId=randomUUID();
    await query('INSERT INTO users(id,email,display_name) VALUES($1,$3,\'Admin\'),($2,$4,\'Tenant admin\')',[admin,member,`${admin}@test.invalid`,`${member}@test.invalid`]);
    await query('INSERT INTO platform_administrators(user_id) VALUES($1)',[admin]);
    await query("INSERT INTO organizations(id,name) VALUES($1,'Monitor fixture')",[org]);
    await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Monitor fixture')",[workspace,org]);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')",[member,workspace]);
    const platformToken=(await createSession(admin,null)).token;
    const memberToken=(await createSession(member,workspace)).token;
    assert.equal((await app.inject({url:endpoint})).statusCode,401);
    const denied=await app.inject({url:endpoint,headers:{authorization:`Bearer ${memberToken}`}});
    assert.equal(denied.statusCode,403);assert.equal(denied.json().error.code,'PLATFORM_ADMIN_REQUIRED');

    recordMonitor({category:'file',module:'buyin-collector',severity:'error',code:'verify-duration-mismatch',stage:'video-failure',taskId,videoId:'7600000000000000001',
      details:{previewSeconds:12,fileSeconds:15,cookie:'never-store-this'},suggestion:'检查预览和归档文件的时长。'});
    await query("INSERT INTO task_failure_logs(source,task_id,error_code,error_message) VALUES('db:workflows',$1,'LEGACY_FIXTURE','private raw text')",[taskId]);
    await flushMonitor();
    const auth={authorization:`Bearer ${platformToken}`};
    const all=await app.inject({url:`${endpoint}?taskId=${taskId}`,headers:auth});
    assert.equal(all.statusCode,200,all.body);
    assert.equal(all.json().data.total,2);
    assert.ok(!all.body.includes('private raw text'));
    const result=await app.inject({url:`${endpoint}?taskId=${taskId}&category=file&module=buyin-collector&code=verify-duration-mismatch&severity=error&pageSize=1`,headers:auth});
    assert.equal(result.statusCode,200,result.body);
    assert.equal(result.json().data.total,1);
    assert.equal(result.json().data.items[0].details.fileSeconds,15);
    assert.match(result.json().data.items[0].suggestion,/时长/);
    assert.ok(!result.body.includes('never-store-this'));
    const past=await app.inject({url:`${endpoint}?taskId=${taskId}&to=2020-01-01T00:00:00.000Z`,headers:auth});
    assert.equal(past.json().data.total,0);
    const reversed=await app.inject({url:`${endpoint}?from=2020-01-02T00:00:00.000Z&to=2020-01-01T00:00:00.000Z`,headers:auth});
    assert.equal(reversed.statusCode,400);

    const pool=getPool()!, original=pool.query.bind(pool);
    const stub=t.mock.method(pool,'query',async (sql:string,values:unknown[])=>{
      if(sql.startsWith('INSERT INTO platform_monitor_events'))throw new Error('fixture outage');
      return original(sql,values);
    });
    recordMonitor({category:'alert',module:'api',severity:'error',code:'TEST_OUTAGE',stage:'postgres',taskId});
    await flushMonitor();assert.equal((await readdir(spool)).length,1);
    stub.mock.restore();
    await replayMonitorSpool();await replayMonitorSpool();
    assert.equal((await readdir(spool)).length,0);
    assert.equal((await query("SELECT 1 FROM platform_monitor_events WHERE code='TEST_OUTAGE' AND task_id=$1",[taskId]))?.rowCount,1);
  }finally{
    t.mock.restoreAll();await app.close();await dispose();
    if(previousSpool===undefined)delete process.env.PLATFORM_MONITOR_SPOOL_DIR;else process.env.PLATFORM_MONITOR_SPOOL_DIR=previousSpool;
    const relativeSpool=spool.slice(join(tmpdir(),'longdao-monitor-test-').length);
    if(!/^[a-zA-Z0-9]+$/.test(relativeSpool))throw new Error('Unexpected test spool directory');
    for(const name of await readdir(spool))await rm(join(spool,name),{force:true});
    await rm(spool,{recursive:false}).catch(async()=>{const {rmdir}=await import('node:fs/promises');await rmdir(spool);});
  }
});
