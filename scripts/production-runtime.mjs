import { existsSync, readFileSync, readdirSync, openSync, closeSync, writeSync, writeFileSync, unlinkSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';

export class RestartBudget {
  #attempts=[];
  constructor({limit=3,windowMs=600000,baseDelayMs=1000}={}){this.limit=limit;this.windowMs=windowMs;this.baseDelayMs=baseDelayMs;}
  next(now=Date.now()){
    this.#attempts=this.#attempts.filter(at=>now-at<this.windowMs);
    if(this.#attempts.length>=this.limit)return null;
    const delay=this.baseDelayMs*2**this.#attempts.length;this.#attempts.push(now);return delay;
  }
}
export function processAlive(pid){
  if(!Number.isInteger(pid)||pid<1)return false;
  try{process.kill(pid,0);return true;}catch(error){return error.code!=='ESRCH';}
}
export function acquireWorkerLease(directory,{pid=process.pid,isAlive=processAlive}={}){
  const claim=join(directory,'production-workers.claim.lock');
  let claimFd;
  try{claimFd=openSync(claim,'wx');}catch(error){if(error.code==='EEXIST')throw Error('WORKER_CLAIM_BUSY');throw error;}
  try{
  for(const name of readdirSync(directory).filter(name=>/^(production-service-\d+|public-test-site|source-development)\.json$/.test(name))){
    let state;try{state=JSON.parse(readFileSync(join(directory,name),'utf8'));}catch{continue;}
    if(state.workers!==true&&state.workerMode!=='managed')continue;
    if(state.managerPid===pid)continue;
    if(isAlive(state.managerPid)||isAlive(state.apiPid))throw Error('WORKER_SERVICE_ALREADY_RUNNING');
  }
  const file=join(directory,'production-workers.lease.json');
  for(let attempt=0;attempt<2;attempt++){
    try{
      const fd=openSync(file,'wx');try{writeFileSync(fd,JSON.stringify({pid,createdAt:new Date().toISOString()}));}finally{closeSync(fd);}
      return ()=>{if(existsSync(file)&&JSON.parse(readFileSync(file,'utf8')).pid===pid)unlinkSync(file);};
    }catch(error){
      if(error.code!=='EEXIST')throw error;
      let old;try{old=JSON.parse(readFileSync(file,'utf8'));}catch{throw Error('WORKER_LEASE_INVALID');}
      if(isAlive(old.pid))throw Error('WORKER_LEASE_HELD');
      unlinkSync(file);
    }
  }
  throw Error('WORKER_LEASE_RACE');
  }finally{closeSync(claimFd);unlinkSync(claim);}
}
// Rotate only before opening a child log, never rename an active Windows handle.
export function rotateClosedLog(file,{maxBytes=10*1024*1024,keep=3}={}){
  if(!existsSync(file)||statSync(file).size<maxBytes)return;
  for(let index=keep;index>=1;index--){
    const from=index===1?file:file+'.'+(index-1),to=file+'.'+index;
    if(existsSync(to))unlinkSync(to);
    if(existsSync(from))renameSync(from,to);
  }
}
export function createBoundedLog(file,{maxBytes=10*1024*1024,keep=3}={}){
  if(!Number.isSafeInteger(maxBytes)||maxBytes<1||!Number.isInteger(keep)||keep<1)throw Error('INVALID_LOG_LIMIT');
  rotateClosedLog(file,{maxBytes,keep});
  let fd=openSync(file,'a'),size=statSync(file).size,closed=false;
  return {
    write(chunk){
      if(closed)return;
      const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
      for(let offset=0;offset<bytes.length;){
        if(size>=maxBytes){closeSync(fd);fd=undefined;rotateClosedLog(file,{maxBytes,keep});fd=openSync(file,'a');size=0;}
        const length=Math.min(maxBytes-size,bytes.length-offset),written=writeSync(fd,bytes,offset,length);
        if(written===0)throw Error('LOG_WRITE_STALLED');
        offset+=written;size+=written;
      }
    },
    close(){if(!closed){closed=true;if(fd!==undefined)closeSync(fd);}}
  };
}
export async function inspectServiceHealth({origin,release,freeBytes,minimumFreeBytes=2*1024**3,fetcher=fetch,requireReady=false}){
  const issues=[];
  if(freeBytes<minimumFreeBytes)issues.push('LOW_DISK_SPACE');
  if(!origin)return {status:'attention',issues:[...issues,'PUBLIC_ORIGIN_UNKNOWN']};
  try{
    const response=await fetcher(origin+'/api/health',{signal:AbortSignal.timeout(8000),redirect:'error'}),body=await response.json();
    if(!response.ok||body.data?.status!=='healthy'||body.data?.database!=='connected'||body.data?.release!==release)issues.push('PUBLIC_HEALTH_OR_RELEASE_FAILED');
    if(requireReady){
      const response=await fetcher(origin+'/api/ready',{signal:AbortSignal.timeout(8000),redirect:'error'}),body=await response.json();
      if(!response.ok||!body.data?.ready||body.data?.release!==release)issues.push('PUBLIC_READINESS_FAILED');
    }
  }catch{issues.push('PUBLIC_UNREACHABLE');}
  return {status:issues.length?'attention':'healthy',issues};
}
