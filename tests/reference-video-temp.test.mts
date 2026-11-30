import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawn,execFile,type ChildProcess} from 'node:child_process';
import {mkdtemp,writeFile,readFile,stat,rm,rmdir,readdir,symlink,unlink,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,basename,resolve} from 'node:path';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {createReferenceVideoTemp,sweepReferenceVideoTemps} from '../apps/server/src/infrastructure/reference-video-temp.ts';

const rootName='longdao-reference-video-v1';
function cleanupCli(parent:string,args:string[]=[]){
  return new Promise<{code:number;stdout:string;stderr:string}>(resolve=>{
    execFile(process.execPath,['--import','tsx',fileURLToPath(new URL('../scripts/cleanup-reference-video-temps.mts',import.meta.url)),...args],
      {windowsHide:true,timeout:15000,env:{...process.env,TEMP:parent,TMP:parent,TMPDIR:parent}},(error,stdout,stderr)=>{
        resolve({code:error?typeof error.code==='number'?error.code:1:0,stdout,stderr});
      });
  });
}
async function fixture(){
  const parent=await mkdtemp(join(tmpdir(),'reference-temp-test-'));
  return {parent,root:join(parent,rootName),async close(){
    assert.equal(resolve(dirname(parent)),resolve(tmpdir()));assert.ok(basename(parent).startsWith('reference-temp-test-'));
    await rm(parent,{recursive:true,force:true});
  }};
}
async function kill(child:ChildProcess){if(child.exitCode===null&&child.signalCode===null){const closed=once(child,'close');child.kill('SIGKILL');await closed;}}
async function deadWorker(parent:string,phase:'idle'|'launching'|'executing'='idle',childPid?:number){
  const module=new URL('../apps/server/src/infrastructure/reference-video-temp.ts',import.meta.url).href;
  const code="const {createReferenceVideoTemp}=await import("+JSON.stringify(module)+");const {writeFile}=await import('node:fs/promises');const {join}=await import('node:path');const t=await createReferenceVideoTemp("+JSON.stringify(parent)+");await writeFile(join(t.directory,'source.bin'),'private fixture source');"+
    (phase==='idle'?'':"await t.launching();")+(phase==='executing'?"await t.launched("+childPid+");":'')+
    "console.log(JSON.stringify({directory:t.directory,pid:process.pid}));setInterval(()=>{},1000);";
  const child=spawn(process.execPath,['--import','tsx','--input-type=module','-e',code],{windowsHide:true,stdio:['ignore','pipe','pipe']});
  try{
    let output='',error='';child.stderr!.on('data',b=>{error+=b.toString();});
    const result=await new Promise<{directory:string;pid:number}>((res,rej)=>{
      const timer=setTimeout(()=>rej(new Error('fixture worker startup timed out '+error)),15000);
      child.stdout!.on('data',b=>{output+=b.toString();if(output.includes('\n')){clearTimeout(timer);try{res(JSON.parse(output.trim()));}catch(e){rej(e);}}});
      child.once('exit',()=>{clearTimeout(timer);rej(new Error('fixture worker exited '+error));});
      child.once('error',e=>{clearTimeout(timer);rej(e);});
    });
    assert.equal(result.pid,child.pid);assert.equal(resolve(dirname(result.directory)),resolve(join(parent,rootName)));
    await kill(child);return result.directory;
  }finally{await kill(child);}
}

test('live owner and child processes protect private media; normal close deletes only the owned session',async()=>{
  const f=await fixture();
  try{
    const temp=await createReferenceVideoTemp(f.parent);await writeFile(join(temp.directory,'source.bin'),'private fixture');
    assert.equal((await sweepReferenceVideoTemps({parent:f.parent,apply:true,minAgeMs:0})).active,1);
    assert.equal(await readFile(join(temp.directory,'source.bin'),'utf8'),'private fixture');
    await temp.launching();await assert.rejects(temp.close(),{code:'REFERENCE_VIDEO_TEMP_UNSAFE'});
    await temp.launched(process.pid);assert.equal((await sweepReferenceVideoTemps({parent:f.parent,apply:true,minAgeMs:0})).active,1);
    await temp.toolClosed();await Promise.all([temp.close(),temp.close(),temp.close()]);await temp.close();assert.deepEqual(await readdir(f.root),[]);
  }finally{await f.close();}
});
test('a killed worker leaves provable idle ownership; age gate and dry run precede bounded removal',async()=>{
  const f=await fixture();
  try{
    const path=await deadWorker(f.parent);const young=await sweepReferenceVideoTemps({parent:f.parent,apply:true});assert.equal(young.tooYoung,1);assert.equal(young.removed,0);
    const dry=await sweepReferenceVideoTemps({parent:f.parent,minAgeMs:0});assert.equal(dry.eligible,1);assert.equal(dry.removed,0);assert.ok((await stat(join(path,'source.bin'))).isFile());
    const clean=await sweepReferenceVideoTemps({parent:f.parent,minAgeMs:0,apply:true});assert.equal(clean.removed,1);assert.deepEqual(await readdir(f.root),[]);
  }finally{await f.close();}
});
test('a killed owner never permits deletion while the registered tool is alive',async()=>{
  const f=await fixture(),tool=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});
  try{
    assert.ok(tool.pid);const path=await deadWorker(f.parent,'executing',tool.pid);
    const active=await sweepReferenceVideoTemps({parent:f.parent,minAgeMs:0,apply:true});assert.equal(active.active,1);assert.equal(active.removed,0);
    assert.ok((await stat(join(path,'source.bin'))).isFile());await kill(tool);
    assert.equal((await sweepReferenceVideoTemps({parent:f.parent,minAgeMs:0,apply:true})).removed,1);
  }finally{await kill(tool);await f.close();}
});
test('an interrupted launch remains ambiguous even with a dead owner and old age',async()=>{
  const f=await fixture();
  try{
    const path=await deadWorker(f.parent,'launching'),file=join(path,'lease.json'),lease=JSON.parse(await readFile(file,'utf8'));
    await writeFile(file,JSON.stringify({...lease,createdAt:Date.now()-7*86400000}));
    const report=await sweepReferenceVideoTemps({parent:f.parent,minAgeMs:0,apply:true});assert.equal(report.ambiguous,1);assert.equal(report.removed,0);assert.ok((await stat(join(path,'source.bin'))).isFile());
  }finally{await f.close();}
});
test('unknown files, malformed ownership and interrupted deletion are never mistaken for owned active sources',async()=>{
  const f=await fixture();
  try{
    const malformed=await deadWorker(f.parent),unknown=await deadWorker(f.parent);
    await writeFile(join(malformed,'lease.json'),'invalid ownership');await writeFile(join(unknown,'unmanaged.bin'),'do not remove');
    await mkdir(join(f.root,'reap-'+randomUUID()));
    const report=await sweepReferenceVideoTemps({parent:f.parent,minAgeMs:0,apply:true});assert.equal(report.failed,2);assert.equal(report.removed,1);
    assert.equal(await readFile(join(unknown,'unmanaged.bin'),'utf8'),'do not remove');assert.ok((await stat(join(malformed,'source.bin'))).isFile());
    await assert.rejects(sweepReferenceVideoTemps({parent:f.parent,minAgeMs:-1}));await assert.rejects(sweepReferenceVideoTemps({parent:f.parent,maxDirectories:1001}));
  }finally{await f.close();}
});
test('junctions at the root, session and file positions never cause deletion outside the dedicated namespace',async()=>{
  const f=await fixture(),outside=await fixture(),links:string[]=[];
  try{
    const marker=join(outside.parent,'outside.bin');await writeFile(marker,'outside must survive');
    await symlink(outside.parent,f.root,'junction');links.push(f.root);
    await assert.rejects(sweepReferenceVideoTemps({parent:f.parent,apply:true,minAgeMs:0}),{code:'REFERENCE_VIDEO_TEMP_UNSAFE'});
    await unlink(f.root);links.pop();
    const path=await deadWorker(f.parent);const sessionLink=join(f.root,'job-'+randomUUID());await symlink(outside.parent,sessionLink,'junction');links.push(sessionLink);
    const fileLink=join(path,'window.mp4');await symlink(outside.parent,fileLink,'junction');links.push(fileLink);
    const report=await sweepReferenceVideoTemps({parent:f.parent,apply:true,minAgeMs:0});assert.equal(report.removed,0);assert.ok(report.failed>=2);
    assert.equal(await readFile(marker,'utf8'),'outside must survive');
  }finally{for(const link of links.reverse())await unlink(link);await f.close();await outside.close();}
});
test('a sweep inspects at most its configured entry bound and never removes unrelated names',async()=>{
  const f=await fixture();
  try{
    const temp=await createReferenceVideoTemp(f.parent);await temp.close();
    for(let i=0;i<4;i++)await writeFile(join(f.root,'unmanaged-'+i),'leave untouched');
    const report=await sweepReferenceVideoTemps({parent:f.parent,maxDirectories:2,apply:true,minAgeMs:0});assert.equal(report.scanned,2);assert.equal(report.removed,0);assert.equal((await readdir(f.root)).length,4);
  }finally{await f.close();}
});
test('permission failure when checking process liveness is ambiguous, never proof of an orphan',async t=>{
  const f=await fixture();
  try{
    const temp=await createReferenceVideoTemp(f.parent);await writeFile(join(temp.directory,'source.bin'),'private fixture');
    const mock=t.mock.method(process,'kill',()=>{throw Object.assign(new Error('fixture permission denied'),{code:'EPERM'});});
    try{const report=await sweepReferenceVideoTemps({parent:f.parent,minAgeMs:0,apply:true});assert.equal(report.ambiguous,1);assert.equal(report.removed,0);}finally{mock.mock.restore();}
    assert.equal(await readFile(join(temp.directory,'source.bin'),'utf8'),'private fixture');await temp.close();
  }finally{await f.close();}
});
test('concurrent sweepers remove an orphan at most once and retain live and unrelated files',async()=>{
  const f=await fixture();
  try{
    await deadWorker(f.parent);const live=await createReferenceVideoTemp(f.parent);
    await writeFile(join(live.directory,'source.bin'),'live fixture');await writeFile(join(f.root,'unmanaged-marker'),'unmanaged fixture');
    const reports=await Promise.all(Array.from({length:4},()=>sweepReferenceVideoTemps({parent:f.parent,minAgeMs:0,apply:true})));
    assert.equal(reports.reduce((sum,report)=>sum+report.removed,0),1);
    assert.equal(await readFile(join(live.directory,'source.bin'),'utf8'),'live fixture');
    assert.equal(await readFile(join(f.root,'unmanaged-marker'),'utf8'),'unmanaged fixture');await live.close();
    assert.deepEqual(await readdir(f.root),['unmanaged-marker']);
  }finally{await f.close();}
});
test('cleanup CLI defaults to private dry-run, refuses arbitrary options and reports unsafe roots without paths',async()=>{
  const f=await fixture(),outside=await fixture();let linked=false;
  try{
    const path=await deadWorker(f.parent),file=join(path,'lease.json'),lease=JSON.parse(await readFile(file,'utf8'));
    await writeFile(file,JSON.stringify({...lease,createdAt:Date.now()-7*86400000}));
    const dry=await cleanupCli(f.parent);assert.equal(dry.code,0,dry.stderr);assert.equal(dry.stderr,'');
    const report=JSON.parse(dry.stdout);assert.equal(report.eligible,1);assert.equal(report.removed,0);
    assert.equal(await readFile(join(path,'source.bin'),'utf8'),'private fixture source');
    assert.ok(!dry.stdout.includes(f.parent));assert.ok(!dry.stdout.includes('private fixture'));
    for(const args of [['--parent='+outside.parent],['--apply','--apply'],['--age=0']]){
      const refused=await cleanupCli(f.parent,args);assert.equal(refused.code,2);assert.equal(refused.stdout,'');
    }
    const marker=join(outside.parent,'marker.bin');await writeFile(marker,'outside fixture');
    // Remove only this fixture's dead owned session before installing the root junction.
    assert.equal((await sweepReferenceVideoTemps({parent:f.parent,minAgeMs:0,apply:true})).removed,1);
    await rmdir(f.root);await symlink(outside.parent,f.root,'junction');linked=true;
    const unsafe=await cleanupCli(f.parent,['--apply']);assert.equal(unsafe.code,1);assert.equal(unsafe.stdout,'');
    assert.equal(unsafe.stderr.trim(),'REFERENCE_VIDEO_TEMP_CLEANUP_FAILED');
    assert.equal(await readFile(marker,'utf8'),'outside fixture');
  }finally{if(linked)await unlink(f.root);await f.close();await outside.close();}
});
