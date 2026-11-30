import {mkdir,lstat,realpath,writeFile,rename,open,opendir,unlink,rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,dirname,basename} from 'node:path';
import {randomUUID} from 'node:crypto';
import {HttpError} from './http.js';

const namespace='longdao-reference-video-v1',manifestName='lease.json';
const uuid='[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const namePattern=new RegExp('^(job|reap)-('+uuid+')$');
const allowedFiles=new Set(['source.bin','window.mp4',manifestName,'lease.next']);
const failure=()=>new HttpError(409,'REFERENCE_VIDEO_TEMP_UNSAFE','原片临时目录无法安全管理，未提交模型');
type Phase='idle'|'launching'|'executing';
type Lease={version:1;sessionId:string;ownerPid:number;createdAt:number;phase:Phase;childPid:number|null};
type Options={parent?:string;minAgeMs?:number;maxDirectories?:number;apply?:boolean};
export type ReferenceVideoTempReport={version:1;scanned:number;eligible:number;removed:number;active:number;ambiguous:number;tooYoung:number;unmanaged:number;failed:number};
const samePath=(a:string,b:string)=>process.platform==='win32'?resolve(a).toLowerCase()===resolve(b).toLowerCase():resolve(a)===resolve(b);
const validPid=(value:unknown):value is number=>Number.isSafeInteger(value)&&Number(value)>0&&Number(value)<=4294967295;
const missing=(error:unknown)=>!!error&&typeof error==='object'&&'code'in error&&error.code==='ENOENT';
function alive(pid:number){
  try{process.kill(pid,0);return 'alive' as const;}catch(error){return error&&typeof error==='object'&&'code'in error&&error.code==='ESRCH'?'dead' as const:'unknown' as const;}
}
async function rootDirectory(parent=tmpdir()){
  const actualParent=await realpath(parent),root=join(actualParent,namespace);
  try{await mkdir(root,{mode:0o700});}catch(error){if(!error||typeof error!=='object'||!('code'in error)||error.code!=='EEXIST')throw error;}
  const stat=await lstat(root);
  if(!stat.isDirectory()||stat.isSymbolicLink()||!samePath(await realpath(root),root))throw failure();
  return root;
}
async function safeDirectory(root:string,path:string){
  if(!samePath(dirname(path),root)||!namePattern.test(basename(path)))throw failure();
  const stat=await lstat(path);
  if(!stat.isDirectory()||stat.isSymbolicLink()||!samePath(await realpath(path),path))throw failure();
}
async function readLease(root:string,path:string):Promise<Lease>{
  await safeDirectory(root,path);
  const manifest=join(path,manifestName),stat=await lstat(manifest);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>4096||!samePath(await realpath(manifest),manifest))throw failure();
  const handle=await open(manifest,'r');
  let raw:unknown;
  try{
    const buffer=Buffer.alloc(4097),read=await handle.read(buffer,0,buffer.length,0);
    if(read.bytesRead>4096)throw failure();
    raw=JSON.parse(buffer.subarray(0,read.bytesRead).toString('utf8'));
  }finally{await handle.close();}
  const value=raw as Lease,match=namePattern.exec(basename(path));
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='childPid,createdAt,ownerPid,phase,sessionId,version'
    ||value.version!==1||value.sessionId!==match?.[2]||!validPid(value.ownerPid)||!Number.isSafeInteger(value.createdAt)||value.createdAt<=0||value.createdAt>Date.now()+60000
    ||!['idle','launching','executing'].includes(value.phase)||(value.phase==='executing'?!validPid(value.childPid):value.childPid!==null))throw failure();
  return value;
}
async function filesIn(root:string,path:string){
  await safeDirectory(root,path);const files:string[]=[];
  const entries=await opendir(path);
  for await(const entry of entries){
    if(!allowedFiles.has(entry.name))throw failure();
    const file=join(path,entry.name),stat=await lstat(file);
    if(!stat.isFile()||stat.isSymbolicLink()||!samePath(await realpath(file),file))throw failure();
    files.push(entry.name);
  }
  return files;
}
async function removeDirectory(root:string,path:string){
  const files=await filesIn(root,path);
  // Remove only known regular files. Keep the lease until media has gone so an interrupted cleanup can resume.
  for(const name of files.filter(name=>name!==manifestName))await unlink(join(path,name));
  if(files.includes(manifestName))await unlink(join(path,manifestName));
  await safeDirectory(root,path);await rmdir(path);
}
function disposition(lease:Lease,minAgeMs:number):'active'|'ambiguous'|'tooYoung'|'eligible'{
  const owner=alive(lease.ownerPid),child=lease.childPid===null?'dead':alive(lease.childPid);
  if(owner==='alive'||child==='alive')return 'active';
  if(owner==='unknown'||child==='unknown')return 'ambiguous';
  if(lease.phase==='launching')return 'ambiguous';
  if(Date.now()-lease.createdAt<minAgeMs)return 'tooYoung';
  return 'eligible';
}

/** No arbitrary paths, age-only deletion, symlink traversal, recursive removal or process termination. */
export async function sweepReferenceVideoTemps(options:Options={}):Promise<ReferenceVideoTempReport>{
  const minAgeMs=options.minAgeMs??24*3600000,max=options.maxDirectories??100;
  if(!Number.isSafeInteger(minAgeMs)||minAgeMs<0||!Number.isInteger(max)||max<1||max>1000)throw failure();
  const root=await rootDirectory(options.parent),report:ReferenceVideoTempReport={version:1,scanned:0,eligible:0,removed:0,active:0,ambiguous:0,tooYoung:0,unmanaged:0,failed:0};
  const entries=await opendir(root);
  for await(const entry of entries){
    if(report.scanned>=max)break;
    report.scanned++;
    if(!namePattern.test(entry.name)){report.unmanaged++;continue;}
    let path=join(root,entry.name);
    try{
      await safeDirectory(root,path);
      const files=await filesIn(root,path);
      if(!files.length&&entry.name.startsWith('reap-')){
        report.eligible++;if(options.apply){await rmdir(path);report.removed++;}continue;
      }
      const lease=await readLease(root,path),state=disposition(lease,minAgeMs);
      if(state!=='eligible'){report[state]++;continue;}
      report.eligible++;
      if(!options.apply)continue;
      if(entry.name.startsWith('job-')){const reaping=join(root,'reap-'+lease.sessionId);await rename(path,reaping);path=reaping;}
      // Revalidate after claiming the directory; a second sweeper must never turn ambiguity into deletion.
      const current=await readLease(root,path);
      if(JSON.stringify(current)!==JSON.stringify(lease)||disposition(current,minAgeMs)!=='eligible'){report.failed++;continue;}
      await removeDirectory(root,path);report.removed++;
    }catch(error){if(!missing(error))report.failed++;}
  }
  return report;
}

let initialSweep:Promise<ReferenceVideoTempReport>|undefined;
let lastSweepAt=Number.NEGATIVE_INFINITY;
export async function createReferenceVideoTemp(parent?:string){
  if(parent===undefined){
    if(!initialSweep||performance.now()-lastSweepAt>=3600000){lastSweepAt=performance.now();initialSweep=sweepReferenceVideoTemps({apply:true});}
    try{await initialSweep;}catch(error){initialSweep=undefined;throw error;}
  }
  const root=await rootDirectory(parent),sessionId=randomUUID(),path=join(root,'job-'+sessionId);
  await mkdir(path,{mode:0o700});
  let lease:Lease={version:1,sessionId,ownerPid:process.pid,createdAt:Date.now(),phase:'idle',childPid:null},closed=false;
  let closing:Promise<void>|undefined;
  const persist=async()=>{
    await safeDirectory(root,path);await writeFile(join(path,'lease.next'),JSON.stringify(lease),{flag:'wx',mode:0o600});
    await rename(join(path,'lease.next'),join(path,manifestName));
  };
  await persist();
  return {directory:path,
    async launching(){if(closed||closing||lease.phase!=='idle')throw failure();lease={...lease,phase:'launching',childPid:null};await persist();},
    async launched(pid:number){if(closed||lease.phase!=='launching'||!validPid(pid))throw failure();lease={...lease,phase:'executing',childPid:pid};await persist();},
    async toolClosed(){if(closed)throw failure();lease={...lease,phase:'idle',childPid:null};await persist();},
    async close(){
      if(closed)return;if(lease.phase!=='idle')throw failure();
      closing??=(async()=>{const saved=await readLease(root,path);if(JSON.stringify(saved)!==JSON.stringify(lease)||saved.ownerPid!==process.pid)throw failure();await removeDirectory(root,path);closed=true;})().catch(error=>{closing=undefined;throw error;});
      await closing;
    },
  };
}
