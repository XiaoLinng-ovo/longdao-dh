import assert from 'node:assert/strict';
import { test } from 'node:test';
import type pg from 'pg';
import { auditResourceObjects } from '../scripts/resource-object-audit.mts';

test('full audit keyset-pages a read-only snapshot and never exposes object coordinates',async()=>{
  const calls:{sql:string;params?:unknown[]}[]=[];
  const rows=Array.from({length:7},(_,i)=>({id:String(i+1),workspaceId:'ws',bucket:'private-bucket',objectKey:'private-key',byteSize:'10'}));
  let released=false;
  const client={query:async(sql:string,params?:unknown[])=>{calls.push({sql,params});if(sql.includes('count(*)'))return {rows:[{count:7}]};if(sql.includes('SELECT a.id'))return {rows:rows.filter(row=>!params?.[0]||row.id>String(params[0])).slice(0,Number(params![1]))};return {rows:[]};},release:()=>{released=true;}};
  const pool={connect:async()=>client} as unknown as pg.Pool;
  const report=await auditResourceObjects(pool,async asset=>({status:asset.id==='4'?'missing':'present',observedBytes:asset.id==='4'?null:10,checkedAt:'now'}),3);
  assert.equal(report.complete,true);assert.equal(report.checked,7);assert.equal(report.counts.missing,1);assert.equal(report.status,'needs-attention');
  assert.equal(calls[0].sql,'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');assert.equal(calls.at(-1)!.sql,'COMMIT');assert.ok(released);
  assert.equal(calls.filter(call=>call.sql.includes('SELECT a.id')).length,4);
  assert.ok(!JSON.stringify(report).includes('private-'));assert.ok(calls.every(call=>!/^\s*(UPDATE|INSERT|DELETE|ALTER|CREATE)/i.test(call.sql)));
});
