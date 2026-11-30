import {createHash,randomUUID} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import {mkdir,readFile,statfs,writeFile} from 'node:fs/promises';
import {resolve,join,dirname} from 'node:path';
import {createRequire} from 'node:module';
import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {pathToFileURL} from 'node:url';
import {mediaTool,localVideoFormats} from '../apps/server/src/infrastructure/speech-media.js';
import {selectRealCorpus,inspectRealProbe,verifyDecodeProgress} from './lib/fission-real-corpus.mts';

export async function prepareRealCorpus(options:{inventory:string;output:string;authorizationRef:string;count:number}){
  if(!options.authorizationRef.trim()||options.authorizationRef.length>500)throw new Error('USER_AUTHORIZATION_REFERENCE_REQUIRED');
  const endpoint=new URL(process.env.STORAGE_ENDPOINT??'');
  if(endpoint.href!=='http://127.0.0.1:9000/'||process.env.STORAGE_PROVIDER!=='minio'||!process.env.STORAGE_ACCESS_KEY||!process.env.STORAGE_SECRET_KEY)
    throw new Error('LOCAL_MINIO_REQUIRED');
  const inventory=JSON.parse(await readFile(options.inventory,'utf8'));
  if(inventory.version!==1)throw new Error('INVENTORY_VERSION_UNSUPPORTED');
  const selected=selectRealCorpus(inventory.videos,inventory.workspaceId,options.count);
  const output=resolve(options.output),parent=dirname(output),disk=await statfs(parent);
  if(disk.bavail*disk.bsize<selected.reduce((sum,v)=>sum+Number(v.byteSize),0)+1024**3)throw new Error('INSUFFICIENT_LOCAL_DISK');
  await mkdir(output); // A fresh directory preserves prior cohorts and failed runs.
  const require=createRequire(new URL('../apps/server/package.json',import.meta.url));
  const {S3Client,GetObjectCommand}=require('@aws-sdk/client-s3');
  const client=new S3Client({endpoint:endpoint.origin,region:process.env.STORAGE_REGION??'us-east-1',forcePathStyle:true,maxAttempts:1,
    requestHandler:{connectionTimeout:2000,socketTimeout:15000},credentials:{accessKeyId:process.env.STORAGE_ACCESS_KEY,secretAccessKey:process.env.STORAGE_SECRET_KEY}});
  const cohortId=randomUUID(),startedAt=new Date().toISOString(),samples:Record<string,unknown>[]=[];
  const snapshot=()=>({version:1,cohortId,startedAt,updatedAt:new Date().toISOString(),workspaceId:inventory.workspaceId,
    authorization:{basis:'explicit-user-confirmation',reference:options.authorizationRef,scope:'user-selected-source-materials'},
    sourceInventorySha256:createHash('sha256').update(JSON.stringify(inventory)).digest('hex'),selection:'duration-stratified-product-balanced-v1',
    selectedIds:selected.map(v=>v.materialId),samples,summary:{selected:selected.length,processed:samples.length,
      mediaReady:samples.filter(s=>s.status==='media-ready').length,failed:samples.filter(s=>s.status==='failed').length,
      missingAudio:samples.filter(s=>s.status==='media-ready'&&!s.hasAudio).length,
      declaredDurationMismatch:samples.filter(s=>s.status==='media-ready'&&Math.abs(Number(s.declaredDurationDeltaSeconds))>1).length,
      duplicateSourceHashes:samples.filter(s=>s.sourceSha256).length-new Set(samples.filter(s=>s.sourceSha256).map(s=>s.sourceSha256)).size},
    modelCalls:0,externalMediaDownloads:0,paidGenerationAuthorized:false,qualityAssessed:false,productionApproval:false});
  const checkpoint=async()=>writeFile(join(output,'preflight.json'),JSON.stringify(snapshot(),null,2));
  await checkpoint();
  try{
    for(const video of selected){
      const began=Date.now(),path=join(output,video.materialId+'.mp4');let phase='local-read';
      const base={id:video.materialId,assetId:video.assetId,sourceProductId:video.sourceProductId,sourceVideoId:video.sourceVideoId,
        path:video.materialId+'.mp4',declaredDurationSeconds:video.durationSeconds};
      try{
        const object=await client.send(new GetObjectCommand({Bucket:video.bucket,Key:video.objectKey}),{abortSignal:AbortSignal.timeout(60000)});
        if(!object.Body||object.ContentLength!==Number(video.byteSize)){
          object.Body?.destroy?.();throw new Error('SOURCE_SIZE_MISMATCH');
        }
        let bytes=0;const hash=createHash('sha256');
        const guard=new Transform({transform(chunk:Buffer,_encoding,callback){bytes+=chunk.length;
          if(bytes>Number(video.byteSize)||bytes>262144000){callback(new Error('SOURCE_SIZE_EXCEEDED'));return;}
          hash.update(chunk);callback(null,chunk);}});
        await pipeline(object.Body as NodeJS.ReadableStream,guard,createWriteStream(path,{flags:'wx'}),{signal:AbortSignal.timeout(60000)});
        const sourceSha256=hash.digest('hex');phase='source-integrity';
        if(bytes!==Number(video.byteSize)||sourceSha256!==video.declaredChecksum)throw new Error('SOURCE_CHECKSUM_MISMATCH');
        phase='probe';
        const probe=JSON.parse((await mediaTool(process.env.FFPROBE_PATH||'ffprobe',[
          '-v','error','-protocol_whitelist','file,pipe','-format_whitelist',localVideoFormats,'-show_streams','-show_format','-of','json',path,
        ],undefined,30000)).toString());
        const media=inspectRealProbe(probe,bytes);phase='full-decode';
        const progress=(await mediaTool(process.env.FFMPEG_PATH||'ffmpeg',[
          '-v','error','-xerror','-nostdin','-threads','1','-filter_threads','1','-protocol_whitelist','file,pipe',
          '-format_whitelist',localVideoFormats,'-max_pixels','16777216','-err_detect','explode','-i',path,
          '-map','0:v:0','-map','0:a:0?','-threads','1','-progress','pipe:1','-nostats','-f','null','-',
        ],undefined,Math.min(600000,Math.max(60000,media.durationSeconds*2000)))).toString();
        const decoded=verifyDecodeProgress(progress,media.durationSeconds);
        samples.push({...base,status:'media-ready',bytes,sourceSha256,...media,...decoded,
          declaredDurationDeltaSeconds:media.durationSeconds-video.durationSeconds,elapsedMs:Date.now()-began});
      }catch{samples.push({...base,status:'failed',failurePhase:phase,elapsedMs:Date.now()-began});}
      await checkpoint();
      console.log(JSON.stringify({processed:samples.length,selected:selected.length,status:samples.at(-1)!.status,elapsedMs:Date.now()-began}));
    }
  }finally{client.destroy();}
  await writeFile(join(output,'source-index.json'),JSON.stringify({version:1,files:samples.filter(s=>s.status==='media-ready').map(s=>({id:s.id,path:s.path}))},null,2),{flag:'wx'});
  return snapshot();
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{
    const args=process.argv.slice(2),allowed=['--inventory','--output','--authorization-ref','--count'];
    if(args.length!==8||args.some((v,i)=>i%2===0&&!allowed.includes(v))||new Set(args.filter((_,i)=>i%2===0)).size!==4)throw new Error('INVALID_ARGUMENTS');
    const option=(key:string)=>args[args.indexOf(key)+1];
    const result=await prepareRealCorpus({inventory:option('--inventory'),output:option('--output'),authorizationRef:option('--authorization-ref'),count:Number(option('--count'))});
    console.log(JSON.stringify(result.summary));if(result.summary.failed)process.exitCode=2;
  }catch{console.error('FISSION_REAL_CORPUS_PREPARATION_FAILED');process.exitCode=1;}
}
