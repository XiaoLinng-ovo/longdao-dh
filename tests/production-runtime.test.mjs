import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,writeFileSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {RestartBudget,acquireWorkerLease,rotateClosedLog,createBoundedLog,inspectServiceHealth} from '../scripts/production-runtime.mjs';
test('restarts back off and stop at three attempts within the window',()=>{
 const budget=new RestartBudget();assert.deepEqual([budget.next(0),budget.next(1),budget.next(2),budget.next(3)],[1000,2000,4000,null]);assert.equal(budget.next(600003),1000);
});
test('worker lease excludes other supervisors, legacy live API orphans and concurrent claimants',()=>{
 const directory=mkdtempSync(join(tmpdir(),'workers-'));const live=new Set([20,30]);const options={pid:10,isAlive:pid=>live.has(pid)};
 try{
  const legacy=join(directory,'production-service-4200.json');writeFileSync(legacy,JSON.stringify({managerPid:1,apiPid:20,workers:true}));
  assert.throws(()=>acquireWorkerLease(directory,options),/ALREADY_RUNNING/);live.delete(20);
  const release=acquireWorkerLease(directory,options);live.add(10);assert.throws(()=>acquireWorkerLease(directory,{pid:30,isAlive:options.isAlive}),/HELD/);
  release();assert.ok(!existsSync(join(directory,'production-workers.lease.json')));
  writeFileSync(join(directory,'production-workers.lease.json'),JSON.stringify({pid:99}));acquireWorkerLease(directory,options)();
  const claim=join(directory,'production-workers.claim.lock');writeFileSync(claim,'');
  assert.throws(()=>acquireWorkerLease(directory,options),/WORKER_CLAIM_BUSY/);
 }finally{rmSync(directory,{recursive:true});}
});
test('worker lease excludes source-development managers and orphaned source APIs',()=>{
 const directory=mkdtempSync(join(tmpdir(),'source-workers-'));
 const file=join(directory,'source-development.json');
 const live=new Set([20]);
 try{
  writeFileSync(file,JSON.stringify({managerPid:20,apiPid:30,workers:true}));
  assert.throws(()=>acquireWorkerLease(directory,{pid:10,isAlive:pid=>live.has(pid)}),/ALREADY_RUNNING/);
  live.delete(20);live.add(30);
  assert.throws(()=>acquireWorkerLease(directory,{pid:10,isAlive:pid=>live.has(pid)}),/ALREADY_RUNNING/);
  live.clear();acquireWorkerLease(directory,{pid:10,isAlive:pid=>live.has(pid)})();
 }finally{rmSync(directory,{recursive:true});}
});
test('closed log rotation retains only bounded history',()=>{
 const directory=mkdtempSync(join(tmpdir(),'logs-')),file=join(directory,'api.log');try{
  for(let i=0;i<5;i++){writeFileSync(file,String(i).repeat(10));rotateClosedLog(file,{maxBytes:5,keep:2});}
  assert.equal(readFileSync(file+'.1','utf8'),'4'.repeat(10));assert.equal(readFileSync(file+'.2','utf8'),'3'.repeat(10));assert.ok(!existsSync(file+'.3'));
 }finally{rmSync(directory,{recursive:true});}
});
test('monitor reports storage and tunnel issues without mutations or automatic reconnects',async()=>{
 const report=await inspectServiceHealth({origin:'https://site.invalid',release:'r1',freeBytes:1,fetcher:async()=>{throw Error('offline');}});
 assert.deepEqual(report.issues,['LOW_DISK_SPACE','PUBLIC_UNREACHABLE']);
 const good=await inspectServiceHealth({origin:'https://site.invalid',release:'r1',freeBytes:3*1024**3,fetcher:async()=>({ok:true,json:async()=>({data:{status:'healthy',database:'connected',release:'r1'}})})});assert.equal(good.status,'healthy');
});
test('live child log closes handles before rotation and bounds even an oversized chunk',()=>{
 const directory=mkdtempSync(join(tmpdir(),'bounded-log-')),file=join(directory,'api.log');
 try{
  const log=createBoundedLog(file,{maxBytes:5,keep:2});log.write(Buffer.from('abcdefghijklmnopqrstuvwxyz'));log.close();log.write('ignored');
  assert.equal(readFileSync(file,'utf8'),'z');assert.equal(readFileSync(file+'.1','utf8'),'uvwxy');assert.equal(readFileSync(file+'.2','utf8'),'pqrst');assert.ok(!existsSync(file+'.3'));
 }finally{rmSync(directory,{recursive:true});}
});
test('monitor rejects a healthy API with an unready generation chain',async()=>{
 const report=await inspectServiceHealth({origin:'https://site.invalid',release:'r1',freeBytes:3*1024**3,requireReady:true,fetcher:async url=>({ok:true,json:async()=>({data:url.endsWith('/api/ready')?{ready:false,release:'r1'}:{status:'healthy',database:'connected',release:'r1'}})})});
 assert.deepEqual(report.issues,['PUBLIC_READINESS_FAILED']);
});
