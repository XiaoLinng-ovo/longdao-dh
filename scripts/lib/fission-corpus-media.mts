import {createHash} from 'node:crypto';
import {open,realpath} from 'node:fs/promises';
import {isAbsolute,relative,resolve} from 'node:path';
import {validateEvaluationCorpus} from './fission-quality-evaluation.mts';

const fail=():never=>{throw new Error('FISSION_CORPUS_MEDIA_INVALID');};
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const exact=(v:Record<string,unknown>,keys:string[])=>Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
export async function verifyCorpusMedia(corpusValue:unknown,index:unknown,root:string){
  const corpus=validateEvaluationCorpus(corpusValue);
  if(!record(index)||!exact(index,['version','files'])||index.version!==1||!Array.isArray(index.files)||index.files.length!==corpus.samples.length)fail();
  const directory=await realpath(root),sources=new Map(corpus.samples.map(s=>[s.id,s.sourceSha256]));
  const seen=new Set<string>(),paths=new Set<string>(),bindings:{id:string;sha256:string;bytes:number}[]=[];
  let totalBytes=0;
  for(const entry of (index as {files:unknown[]}).files){
    if(!record(entry)||!exact(entry,['id','path'])||typeof entry.id!=='string'||!sources.has(entry.id)||seen.has(entry.id)||
      typeof entry.path!=='string'||entry.path.length>240||isAbsolute(entry.path)||/[\\:\x00-\x1f\x7f]/.test(entry.path)||entry.path.split('/').some(p=>!p.trim()||p==='.'||p==='..'))fail();
    const item=entry as {id:string;path:string};
    const path=await realpath(resolve(directory,item.path)),within=relative(directory,path);
    if(!within||within==='..'||within.startsWith('../')||within.startsWith('..\\')||isAbsolute(within)||paths.has(path))fail();
    const file=await open(path,'r');
    let bytes=0;const hash=createHash('sha256');
    try{
      const before=await file.stat();
      if(!before.isFile()||before.size<=0||before.size>262144000)fail();
      for await(const chunk of file.createReadStream({autoClose:false})){
        bytes+=chunk.length;if(bytes>262144000)fail();hash.update(chunk);
      }
      const after=await file.stat();
      if(bytes!==before.size||after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs)fail();
    }finally{await file.close();}
    const sha256=hash.digest('hex');if(sha256!==sources.get(item.id))fail();
    seen.add(item.id);paths.add(path);totalBytes+=bytes;bindings.push({id:item.id,sha256,bytes});
  }
  bindings.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  return {version:1,checkedFiles:seen.size,totalBytes,
    bindingSha256:createHash('sha256').update(JSON.stringify(bindings)).digest('hex'),
    sourceBytesVerified:true,authorizationVerified:false,mediaDecodingVerified:false,
    durationVerified:false,qualityVerified:false,productionApproval:false};
}
