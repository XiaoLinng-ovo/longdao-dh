import { randomUUID } from 'node:crypto';
import { projectPath } from '../infrastructure/project-root.js';
import { readFile } from 'node:fs/promises';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError, audit, writerRoles } from '../infrastructure/http.js';
import { getObjectStorage } from '../infrastructure/storage.js';
import { classifyVideoUrl, extractVideoPoster, inspectVideoFile, MAX_VIDEO_BYTES, verifyIngestEnvironment } from '../infrastructure/video-ingest.js';
import { loadSelectionVideoContext } from './video-selection-context.js';
import { resolveSharedVideo } from './product-selection/shared-catalogue.js';
import { VideoToolError } from '../infrastructure/video-validator-environment.js';
import { getVideoDownloadWorkerState } from '../workers/video-download-state.js';
import { lockDownloadActivation, withDownloadActivation } from './video-download-activation.js';
import { associateSharedVideo } from './shared-video-reference.js';
import { syncMaterialResource } from './resource-center-service.js';
import {recordVideoFingerprint} from './resource-video-identity.js';
import { storageOperationError } from '../infrastructure/storage-errors.js';
import { pauseStalledDownloads, refreshDownloadLifecycle } from './video-download-lifecycle.js';
import { resolveResourceAsset } from './resource-reuse.js';
import { RequestTimeoutError, withRequestDeadline } from '../infrastructure/request-deadline.js';

type Source = { id:string; productId:string; sourceUrl:string; videoId?:string; title:string; creatorName?:string; platform?:string; views?:number; conversionRate?:number; productName?:string; categoryPath?:string; productUrl?:string; assetId?:string; sharedWorkspaceId?:string; sharedMaterialId?:string; attachToSource?:boolean; autoArchive?:boolean; storageReuse?:'shared_reference'|'workspace_existing' };
export type DownloadJob = {id:string;batchId:string;workspaceId:string;sourceId:string;sourceUrl:string;downloadUrl:string|null;productId:string;title:string;mode:'direct'|'browser'|'resolve';status:string;attempts:number;error:string|null;materialId:string|null;leaseToken:string|null;sourceMetadata:Source;objectKey:string|null;bucket:string|null};
const fields = `id,batch_id AS "batchId",workspace_id AS "workspaceId",source_id AS "sourceId",source_url AS "sourceUrl",download_url AS "downloadUrl",product_id AS "productId",source_metadata->>'title' AS title,mode,status,attempts,error_message AS error,result_material_id AS "materialId",lease_token AS "leaseToken",source_metadata AS "sourceMetadata",object_key AS "objectKey",bucket`;
const storage=getObjectStorage();
let library:Promise<Source[]>|undefined;
function catalogue(): Promise<Source[]> { return library ??= readFile(projectPath('packages/contracts/data/buyin-hot-videos.json'),'utf8').then(text=>JSON.parse(text) as Source[]); }
const sourceIdentity=(value:string|null|undefined)=> value?.match(/(?:buyin-product-)?(\d{10,})(?:$|[&/#?])/)?.[1] ?? value?.match(/[?&](?:id|product_id)=(\d+)/)?.[1];

/** Preview downloads stay outside the fission flow, but can be restored by source. */
export async function findPreviewDownloadBatch(
 workspaceId:string,
 userId:string,
 sourceId:string,
 reusableOnly=false,
){
 const jobFilter=reusableOnly
  ? "j.status IN ('queued','awaiting_rpa','downloading','uploading','verifying')"
  : "j.status<>'cancelled'";
 const latest=await query<{id:string}>(
  `SELECT b.id FROM video_download_batches b
     WHERE b.workspace_id=$1 AND b.created_by=$2 AND b.acknowledged_at IS NULL
       AND b.selection->>'purpose'='preview-download'
       AND b.selection->'sourceIds'->>0=$3
       AND EXISTS (SELECT 1 FROM video_download_jobs j WHERE j.batch_id=b.id AND ${jobFilter})
     ORDER BY b.created_at DESC LIMIT 1`,
  [workspaceId,userId,sourceId],
 );
 const id=latest?.rows[0]?.id;
 return id?getDownloadBatch(workspaceId,userId,id):null;
}

type DownloadPurpose='selection'|'bulk'|'preview-upload'|'preview-download';

export async function createDownloadBatch(workspaceId:string,userId:string,requestKey:string,sourceIds:string[],selectedProductIds:string[],requestId:string,purpose:DownloadPurpose='selection',forcedMode?:'direct'|'browser') {
 const ids=[...new Set(sourceIds)];
 const selection=JSON.stringify({sourceIds:[...ids].sort(),productIds:[...new Set(selectedProductIds)].sort(),...(purpose==='selection'?{}:{purpose})});
 const existing=await query<{id:string;selection:unknown}>(`SELECT id,selection FROM video_download_batches WHERE workspace_id=$1 AND created_by=$2 AND request_key=$3`,[workspaceId,userId,requestKey]);
 if(existing?.rows[0]) {if(JSON.stringify(existing.rows[0].selection)!==JSON.stringify(JSON.parse(selection))) {
  const saved=existing.rows[0].selection as {sourceIds:string[];productIds:string[];purpose?:string};
  if(JSON.stringify([...saved.sourceIds].sort())!==JSON.stringify([...ids].sort())||JSON.stringify([...saved.productIds].sort())!==JSON.stringify([...new Set(selectedProductIds)].sort())||(saved.purpose??'selection')!==purpose)throw new HttpError(409,'DOWNLOAD_REQUEST_CONFLICT','同一请求不能更换素材或用途');
 } return existing.rows[0].id;}
 const imported=await catalogue();
 const contexts=selectedProductIds.length?await loadSelectionVideoContext(workspaceId,selectedProductIds):[];
 const sources: {source:Source;productId:string;mode:'direct'|'browser';reusableMaterialId?:string}[]=[];
 for(const id of ids){
  const known=imported.find(s=>s.id===id);
  let source:Source|undefined; let productId:string|undefined;
  const localReference=await query<Source>(`SELECT v.id,v.product_id AS "productId",v.title,a.id AS "assetId",
    COALESCE(v.metadata->>'originalSourceUrl',v.metadata->>'sourceUrl','') AS "sourceUrl"
    FROM video_materials v JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id
    WHERE v.workspace_id=$1 AND v.metadata->>'sharedMaterialId'=$2 AND v.metadata->>'storageReuse'='shared_reference'
      AND v.metadata->>'archivedAt' IS NULL AND a.status='ready' AND a.deleted_at IS NULL
      AND a.byte_size>0 AND a.mime_type LIKE 'video/%'`,[workspaceId,id]);
  const shared=await resolveSharedVideo(workspaceId,id);
  if(localReference?.rows[0]){
   source=localReference.rows[0];productId=source.productId;
   if(contexts.length&&!contexts.some(p=>p.productId===productId))productId=undefined;
  }else if(shared && shared.workspaceId!==workspaceId){
   const found=await query<Source>(
    `SELECT v.id, local.id AS "productId", v.title, v.creator_name AS "creatorName", v.source_platform AS platform,
      v.views, v.conversion_rate AS "conversionRate",
      CASE WHEN a.status='ready' AND a.deleted_at IS NULL AND a.mime_type LIKE 'video/%' THEN a.id END AS "assetId",
      COALESCE(v.metadata->>'originalSourceUrl',v.metadata->>'sourceUrl','') AS "sourceUrl"
     FROM video_materials v JOIN products original ON original.id=v.product_id AND original.workspace_id=v.workspace_id
     JOIN products local ON local.workspace_id=$1 AND local.status='active'
       AND local.external_platform=original.external_platform AND local.external_id=original.external_id
     LEFT JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id
     WHERE v.workspace_id=$2 AND v.id=$3`,[workspaceId,shared.workspaceId,shared.id]);
   if(found?.rows.length===1){source={...found.rows[0],sharedWorkspaceId:shared.workspaceId,sharedMaterialId:shared.id};productId=source.productId;}
   if(contexts.length&&!contexts.some(p=>p.productId===productId))productId=undefined;
  }else if(known){
   const identity=sourceIdentity(known.productId);
   const explicit=contexts.filter(p=>[p.externalId,p.sourceProductId,p.productUrl].some(v=>identity&&sourceIdentity(v)===identity));
   const sameTitle=contexts.filter(p=>!p.sourceProductId&&!p.productUrl&&p.allowTitleMatch&&p.title===known.productName&&p.categoryPath[0]===known.categoryPath?.split(/\s*(?:>|\/|→)\s*/u)[0]);
   const identities=new Set(imported.filter(s=>s.productName===known.productName).map(s=>sourceIdentity(s.productId)));
   const matches=explicit.length?explicit:identities.size===1?sameTitle:[];
   if(matches.length===1)productId=matches[0].productId;
   else if(!contexts.length){
    const found=await query<{id:string}>(     "SELECT id FROM products WHERE workspace_id=$1 AND status='active' AND (metadata->'rawCollection'->>'productId'=$2 OR metadata->>'productId'=$2 OR external_id=$2)",[workspaceId,identity]);
    if(found?.rows.length===1)productId=found.rows[0].id;
   }
   source={...known};
  }else if(/^[0-9a-f-]{36}$/i.test(id)){
   const found=await query<Source>(    `SELECT v.id,v.product_id AS "productId",v.title,v.creator_name AS "creatorName",v.source_platform AS platform,v.views,v.conversion_rate AS "conversionRate",CASE WHEN a.status='ready' AND a.deleted_at IS NULL AND a.byte_size>0 AND a.mime_type LIKE 'video/%' THEN a.id END AS "assetId",(v.metadata->>'collectionFormat'='buyin-csv-v1') AS "attachToSource",v.metadata->>'sourceVideoId' AS "videoId",COALESCE(v.metadata->>'originalSourceUrl',v.metadata->>'sourceUrl','') AS "sourceUrl" FROM video_materials v LEFT JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id WHERE v.workspace_id=$1 AND v.id=$2 AND v.metadata->>'archivedAt' IS NULL`,[workspaceId,id]);
   source=found?.rows[0]; productId=source?.productId;
   if(contexts.length&&!contexts.some(p=>p.productId===productId))productId=undefined;
  }
  if(!source||!productId)throw new HttpError(409,'DOWNLOAD_SOURCE_UNASSOCIATED','素材“'+(source?.title??id)+'”与当前商品没有唯一关联。'+(source? '原视频商品编号：'+(sourceIdentity(source.productId)??source.productId)+'。':'')+'请返回选品页选择原视频对应的商品，或改选编号一致的素材；同名但编号不同的商品不能自动绑定。');
  const active=await query("SELECT 1 FROM products WHERE workspace_id=$1 AND id=$2 AND status='active'",[workspaceId,productId]);
  if(!active?.rowCount)throw new HttpError(409,'DOWNLOAD_PRODUCT_UNAVAILABLE','关联商品不存在或已停用');
  let mode:'direct'|'browser';
  // Canonical Douyin pages require the authorized browser session. Do not send
  // them to the anonymous resolver because it causes avoidable login failures.
  const idOnlySource = source.attachToSource===true && !source.sourceUrl && /^\d{10,25}$/.test(source.videoId??'');
  const idOnlyArchive = idOnlySource && purpose==='preview-upload' && forcedMode==='direct';
  if(idOnlySource&&!idOnlyArchive&&!source.assetId)throw new HttpError(422,'DOWNLOAD_SOURCE_URL_INVALID','该视频尚未入库，请先导入已下载的原视频文件');
  try { mode=idOnlyArchive||source.assetId||classifyVideoUrl(source.sourceUrl)==='direct'?'direct':'browser'; }
  catch { throw new HttpError(422,'DOWNLOAD_SOURCE_URL_INVALID','该素材没有有效的视频地址，请更新原视频链接'); }
  const reusableMaterialId=['selection','bulk'].includes(purpose)&&source.assetId&&!source.sharedWorkspaceId?source.id:undefined;
  sources.push({source,productId,mode,reusableMaterialId});
 }
 if(sources.some(item=>!item.reusableMaterialId&&!(item.source.sharedWorkspaceId&&item.source.assetId&&['selection','bulk'].includes(purpose)))){
  if(!storage.isConfigured())throw new HttpError(503,'STORAGE_UNAVAILABLE','素材存储尚未配置');
  await verifyIngestEnvironment().catch((error: unknown)=>{
   if(error instanceof VideoToolError && error.code==='VIDEO_TOOL_TIMEOUT')throw new HttpError(503,'VIDEO_VALIDATOR_TIMEOUT','媒体工具检查超时，服务器可能繁忙；尚未创建下载任务，请稍后重试');
   if(error instanceof VideoToolError)throw new HttpError(503,'VIDEO_VALIDATOR_UNAVAILABLE',error.message+'（FFMPEG_PATH / FFPROBE_PATH）');
   throw new HttpError(503,'VIDEO_VALIDATOR_UNAVAILABLE','媒体工具自检失败，请联系管理员检查 FFmpeg/FFprobe 日志');
  });
 }
 return withTransaction(async client=>{
  if(['selection','bulk'].includes(purpose)){
   // Serialize creation and terminal-batch reactivation without deleting history.
   await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',['video-download:'+workspaceId+':'+userId]);
   const previous=await client.query('SELECT id,selection=$4::jsonb AS matches FROM video_download_batches WHERE workspace_id=$1 AND created_by=$2 AND request_key=$3',[workspaceId,userId,requestKey,selection]);
   if(previous.rows[0]){
    if(!previous.rows[0].matches)throw new HttpError(409,'DOWNLOAD_REQUEST_CONFLICT');
    return previous.rows[0].id as string;
   }
   await lockDownloadActivation(client,workspaceId,userId);
  }
  const inserted=await client.query(`INSERT INTO video_download_batches(workspace_id,created_by,request_key,selection) VALUES($1,$2,$3,$4::jsonb) ON CONFLICT(workspace_id,created_by,request_key) DO NOTHING RETURNING id`,[workspaceId,userId,requestKey,selection]);
  if(!inserted.rows[0]){
   const previous=await client.query(`SELECT id,selection=$4::jsonb AS matches FROM video_download_batches WHERE workspace_id=$1 AND created_by=$2 AND request_key=$3`,[workspaceId,userId,requestKey,selection]);
   if(!previous.rows[0]?.matches)throw new HttpError(409,'DOWNLOAD_REQUEST_CONFLICT');
   return previous.rows[0].id as string;
  }
  const batchId=inserted.rows[0].id as string;
  for(let i=0;i<sources.length;i++){
   const {source,productId,mode}=sources[i];
   let {reusableMaterialId}=sources[i];
   const initialMode=forcedMode??mode;
   if(source.sharedWorkspaceId&&source.assetId&&['selection','bulk'].includes(purpose)){
    reusableMaterialId=await associateSharedVideo(client,workspaceId,productId,source);
    source.storageReuse='shared_reference';
   }
   else if(reusableMaterialId){
    const ready=await client.query(`SELECT v.id,a.bucket,a.object_key AS "objectKey" FROM video_materials v JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id
     JOIN products p ON p.id=v.product_id AND p.workspace_id=v.workspace_id
     WHERE v.workspace_id=$1 AND v.id=$2 AND a.id=$3 AND p.status='active'
      AND v.metadata->>'archivedAt' IS NULL AND a.status='ready' AND a.deleted_at IS NULL
      AND a.byte_size>0 AND a.mime_type LIKE 'video/%' FOR SHARE OF v,a,p`,[workspaceId,reusableMaterialId,source.assetId]);
    if(!ready.rowCount)throw new HttpError(409,'DOWNLOAD_SOURCE_CHANGED','已入库素材状态已变化，请刷新后重新选择');
    if(!await storage.checkObject(ready.rows[0].bucket,ready.rows[0].objectKey).catch(error=>{throw storageOperationError(error);}))throw new HttpError(409,'MATERIAL_OBJECT_MISSING','视频文件已不存在，请重新下载或补传原视频');
    source.storageReuse='workspace_existing';
   }
   await client.query(`INSERT INTO video_download_jobs(batch_id,workspace_id,ordinal,source_id,source_url,source_metadata,product_id,mode,status,result_material_id) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10)`,[batchId,workspaceId,i,source.id,source.sourceUrl,JSON.stringify(source),productId,initialMode,reusableMaterialId?'succeeded':initialMode==='browser'?'awaiting_rpa':'queued',reusableMaterialId??null]);
  }
  await audit(client,workspaceId,userId,'video.download.create','video_download_batch',batchId,requestId);
  return batchId;
 });
}

export async function getDownloadBatch(workspaceId:string,userId:string,batchId:string){
 await refreshDownloadLifecycle(workspaceId,userId);
 const batch=await query<{id:string;selection:{sourceIds:string[];productIds:string[];pausedAt?:string};createdAt:string}>(`SELECT id,selection,created_at AS "createdAt" FROM video_download_batches WHERE workspace_id=$1 AND created_by=$2 AND id=$3`,[workspaceId,userId,batchId]);
 if(!batch?.rowCount)throw new HttpError(404,'DOWNLOAD_BATCH_NOT_FOUND');
 if((batch.rows[0].selection as {purpose?:string}).purpose==='buyin-auto-archive'){
  const admin=await query(`SELECT 1 FROM platform_administrators pa JOIN memberships m ON m.user_id=pa.user_id
   WHERE pa.user_id=$1 AND m.workspace_id=$2 AND m.status='active'`,[userId,workspaceId]);
  if(!admin?.rowCount)throw new HttpError(403,'FORBIDDEN');
 }
 // A crashed worker must not leave the UI believing a lease is still active.
 await query("UPDATE video_download_jobs SET status='failed',error_message='\u4e0b\u8f7d\u6267\u884c\u4e2d\u65ad\u6216\u8d85\u65f6\uff0c\u8bf7\u91cd\u8bd5',lease_token=NULL,lease_until=NULL,updated_at=now() WHERE workspace_id=$1 AND batch_id=$2 AND status IN ('downloading','uploading','verifying') AND lease_until<now()",[workspaceId,batchId]);
 const jobs=(await query<DownloadJob>(`SELECT ${fields} FROM video_download_jobs WHERE workspace_id=$1 AND batch_id=$2 ORDER BY ordinal`,[workspaceId,batchId]))?.rows??[];
 const worker=getVideoDownloadWorkerState();
 const rpa=(await query<{state:string;detail:string;online:boolean;lastHeartbeatAt:string|null}>(`SELECT state,detail,heartbeat_at>now()-interval '30 seconds' AS online,heartbeat_at AS "lastHeartbeatAt" FROM video_download_agents WHERE workspace_id=$1`,[workspaceId]))?.rows[0]
  ??{state:'offline',detail:'尚未启动专用浏览器下载服务。',online:false,lastHeartbeatAt:null};
 const batchPurpose=(await query<{purpose:string|null}>(`SELECT selection->>'purpose' AS purpose FROM video_download_batches WHERE workspace_id=$1 AND id=$2`,[workspaceId,batchId]))?.rows[0]?.purpose??'selection';
 return {id:batchId,workspaceId,purpose:batchPurpose,pausedAt:batch!.rows[0].selection.pausedAt??null,selection:batch!.rows[0].selection,createdAt:batch!.rows[0].createdAt,jobs:jobs.map(({leaseToken,sourceMetadata,objectKey,bucket,...job})=>({...job,preparationMethod:sourceMetadata.storageReuse??'download'})),ready:jobs.length>0&&jobs.every(j=>j.status==='succeeded'),agent:process.env.ENABLE_VIDEO_DOWNLOADS==='false'?{state:'disabled',detail:'后台下载服务已关闭，请补传原视频或使用视频直链。',online:false}:worker,browserAgent:rpa};
}

/** Explicit continuation reloads current source records, not historical asset snapshots. */
export async function resumeDownloadBatch(workspaceId:string,userId:string,batchId:string,options:{jobId?:string;allowPaused?:boolean;retryFailed?:boolean}={}){
 await withTransaction(async client=>{
  await lockDownloadActivation(client,workspaceId,userId,batchId);
  const batch=(await client.query("SELECT selection FROM video_download_batches WHERE id=$1",[batchId])).rows[0];
  if(batch.selection.pausedAt&&!options.allowPaused)throw new HttpError(409,'DOWNLOAD_BATCH_PAUSED','本批任务已暂停，请先继续本批任务，重新核对已有文件');
  const jobs=(await client.query<DownloadJob>('SELECT '+fields+
   " FROM video_download_jobs WHERE workspace_id=$1 AND batch_id=$2 AND ($3::uuid IS NULL OR id=$3) ORDER BY ordinal FOR UPDATE",[workspaceId,batchId,options.jobId??null])).rows;
  if(options.jobId&&jobs[0]?.status!=='failed')throw new HttpError(409,'DOWNLOAD_JOB_NOT_RETRYABLE','只能重试失败的下载任务');
  for(const job of jobs){
   if(job.status==='cancelled'||['downloading','uploading','verifying'].includes(job.status))continue;
   if(job.status==='failed'&&!options.retryFailed)continue;
   let materialId:string|undefined,storageReuse:Source['storageReuse'];
   const source={...job.sourceMetadata};
   if(!job.downloadUrl||job.status==='succeeded'){
    const local=await client.query<{id:string;bucket:string;objectKey:string}>(`SELECT v.id,a.bucket,a.object_key AS "objectKey"
     FROM video_materials v JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id
     JOIN products p ON p.id=v.product_id AND p.workspace_id=v.workspace_id AND p.status='active'
     WHERE v.workspace_id=$1 AND v.product_id=$2
       AND (v.id::text=$3 OR v.metadata->>'originalSourceId'=$3 OR v.metadata->>'sharedMaterialId'=$3 OR v.id::text=$4)
       AND v.metadata->>'archivedAt' IS NULL AND a.status='ready' AND a.deleted_at IS NULL
       AND a.byte_size>0 AND a.mime_type LIKE 'video/%'
       AND COALESCE(a.metadata->>'requiresIngest','false')<>'true'
       AND COALESCE(v.metadata->>'requiresIngest','false')<>'true'
     ORDER BY (v.id::text=$3) DESC,v.created_at DESC FOR SHARE OF v,a,p`,[workspaceId,job.productId,job.sourceId,job.materialId]);
    for(const candidate of local.rows){
     if(await storage.checkObject(candidate.bucket,candidate.objectKey).catch(error=>{throw storageOperationError(error);})){materialId=candidate.id;storageReuse='workspace_existing';break;}
    }
    if(!materialId){
     const shared=await resolveSharedVideo(workspaceId,source.sharedMaterialId??job.sourceId,client);
     if(shared&&shared.workspaceId!==workspaceId){
      const asset=await client.query<{id:string}>("SELECT asset_id AS id FROM video_materials WHERE workspace_id=$1 AND id=$2",[shared.workspaceId,shared.id]);
      if(asset.rows[0]?.id){
       Object.assign(source,{id:shared.id,assetId:asset.rows[0].id,sharedWorkspaceId:shared.workspaceId,sharedMaterialId:shared.id});
       try{
        materialId=await associateSharedVideo(client,workspaceId,job.productId,source);storageReuse='shared_reference';
       }catch(error){
        if(!(error instanceof HttpError)||error.code!=='SHARED_VIDEO_OBJECT_MISSING')throw error;
       }
      }
     }
    }
   }
   // Never pass an obsolete asset snapshot to readExistingSource after revalidation.
   delete source.assetId;delete source.sharedWorkspaceId;delete source.sharedMaterialId;delete source.storageReuse;
   if(storageReuse)source.storageReuse=storageReuse;
   const mode=job.downloadUrl||classifyVideoUrl(job.sourceUrl)==='direct'?'direct':'browser';
   await client.query(`UPDATE video_download_jobs SET status=$3,mode=$4,result_material_id=$5,source_metadata=$6::jsonb,
    error_message=NULL,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE workspace_id=$1 AND id=$2`,
    [workspaceId,job.id,materialId?'succeeded':mode==='browser'?'awaiting_rpa':'queued',mode,materialId??null,JSON.stringify(source)]);
  }
  await client.query("UPDATE video_download_batches SET selection=selection-'pausedAt'-'pauseReason',acknowledged_at=NULL WHERE id=$1",[batchId]);
 });
 return getDownloadBatch(workspaceId,userId,batchId);
}

/** Also upgrades old failed/queued public-source jobs when the user retries them. */
export async function completeSharedDownload(job:DownloadJob):Promise<boolean>{
 if(job.downloadUrl||!job.sourceMetadata.assetId||!job.sourceMetadata.sharedWorkspaceId)return false;
 return withTransaction(async client=>{
  const owned=await client.query(`SELECT b.selection->>'purpose' AS purpose FROM video_download_jobs j
   JOIN video_download_batches b ON b.id=j.batch_id AND b.workspace_id=j.workspace_id
   WHERE j.id=$1 AND j.workspace_id=$2 AND j.lease_token=$3 AND j.lease_until>now()
     AND j.status='downloading' FOR UPDATE OF j`,[job.id,job.workspaceId,job.leaseToken]);
  if(!owned.rowCount)throw new HttpError(409,'DOWNLOAD_LEASE_INVALID');
  if(!['selection','bulk'].includes(owned.rows[0].purpose??'selection'))return false;
  const materialId=await associateSharedVideo(client,job.workspaceId,job.productId,job.sourceMetadata);
  await client.query(`UPDATE video_download_jobs SET status='succeeded',result_material_id=$2,
    source_metadata=source_metadata || '{"storageReuse":"shared_reference"}'::jsonb,
    lease_token=NULL,lease_until=NULL,error_message=NULL,updated_at=now() WHERE id=$1`,[job.id,materialId]);
  const actor=await client.query('SELECT created_by FROM video_download_batches WHERE id=$1',[job.batchId]);
  await audit(client,job.workspaceId,actor.rows[0].created_by,'video.reference.complete','video_material',materialId,job.id);
  return true;
 });
}

export async function claimDownloadJob(mode:'direct'|'browser'|'resolve',workspaceId?:string):Promise<DownloadJob|undefined>{
 return withTransaction(async client=>{
  await pauseStalledDownloads(client,workspaceId);
  // Expired workers never retain ownership. Their old callbacks are rejected by lease token.
  await client.query("UPDATE video_download_jobs SET status='failed',error_message='下载执行中断或超时，请重试',lease_token=NULL,lease_until=NULL,updated_at=now() WHERE status IN ('downloading','uploading','verifying') AND lease_until<now() AND ($1::uuid IS NULL OR workspace_id=$1) AND NOT EXISTS (SELECT 1 FROM video_download_batches b WHERE b.id=video_download_jobs.batch_id AND b.selection->>'purpose'='buyin-auto-archive')",[workspaceId??null]);
  // Manual preview uploads must not race the background downloader for the same job.
  const batch=await client.query<{id:string}>(`SELECT b.id FROM video_download_batches b WHERE
   ($3::uuid IS NULL OR b.workspace_id=$3) AND b.selection->>'pausedAt' IS NULL
   AND COALESCE(b.selection->>'purpose','selection')<>'preview-upload'
   AND COALESCE(b.selection->>'purpose','selection')<>'buyin-auto-archive'
   AND EXISTS (SELECT 1 FROM video_download_jobs j WHERE j.batch_id=b.id AND j.mode=$1 AND j.status=$2)
   ORDER BY b.created_at,b.id FOR UPDATE OF b SKIP LOCKED LIMIT 1`,[mode,mode==='browser'?'awaiting_rpa':'queued',workspaceId??null]);
  if(!batch.rows[0])return;
  const found=await client.query<DownloadJob>('SELECT '+fields+" FROM video_download_jobs WHERE batch_id=$1 AND mode=$2 AND status=$3 ORDER BY ordinal FOR UPDATE SKIP LOCKED LIMIT 1",[batch.rows[0].id,mode,mode==='browser'?'awaiting_rpa':'queued']);
  const job=found.rows[0]; if(!job)return;
  const token=randomUUID();
  await client.query("UPDATE video_download_jobs SET status='downloading',attempts=attempts+1,lease_token=$2,lease_until=now()+interval '10 minutes',error_message=NULL,updated_at=now() WHERE id=$1",[job.id,token]);
  return {...job,leaseToken:token,status:'downloading',attempts:job.attempts+1};
 });
}
export async function failDownloadJob(jobId:string,token:string,message:string,retainLease=false){
 await query("UPDATE video_download_jobs SET status='failed',error_message=$3,lease_token=CASE WHEN $4 THEN lease_token ELSE NULL END,lease_until=CASE WHEN $4 THEN lease_until ELSE NULL END,updated_at=now() WHERE id=$1 AND lease_token=$2 AND status IN ('downloading','uploading','verifying')",[jobId,token,message.slice(0,1000),retainLease]);
}

export type ArchiveIngestStage = 'source' | 'job' | 'media' | 'poster' | 'storage-existing' | 'storage-bucket'
 | 'storage-video-put' | 'storage-poster-put' | 'storage-poster-head' | 'storage-video-head' | 'storage-video-read' | 'bind';

/** All download methods and manual uploads share the same ingestion boundary. */
export async function ingestDownloadBuffer(job:DownloadJob,buffer:Buffer,attachToSource=false,storageTimeoutMs=120_000,
 onStage?:(stage:ArchiveIngestStage)=>void){
 onStage?.('job');
 const token=job.leaseToken; if(!token)throw new HttpError(409,'DOWNLOAD_LEASE_INVALID');
 const owned=await query("UPDATE video_download_jobs SET status='verifying',updated_at=now() WHERE id=$1 AND lease_token=$2 AND lease_until>now() AND status IN ('downloading','uploading') RETURNING id",[job.id,token]);
 if(!owned?.rowCount)throw new HttpError(409,'DOWNLOAD_LEASE_INVALID','任务已结束或已由其他执行器接管');
 let published:{bucket:string;objectKey:string}|undefined;
 let publishedPoster:{bucket:string;objectKey:string}|undefined;
 try{
  onStage?.('media');
  const media=await inspectVideoFile(buffer);
   const collected=await query<{coverUrl:string}>(`SELECT metadata->>'coverUrl' AS "coverUrl" FROM video_materials WHERE workspace_id=$1 AND id::text=$2`,[job.workspaceId,job.sourceId]);
   onStage?.('poster');
   const poster=await extractVideoPoster(media.buffer,collected?.rows[0]?.coverUrl);
   const productPrefix=job.workspaceId+'/products/'+job.productId+'/videos';
   const key=productPrefix+'/'+job.id+'-'+token+'.mp4';
   const posterKey=productPrefix+'/'+job.id+'-'+token+'.jpg';
   onStage?.('job');
   const stillOwned=await query(`SELECT 1 FROM video_download_jobs WHERE id=$1 AND lease_token=$2 AND lease_until>now() AND status='verifying'`,[job.id,token]);
  if(!stillOwned?.rowCount)throw new HttpError(409,'DOWNLOAD_LEASE_INVALID');
  await withRequestDeadline(storageTimeoutMs, async signal=>{
    onStage?.('storage-bucket');
    await storage.ensureBucket(undefined,signal);
   signal.throwIfAborted();
   published={bucket:storage.defaultBucket,objectKey:key};
    onStage?.('storage-video-put');
    const videoReceipt=await storage.putObject({objectKey:key,body:media.buffer,mimeType:media.mimeType,signal});
   signal.throwIfAborted();
   published=videoReceipt;
   publishedPoster={bucket:storage.defaultBucket,objectKey:posterKey};
    onStage?.('storage-poster-put');
    const posterReceipt=await storage.putObject({objectKey:posterKey,body:poster.buffer,mimeType:poster.mimeType,signal});
   signal.throwIfAborted();
   publishedPoster=posterReceipt;
    onStage?.('storage-poster-head');
    if(!await (onStage ? storage.checkObject(publishedPoster.bucket,publishedPoster.objectKey,signal)
     : storage.headObject(publishedPoster.bucket,publishedPoster.objectKey,signal)))throw new Error('封面上传后无法读取');
   signal.throwIfAborted();
    onStage?.('storage-video-head');
    if(!await (onStage ? storage.checkObject(published.bucket,published.objectKey,signal)
     : storage.headObject(published.bucket,published.objectKey,signal)))throw new Error('文件上传后无法读取');
   signal.throwIfAborted();
    onStage?.('storage-video-read');
    const stored=await storage.readObject(published.bucket,published.objectKey,MAX_VIDEO_BYTES,signal);
   signal.throwIfAborted();
   const {createHash}=await import('node:crypto');
   if(createHash('sha256').update(stored).digest('hex')!==media.checksum)throw new Error('视频上传校验和不一致，请重试');
  });
   onStage?.('bind');
   return await withTransaction(async client=>{
   const current=await client.query(`SELECT 1 FROM video_download_jobs WHERE id=$1 AND lease_token=$2 AND lease_until>now() AND status='verifying' FOR UPDATE`,[job.id,token]);
   if(!current.rowCount)throw new HttpError(409,'DOWNLOAD_LEASE_INVALID');
    const product=await client.query<{title:string}>("SELECT title FROM products WHERE workspace_id=$1 AND id=$2 AND status='active' FOR SHARE",[job.workspaceId,job.productId]);
    if(!product.rowCount)throw new Error('关联商品已停用，任务无法完成');
    const coverAssetId=randomUUID();
     const metadata={coverAssetId,coverSource:poster.source,...job.sourceMetadata,requiresIngest:false,source:'video-download',originalSourceId:job.sourceId,...(job.sourceUrl?{originalSourceUrl:job.sourceUrl}:{}),downloadJobId:job.id,downloadMethod:job.status==='uploading'?'manual':job.mode,downloadStatus:'downloaded',mediaValidated:true,checksum:media.checksum,productArchive:{productId:job.productId,productName:product.rows[0].title,objectPrefix:productPrefix}};
   const asset=await client.query(`INSERT INTO assets(workspace_id,storage_provider,bucket,object_key,asset_type,mime_type,byte_size,checksum,width,height,duration_seconds,status,metadata) VALUES($1,$2,$3,$4,'video','video/mp4',$5,$6,$7,$8,$9,'ready',$10::jsonb) RETURNING id`,[job.workspaceId,storage.storageProvider,published!.bucket,key,media.byteSize,media.checksum,media.width,media.height,media.durationSeconds,JSON.stringify(metadata)]);
   await client.query(`INSERT INTO assets(id,workspace_id,storage_provider,bucket,object_key,asset_type,mime_type,byte_size,checksum,width,height,status,source_asset_id,metadata) VALUES($1,$2,$3,$4,$5,'thumbnail','image/jpeg',$6,$7,$8,$9,'ready',$10,$11::jsonb)`,[coverAssetId,job.workspaceId,storage.storageProvider,publishedPoster!.bucket,posterKey,poster.byteSize,poster.checksum,poster.width,poster.height,asset.rows[0].id,JSON.stringify({kind:'video-poster',coverSource:poster.source})]);
   const source=job.sourceMetadata;
   const shouldAttachToSource=attachToSource||source.attachToSource===true;
   // Bulk archives enrich the collected row instead of duplicating its metrics/card.
   const material=shouldAttachToSource
    ? await client.query(`UPDATE video_materials SET asset_id=$4,metadata=metadata || $5::jsonb,updated_at=now()
       WHERE workspace_id=$1 AND id::text=$2 AND product_id=$3 AND metadata->>'archivedAt' IS NULL
         AND metadata->>'collectionFormat'='buyin-csv-v1' RETURNING id`,
       [job.workspaceId,job.sourceId,job.productId,asset.rows[0].id,JSON.stringify({mediaValidated:true,downloadStatus:'downloaded',checksum:media.checksum,downloadJobId:job.id,...(job.sourceUrl?{originalSourceUrl:job.sourceUrl}:{}),productArchive:metadata.productArchive,coverAssetId,coverSource:poster.source})])
    : await client.query(`INSERT INTO video_materials(workspace_id,asset_id,product_id,title,source_platform,creator_name,views,conversion_rate,duration_seconds,metadata) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb) RETURNING id`,[job.workspaceId,asset.rows[0].id,job.productId,source.title,source.platform??null,source.creatorName??null,source.views??0,source.conversionRate??0,Math.round(media.durationSeconds),JSON.stringify(metadata)]);
     if(!material.rowCount)throw new HttpError(409,'ARCHIVE_SOURCE_CHANGED','采集视频已移除或商品关联已变化，未覆盖原数据');
     await syncMaterialResource(client,job.workspaceId,job.sourceId,asset.rows[0].id);
     await recordVideoFingerprint(client,job.workspaceId,asset.rows[0].id,media.buffer);
   await client.query("UPDATE video_download_jobs SET status='succeeded',result_material_id=$3,lease_token=NULL,lease_until=NULL,error_message=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2",[job.id,token,material.rows[0].id]);
   const actor=await client.query(`SELECT created_by FROM video_download_batches WHERE id=$1`,[job.batchId]);
   await audit(client,job.workspaceId,actor.rows[0].created_by,'video.download.complete','video_material',material.rows[0].id,job.id);
   return material.rows[0].id as string;
  });
 }catch(error){
  await Promise.all([published,publishedPoster].map(object=>object
   ? withRequestDeadline(5_000,signal=>storage.deleteObject(object.bucket,object.objectKey,signal)).catch(()=>false)
   : Promise.resolve(false)));
  const failure=error instanceof RequestTimeoutError?new Error(`对象存储上传或校验超时（${storageTimeoutMs}ms）`,{cause:error}):error;
  await failDownloadJob(job.id,token,failure instanceof Error?failure.message:'下载文件校验失败',job.sourceMetadata.autoArchive===true);throw failure;
 }
}

/** Operator-only local bridge; all bytes still pass through the regular ingest boundary. */
export async function importArchivedSourceVideo(workspaceId:string,userId:string,sourceId:string,buffer:Buffer,storageTimeoutMs=120_000,
 onStage?:(stage:ArchiveIngestStage)=>void){
 onStage?.('source');
 return withTransaction(async client=>{
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`video-archive:${workspaceId}:${sourceId}`]);
  const actor=await client.query('SELECT 1 FROM memberships WHERE workspace_id=$1 AND user_id=$2 AND role=ANY($3::text[])',[workspaceId,userId,writerRoles]);
  if(!actor.rowCount)throw new HttpError(403,'FORBIDDEN','归档入库操作人必须拥有当前工作空间的写入权限');
  const source=await client.query<{productId:string}>(`SELECT product_id AS "productId" FROM video_materials
   WHERE workspace_id=$1 AND id::text=$2 AND metadata->>'collectionFormat'='buyin-csv-v1' AND metadata->>'archivedAt' IS NULL`,[workspaceId,sourceId]);
  if(!source.rows[0])throw new HttpError(404,'ARCHIVE_SOURCE_NOT_FOUND','当前工作空间中没有对应的百应采集视频');
  const existing=await client.query<{id:string;assetId:string;bucket:string;objectKey:string}>(`SELECT v.id,v.asset_id AS "assetId",a.bucket,a.object_key AS "objectKey"
   FROM video_materials v JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id
   WHERE v.workspace_id=$1 AND v.id::text=$2 AND a.status='ready' AND a.deleted_at IS NULL AND a.byte_size>0 AND a.mime_type LIKE 'video/%'`,[workspaceId,sourceId]);
  const ready=existing.rows[0];
   if(ready)onStage?.('storage-existing');
   if(ready&&await withRequestDeadline(storageTimeoutMs,signal=>storage.checkObject(ready.bucket,ready.objectKey,signal))){
    await ensureArchivedVideoPoster(workspaceId,sourceId,ready.assetId,buffer,storageTimeoutMs,onStage);
    return {materialId:ready.id,assetId:ready.assetId,reused:true};
   }
   onStage?.('job');
   const batchId=await createDownloadBatch(workspaceId,userId,randomUUID(),[sourceId],[source.rows[0].productId],'archive-import','preview-upload','direct');
  const token=randomUUID();
  const claimed=await query<DownloadJob>(`UPDATE video_download_jobs SET status='uploading',attempts=attempts+1,lease_token=$2,
   lease_until=now()+interval '15 minutes',updated_at=now() WHERE batch_id=$1 AND status='queued' RETURNING ${fields}`,[batchId,token]);
  const job=claimed?.rows[0];
  if(!job)throw new HttpError(409,'DOWNLOAD_JOB_BUSY');
  try{
    const materialId=await ingestDownloadBuffer(job,buffer,true,storageTimeoutMs,onStage);
   const asset=await query<{assetId:string}>('SELECT asset_id AS "assetId" FROM video_materials WHERE workspace_id=$1 AND id=$2',[workspaceId,materialId]);
   return {materialId,assetId:asset!.rows[0].assetId,reused:false};
  }finally{
   await query('UPDATE video_download_batches SET acknowledged_at=now() WHERE id=$1',[batchId]);
  }
 });
}
export async function readExistingSource(job:DownloadJob){
 if(job.sourceMetadata.sharedWorkspaceId){
  const shared=await resolveSharedVideo(job.workspaceId,job.sourceMetadata.sharedMaterialId??job.sourceId);
  if(!shared||shared.workspaceId!==job.sourceMetadata.sharedWorkspaceId)throw new Error('公共素材已下架或停止共享');
  const asset=(await query<{bucket:string;objectKey:string}>(
   `SELECT a.bucket,a.object_key AS "objectKey" FROM video_materials v
    JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id
    JOIN products original ON original.id=v.product_id AND original.workspace_id=v.workspace_id
    JOIN products local ON local.workspace_id=$1 AND local.id=$2 AND local.status='active'
      AND local.external_platform=original.external_platform AND local.external_id=original.external_id
    WHERE v.workspace_id=$3 AND v.id=$4 AND a.id=$5 AND a.deleted_at IS NULL AND a.status='ready'
      AND a.mime_type LIKE 'video/%'`,[job.workspaceId,job.productId,shared.workspaceId,shared.id,job.sourceMetadata.assetId]))?.rows[0];
  if(!asset)throw new Error('公共素材文件不存在或未获授权');
  return storage.readObject(asset.bucket,asset.objectKey,MAX_VIDEO_BYTES);
 }
 const asset=(await query<{bucket:string;objectKey:string}>(`SELECT bucket,object_key AS "objectKey" FROM assets WHERE workspace_id=$1 AND id=$2 AND deleted_at IS NULL AND status='ready'`,[job.workspaceId,job.sourceMetadata.assetId]))?.rows[0];
 if(!asset)throw new Error('原素材文件不存在');
 return storage.readObject(asset.bucket,asset.objectKey,MAX_VIDEO_BYTES);
}
export async function prepareManualUpload(workspaceId:string,userId:string,batchId:string,jobId:string){
 await getDownloadBatch(workspaceId,userId,batchId);
 const token=randomUUID(); const key=workspaceId+'/download-uploads/'+jobId+'/'+token+'.mp4';
 const signed=await storage.createUploadUrl({workspaceId,assetType:'video',mimeType:'video/mp4',objectKey:key,expiresInSeconds:900});
 const updated=await withDownloadActivation(workspaceId,userId,batchId,client=>client.query("UPDATE video_download_jobs SET status='uploading',attempts=attempts+1,lease_token=$4,lease_until=now()+interval '15 minutes',object_key=$5,bucket=$6,error_message=NULL,updated_at=now() WHERE workspace_id=$1 AND batch_id=$2 AND id=$3 AND status IN ('failed','queued','awaiting_rpa') RETURNING id",[workspaceId,batchId,jobId,token,key,signed.bucket]));
 if(!updated?.rowCount)throw new HttpError(409,'DOWNLOAD_JOB_BUSY','该素材正在处理中或已经完成');
 return {...signed,token};
}
export async function reuseOriginalVideo(workspaceId: string, userId: string, batchId: string, jobId: string, resourceId: string, requestId: string) {
 await getDownloadBatch(workspaceId, userId, batchId);
 return withDownloadActivation(workspaceId, userId, batchId, async client => {
  const job = (await client.query<DownloadJob>('SELECT '+fields+' FROM video_download_jobs WHERE workspace_id=$1 AND batch_id=$2 AND id=$3 FOR UPDATE', [workspaceId, batchId, jobId])).rows[0];
  if (!job) throw new HttpError(404, 'DOWNLOAD_JOB_NOT_FOUND');
  const prior = job.sourceMetadata as Source & { reusedResourceId?: string };
  if (job.status === 'succeeded' && prior.reusedResourceId === resourceId) return job.materialId;
  if (!['queued', 'failed', 'awaiting_rpa'].includes(job.status)) throw new HttpError(409, 'DOWNLOAD_JOB_BUSY', '该素材正在处理中或已经完成');
  const { resource, asset, media } = await resolveResourceAsset(client, workspaceId, userId, resourceId, 'original-video');
  if (!media) throw new HttpError(422, 'RESOURCE_TYPE_INVALID');
  const product = await client.query<{ title: string }>("SELECT title FROM products WHERE workspace_id=$1 AND id=$2 AND status='active' FOR SHARE", [workspaceId, job.productId]);
  if (!product.rowCount) throw new HttpError(409, 'DOWNLOAD_SOURCE_CHANGED', '关联商品已停用，请刷新');
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`video-original:${workspaceId}:${job.sourceId}`]);
  const source = job.sourceMetadata;
  const coverAssetId = (await client.query<{ id: string }>(`SELECT id FROM assets WHERE workspace_id=$1 AND source_asset_id=$2
    AND asset_type='thumbnail' AND status='ready' AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1`, [workspaceId, asset.id])).rows[0]?.id;
  const metadata = { ...source, requiresIngest: false, mediaValidated: true, source: 'resource-reuse', originalSourceId: job.sourceId,
    originalSourceUrl: job.sourceUrl, downloadJobId: job.id, downloadMethod: 'resource-center', downloadStatus: 'downloaded',
    reusedResourceId: resource.id, originalConfirmed: true, usageRightsConfirmed: true, confirmedBy: userId, checksum: media.checksum,
    ...(coverAssetId ? { coverAssetId } : {}) };
  let materialId: string;
  if (source.attachToSource) {
    const original = (await client.query<{ id: string; assetId: string | null; ready: boolean }>(`SELECT v.id,v.asset_id AS "assetId",a.status='ready' AND a.deleted_at IS NULL AS ready
      FROM video_materials v LEFT JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id
      WHERE v.workspace_id=$1 AND v.id::text=$2 AND v.product_id=$3 AND v.metadata->>'archivedAt' IS NULL
        AND v.metadata->>'collectionFormat'='buyin-csv-v1' FOR UPDATE OF v`, [workspaceId, job.sourceId, job.productId])).rows[0];
    if (!original) throw new HttpError(409, 'ARCHIVE_SOURCE_CHANGED', '原素材或商品关联已变化');
    if (original.assetId && original.assetId !== asset.id && original.ready) throw new HttpError(409, 'DOWNLOAD_SOURCE_CHANGED', '原素材已绑定其他文件，请刷新核对');
    await client.query('UPDATE video_materials SET asset_id=$3,duration_seconds=$4,metadata=metadata || $5::jsonb,updated_at=now() WHERE workspace_id=$1 AND id=$2',
      [workspaceId, original.id, asset.id, Math.round(media.durationSeconds), JSON.stringify(metadata)]);
    materialId = original.id;
  } else {
    const existing = (await client.query<{ id: string; assetId: string }>(`SELECT id,asset_id AS "assetId" FROM video_materials WHERE workspace_id=$1 AND product_id=$2
      AND metadata->>'originalSourceId'=$3 AND metadata->>'archivedAt' IS NULL ORDER BY created_at DESC LIMIT 1 FOR UPDATE`, [workspaceId, job.productId, job.sourceId])).rows[0];
    if (existing && existing.assetId !== asset.id) throw new HttpError(409, 'DOWNLOAD_SOURCE_CHANGED', '该原视频已完成入库，请刷新核对');
    materialId = existing?.id ?? (await client.query<{ id: string }>(`INSERT INTO video_materials(workspace_id,asset_id,product_id,title,source_platform,creator_name,views,conversion_rate,duration_seconds,metadata)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb) RETURNING id`, [workspaceId, asset.id, job.productId, source.title, source.platform ?? null,
      source.creatorName ?? null, source.views ?? 0, source.conversionRate ?? 0, Math.round(media.durationSeconds), JSON.stringify(metadata)])).rows[0].id;
  }
  await syncMaterialResource(client, workspaceId, job.sourceId, asset.id, true);
  await client.query(`UPDATE video_download_jobs SET status='succeeded',result_material_id=$4,source_metadata=source_metadata || $5::jsonb,
    lease_token=NULL,lease_until=NULL,error_message=NULL,updated_at=now() WHERE workspace_id=$1 AND batch_id=$2 AND id=$3`,
    [workspaceId, batchId, jobId, materialId, JSON.stringify({ reusedResourceId: resourceId, storageReuse: 'workspace_existing' })]);
  await audit(client, workspaceId, userId, 'video.original.reuse', 'video_material', materialId, requestId);
  return materialId;
 });
}
export async function completeManualUpload(workspaceId:string,userId:string,batchId:string,jobId:string,token:string){
 await getDownloadBatch(workspaceId,userId,batchId);
 const job=(await query<DownloadJob>('SELECT '+fields+" FROM video_download_jobs WHERE workspace_id=$1 AND batch_id=$2 AND id=$3",[workspaceId,batchId,jobId]))?.rows[0];
 if(job?.status==='succeeded')return job.materialId;
 if(!job||job.leaseToken!==token||job.status!=='uploading'||!job.bucket||!job.objectKey)throw new HttpError(409,'DOWNLOAD_LEASE_INVALID');
 try{
  const data=await storage.readObject(job.bucket,job.objectKey,MAX_VIDEO_BYTES);
  return await ingestDownloadBuffer(job,data);
 }catch(error){await failDownloadJob(jobId,token,error instanceof Error?error.message:'文件读取失败');throw new HttpError(422,'VIDEO_FILE_INVALID',error instanceof Error?error.message:'文件校验失败');}
 finally{await storage.deleteObject(job.bucket,job.objectKey);}
}

/** Backfill missing posters without reuploading existing videos. */
async function ensureArchivedVideoPoster(workspaceId:string,sourceId:string,assetId:string,buffer:Buffer,storageTimeoutMs=120_000,
 onStage?:(stage:ArchiveIngestStage)=>void){
 let published:{bucket:string;objectKey:string}|undefined;
 try {
  await withTransaction(async client=>{
   const material=await client.query<{metadata:Record<string,unknown>}>(`SELECT metadata FROM video_materials WHERE workspace_id=$1 AND id::text=$2 AND asset_id=$3 FOR UPDATE`,[workspaceId,sourceId,assetId]);
   if(!material.rows[0])throw new Error('待补封面的素材已变化');
   const metadata=material.rows[0].metadata;
   const existing=typeof metadata.coverAssetId==='string'?await client.query<{bucket:string;objectKey:string}>(`SELECT bucket,object_key AS "objectKey" FROM assets WHERE workspace_id=$1 AND id::text=$2 AND source_asset_id=$3 AND status='ready' AND deleted_at IS NULL AND mime_type LIKE 'image/%'`,[workspaceId,metadata.coverAssetId,assetId]):undefined;
   const cover=existing?.rows[0];
   if(cover&&await withRequestDeadline(storageTimeoutMs,signal=>storage.headObject(cover.bucket,cover.objectKey,signal)))return;
   onStage?.('poster');
   const poster=await extractVideoPoster(buffer,typeof metadata.coverUrl==='string'?metadata.coverUrl:undefined);
   const video=await client.query<{objectKey:string}>(`SELECT object_key AS "objectKey" FROM assets WHERE workspace_id=$1 AND id=$2`,[workspaceId,assetId]);
   const key=video.rows[0].objectKey.replace(/\.[^/.]+$/,'')+'-poster-'+randomUUID()+'.jpg';
   await withRequestDeadline(storageTimeoutMs,async signal=>{
    onStage?.('storage-poster-put');
    published={bucket:storage.defaultBucket,objectKey:key};
    const receipt=await storage.putObject({objectKey:key,body:poster.buffer,mimeType:poster.mimeType,signal});
    signal.throwIfAborted();
    published=receipt;
    onStage?.('storage-poster-head');
    if(!await (onStage ? storage.checkObject(published.bucket,published.objectKey,signal)
     : storage.headObject(published.bucket,published.objectKey,signal)))throw new Error('封面上传后无法读取');
    signal.throwIfAborted();
   });
   onStage?.('bind');
   const asset=await client.query<{id:string}>(`INSERT INTO assets(workspace_id,storage_provider,bucket,object_key,asset_type,mime_type,byte_size,checksum,width,height,status,source_asset_id,metadata) VALUES($1,$2,$3,$4,'thumbnail','image/jpeg',$5,$6,$7,$8,'ready',$9,$10::jsonb) RETURNING id`,[workspaceId,storage.storageProvider,published!.bucket,key,poster.byteSize,poster.checksum,poster.width,poster.height,assetId,JSON.stringify({kind:'video-poster',coverSource:poster.source})]);
   await client.query(`UPDATE video_materials SET metadata=metadata || $3::jsonb,updated_at=now() WHERE workspace_id=$1 AND id::text=$2`,[workspaceId,sourceId,JSON.stringify({coverAssetId:asset.rows[0].id,coverSource:poster.source})]);
  });
 }catch(error){
  if(published)await withRequestDeadline(5_000,signal=>storage.deleteObject(published!.bucket,published!.objectKey,signal)).catch(()=>false);
  throw error;
 }
}
