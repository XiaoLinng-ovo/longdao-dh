import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {verifyOriginalScene} from '../infrastructure/original-renderer.js';
import {createHash} from 'node:crypto';
import {query,withTransaction} from '../infrastructure/postgres.js';
import {getObjectStorage} from '../infrastructure/storage.js';
import {generateOriginalClip,type VideoConfig} from '../infrastructure/ai-providers/video.js';
import {originalClipSeconds,type OriginalShot,type ProductBrief} from '../infrastructure/original-plan.js';
import {exactVideoClipSeconds} from '../infrastructure/ai-providers/video-duration.js';

export async function originalShot(input:{workspaceId:string;taskId:string;variantIndex:number;shot:OriginalShot;brief:ProductBrief;reference:Buffer;config:VideoConfig;onProgress:()=>Promise<void>;onProviderProgress?:(value:number|null)=>Promise<void>}) {
  const {workspaceId,taskId,variantIndex,shot}=input;
  const legacyHash=createHash('sha256').update(JSON.stringify({shot,brief:input.brief,model:input.config.model,configId:input.config.configId,size:input.config.size})).digest('hex');
  const requestedSeconds=originalClipSeconds(shot.durationSeconds);
  const hash=createHash('sha256').update(JSON.stringify({legacyHash,durationPolicy:'exact-v1',requestedSeconds})).digest('hex');
  const inserted=await query(`INSERT INTO fission_original_shots(workspace_id,task_id,variant_index,shot_index,plan_hash) VALUES($1,$2,$3,$4,$5) ON CONFLICT(task_id,variant_index,shot_index) DO NOTHING RETURNING id`,[workspaceId,taskId,variantIndex,shot.index,hash]);
  const state=(await query<{planHash:string;providerJobId:string|null;assetId:string|null}>(`SELECT plan_hash AS "planHash",provider_job_id AS "providerJobId",asset_id AS "assetId" FROM fission_original_shots WHERE workspace_id=$1 AND task_id=$2 AND variant_index=$3 AND shot_index=$4`,[workspaceId,taskId,variantIndex,shot.index]))?.rows[0];
  if(!state||(state.planHash!==hash&&state.planHash!==legacyHash))throw new Error('已提交镜头与当前脚本或模型不一致，请创建新任务');
  // Existing paid jobs keep their original request duration; new jobs never round up.
  const legacy=state.planHash===legacyHash;
  const clipSeconds=legacy?(requestedSeconds<=4?4:requestedSeconds<=8?8:12):exactVideoClipSeconds(requestedSeconds,input.config.model);
  const storage=getObjectStorage();
  if(state.assetId){const a=(await query<{bucket:string;objectKey:string}>(`SELECT bucket,object_key AS "objectKey" FROM assets WHERE id=$1 AND workspace_id=$2 AND status='ready' AND deleted_at IS NULL`,[state.assetId,workspaceId]))?.rows[0];if(!a)throw new Error('已生成镜头已被移除，请创建新任务');return{bytes:await storage.readObject(a.bucket,a.objectKey,100*1024*1024),providerJobId:state.providerJobId!,generatedAssetId:state.assetId,generatedSeconds:clipSeconds};}
  if(!inserted?.rowCount&&!state.providerJobId)throw new Error('上次镜头提交结果不明确，为避免重复付费，请检查服务商任务后创建新任务');
  const prompt=JSON.stringify({instruction:'Create a NEW product advertising shot. Preserve the exact product identity from the product reference image. No subtitles, text overlays, logos added, dialogue or voiceover. Do not recreate another creator or existing reference footage.',product:{name:input.brief.name,appearance:input.brief.appearance,facts:shot.factIds.map(i=>input.brief.facts[i-1]),prohibitedClaims:input.brief.prohibitedClaims},scene:shot.videoPrompt,visual:shot.visual});
  const clip=await generateOriginalClip({config:input.config,prompt,reference:input.reference,seconds:clipSeconds,existingJobId:state.providerJobId??undefined,onProgress:input.onProgress,onProviderProgress:input.onProviderProgress,onSubmitted:async id=>{await query(`UPDATE fission_original_shots SET provider_job_id=$5,updated_at=now() WHERE workspace_id=$1 AND task_id=$2 AND variant_index=$3 AND shot_index=$4`,[workspaceId,taskId,variantIndex,shot.index,id]);}});
  const directory = await mkdtemp(join(tmpdir(), 'longdao-shot-check-'));
  try {
    const path = join(directory, 'scene.mp4');
    await writeFile(path, clip.bytes);
    await verifyOriginalScene(path, clipSeconds);
  } finally { await rm(directory, { recursive: true, force: true }); }
  await input.onProgress();
  const key=`${workspaceId}/original-shots/${taskId}/${variantIndex}-${shot.index}.mp4`;
  const uploaded=await storage.putObject({objectKey:key,body:clip.bytes,mimeType:'video/mp4'});
  const assetId=await withTransaction(async c=>{
    const r=await c.query<{id:string}>(`INSERT INTO assets(workspace_id,storage_provider,bucket,object_key,asset_type,mime_type,byte_size,status,metadata) VALUES($1,$2,$3,$4,'video','video/mp4',$5,'ready',$6::jsonb) RETURNING id`,[workspaceId,storage.storageProvider,uploaded.bucket,key,clip.bytes.length,JSON.stringify({kind:'ai-original-shot',generationTaskId:taskId,variantIndex,shotIndex:shot.index,providerJobId:clip.providerJobId,planHash:state.planHash,model:input.config.model,requestedSeconds:clipSeconds,durationPolicy:legacy?'legacy-rounded':'exact-v1',referenceImageAssetIds:input.brief.imageAssetIds})]);
    await c.query(`UPDATE fission_original_shots SET asset_id=$5,updated_at=now() WHERE workspace_id=$1 AND task_id=$2 AND variant_index=$3 AND shot_index=$4`,[workspaceId,taskId,variantIndex,shot.index,r.rows[0].id]);return r.rows[0].id;
  });
  return{...clip,generatedAssetId:assetId,generatedSeconds:clipSeconds};
}
