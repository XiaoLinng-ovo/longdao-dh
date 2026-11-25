import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'node:net';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,rm,copyFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
import {createRelease} from '../scripts/production-artifacts.mjs';
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function port(){const server=createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const value=server.address().port;await new Promise(resolve=>server.close(resolve));return value;}
function command(args){return new Promise((resolve,reject)=>{const child=spawn(process.execPath,['scripts/production-service.mjs',...args],{cwd:root,windowsHide:true});let text='';child.stdout.on('data',bytes=>text+=bytes);child.stderr.on('data',bytes=>text+=bytes);child.once('error',reject);child.once('exit',code=>code===0?resolve(text):reject(Error(text)));});}
test('isolated supervisor restarts owned fixture children with a bounded budget and drains on stop',{timeout:120000},async()=>{
 const directory=await mkdtemp(join(tmpdir(),'production-fixture-')),web=join(directory,'build-qa');await mkdir(web);await writeFile(join(web,'index.html'),'<html><body>Fixture</body></html>');
 const server=join(directory,'server');await mkdir(server);await copyFile(join(root,'tests/fixtures/production-service-api.mjs'),join(server,'index.js'));
 const candidate=await createRelease({id:'isolated-runtime-fixture',sourceServerDir:server,sourceWebDir:web,destination:join(directory,'fixed-release'),projectRoot:root});
 const gate=join(directory,'blocked-gate.json');await writeFile(gate,JSON.stringify({status:'blocked'}));
 const manifest=join(directory,'active-release.json');await writeFile(manifest,JSON.stringify({version:3,manifestPath:candidate.manifestPath,gatePath:gate}));
 const apiPort=await port(),webPort=await port(),controlPort=await port();
 const options=['--manifest='+manifest,'--api-port='+apiPort,'--web-port='+webPort,'--control-port='+controlPort,'--workers=false'];
 let started=false;
 try{
  await assert.rejects(command(['start',...options.filter(option=>option!=='--workers=false')]),/MATCHING_RELEASE_GATE_REQUIRED/);
  await command(['start',...options]);started=true;
  const state=JSON.parse(await readFile(join(root,'.local/runtime/production-service-'+controlPort+'.json'),'utf8'));
  const status=async()=>{const response=await fetch('http://127.0.0.1:'+controlPort+'/status',{headers:{authorization:'Bearer '+state.token}});return response.json();};
  const wait=async predicate=>{const until=Date.now()+20000;while(Date.now()<until){const current=await status();if(predicate(current))return current;await pause(100);}throw Error('FIXTURE_RECOVERY_TIMEOUT');};
  let previous=state.apiPid;
  for(let index=0;index<3;index++){
   await fetch('http://127.0.0.1:'+apiPort+'/__fixture/crash');const recovered=await wait(s=>s.phase==='ready'&&s.apiPid!==previous);assert.notEqual(recovered.apiPid,previous);assert.equal(recovered.workers,false);previous=recovered.apiPid;
  }
  await fetch('http://127.0.0.1:'+apiPort+'/__fixture/crash');const failed=await wait(s=>s.phase==='failed');assert.match(failed.error,/BUDGET_EXHAUSTED/);
 }finally{
  if(started)await command(['stop','--control-port='+controlPort]);
  await rm(directory,{recursive:true});
 }
});
