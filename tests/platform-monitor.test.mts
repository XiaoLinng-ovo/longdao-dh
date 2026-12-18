import test from 'node:test';
import assert from 'node:assert/strict';
import { monitorDetails, monitorSuggestion, normalizeMonitorEvent } from '../apps/server/src/infrastructure/platform-monitor.ts';
import { parseBuyinMonitorLine } from '../apps/server/src/modules/buyin-monitor.ts';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { registerPlatformMonitorRoutes } from '../apps/server/src/modules/platform-monitor.ts';
import { flushMonitor, registerPlatformMonitorHttp } from '../apps/server/src/infrastructure/platform-monitor.ts';
import { getPool, closeDatabase } from '../apps/server/src/infrastructure/postgres.ts';
import { fail } from '../apps/server/src/types.ts';

test('platform monitor keeps bounded diagnostic fields and discards sensitive values', () => {
  const details = monitorDetails({ screenWidth: 1440, outerWidth: 1050, browserVersion: 'Chrome/1.2', cookie: 'private', sourceUrl: 'https://private.invalid' });
  assert.deepEqual(details, { screenWidth: 1440, outerWidth: 1050, browserVersion: 'Chrome/1.2' });
});

test('monitor events get stable conclusions and reject invalid identifiers', () => {
  const event = normalizeMonitorEvent({ category: 'file', module: 'buyin-collector', severity: 'error', code: 'VERIFY_TIMEOUT', stage: 'verify', taskId: 'not-a-task', details: { bytes: 42 } });
  assert.equal(event.taskId, undefined);
  assert.equal(event.details.bytes, 42);
  assert.match(event.suggestion, /超时/);
  assert.match(monitorSuggestion('buyin-collector', 'VIDEO_BIND_FAILED', 'file'), /任务和视频编号/);
});

test('collector lines preserve video stage evidence without storing arbitrary stderr', () => {
  const event = parseBuyinMonitorLine('      [插件核对] video=123456789012 stage=cdp-progress state=completed receivedBytes=4096 url=https://secret.invalid');
  assert.deepEqual(event, { category: 'file', module: 'buyin-collector', videoId: '123456789012', stage: 'cdp-progress', code: 'cdp-progress', severity: 'info', details: { state: 'completed', receivedBytes: 4096 } });
});

test('monitor API uses platform authority, not the workspace membership role', async t => {
  const previous=process.env.DATABASE_URL;
  process.env.DATABASE_URL='postgres://test:test@127.0.0.1:1/test';
  const app=Fastify();
  const id=randomUUID(),taskId=randomUUID(),requestId=randomUUID();
  let isPlatformAdmin=false, membershipRole='tenant_admin', logQueries=0;
  const pool=getPool()!;
  t.mock.method(pool,'query',async(sql:string,values:unknown[])=>{
    if(sql.includes('FROM sessions s JOIN users'))return {rows:[{id,status:'active',canUsePlatform:true,isPlatformAdmin,
      membershipRole,workspaceId:isPlatformAdmin?null:id,membershipStatus:'active',organizationStatus:'active'}]};
    if(sql.includes('FROM (SELECT id,occurred_at')) {
      logQueries++;
      assert.ok(values.includes(taskId));
      return sql.includes('count(*)')?{rows:[{count:'1'}]}:{rows:[{id,category:'file',module:'buyin-collector',severity:'error',code:'VERIFY_TIMEOUT',stage:'verify',taskId,details:{bytes:42,cookie:'secret'}}]};
    }
    if(sql.includes('INSERT INTO platform_monitor_events'))return {rows:[]};
    throw new Error('Unexpected fixture query');
  });
  app.addHook('onRequest',async request=>{request.requestId=requestId;});
  app.setErrorHandler((error,request,reply)=>fail(request,reply,error.statusCode??500,error.code??'INTERNAL_ERROR'));
  registerPlatformMonitorHttp(app);
  await registerPlatformMonitorRoutes(app);
  const url=`/api/v1/platform/error-monitor?taskId=${taskId}`;
  try {
    assert.equal((await app.inject({url})).statusCode,401);
    for(const role of ['tenant_admin','brand_operator']){
      membershipRole=role;
      assert.equal((await app.inject({url,headers:{authorization:'Bearer fixture'}})).statusCode,403);
    }
    assert.equal(logQueries,0);
    isPlatformAdmin=true;
    const response=await app.inject({url,headers:{authorization:'Bearer fixture'}});
    assert.equal(response.statusCode,200,response.body);
    assert.equal(response.headers['cache-control'],'private, no-store');
    assert.equal(response.json().data.items[0].details.bytes,42);
    assert.ok(!response.body.includes('secret'));
    assert.match(response.json().data.items[0].suggestion,/超时/);
    assert.equal(logQueries,2);
  } finally {
    await app.close();await flushMonitor();t.mock.restoreAll();await closeDatabase();
    if(previous===undefined)delete process.env.DATABASE_URL;else process.env.DATABASE_URL=previous;
  }
});
