import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { adminVideoDurations, ordinaryVideoDuration } from './video-trial.js';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { workspaceUser, writerRoles, HttpError, audit, idParams } from '../infrastructure/http.js';
import { getObjectStorage } from '../infrastructure/storage.js';
import { validateProductBrief, validateCreativeMethod, validateOriginalPlan, validateOriginalDuration, originalPlanValues, validateDistinctOriginalPlans, type ProductBrief } from '../infrastructure/original-plan.js';
import { prepareSourceRemix } from './source-remix-service.js';
import { isRecordLike } from '../workers/generation-output.js';
import { ok } from '../types.js';
import { getPlatformCapabilityConfig } from '../infrastructure/ai-providers/platform-config.js';

export type VideoSettings = { configId: string; model: string; size: '720x1280' | '1280x720'; durationSeconds: number };
export const defaultVideoSettings: VideoSettings = { configId:'', model:'', size:'720x1280', durationSeconds:30 };
export async function videoSettings(workspaceId: string): Promise<VideoSettings> {
  const r = await query<{ value: unknown }>(`SELECT values->'providers'->'fission_video'->'publicConfig' AS value FROM workspace_settings WHERE workspace_id=$1 AND section='api-credentials'`, [workspaceId]);
  const v = r?.rows[0]?.value; return isRecordLike(v) ? {configId:typeof v.configId==='string'?v.configId:'',model:typeof v.model==='string'?v.model:'',size:v.size==='1280x720'?'1280x720':'720x1280',durationSeconds:v.durationSeconds === undefined ? defaultVideoSettings.durationSeconds : validateOriginalDuration(v.durationSeconds)} : defaultVideoSettings;
}
export async function videoConfig(workspaceId: string) {
  const config = await videoSettings(workspaceId);
  const platform = await getPlatformCapabilityConfig('video_generation');
  if (platform) return { ...config, ...platform, configId: 'platform:video_generation' };
  if (!config.configId || !config.model) throw new Error('请先配置支持 /v1/videos 的视频生成连接与模型；聊天模型不能代替视频生成模型');
  const r = await query<{ baseUrl:string; apiKey:string }>(`SELECT base_url AS "baseUrl",api_key AS "apiKey" FROM ai_model_configs WHERE workspace_id=$1 AND id::text=$2 AND enabled=true AND deleted_at IS NULL`,[workspaceId,config.configId]);
  if(!r?.rows[0]?.baseUrl || !r.rows[0].apiKey) throw new Error('视频生成连接已失效，请重新配置');
  return {...config,...r.rows[0]};
}
export async function productBrief(workspaceId: string, productId: string) {
  const r = await query<{ title:string; metadata:Record<string,unknown> }>(`SELECT title,metadata FROM products WHERE id::text=$1 AND workspace_id=$2 AND status='active'`,[productId,workspaceId]);
  if(!r?.rows[0]) throw new HttpError(404,'PRODUCT_NOT_FOUND');
  const row = r.rows[0], brief = isRecordLike(row.metadata?.fissionProductBrief)?row.metadata.fissionProductBrief:null;
  return {name:row.title,facts:[],appearance:'',prohibitedClaims:'',imageAssetIds:[],...brief} as ProductBrief;
}
export async function readProductImages(workspaceId: string, ids: string[]) {
  const storage=getObjectStorage();
  return Promise.all(ids.map(async id=>{
    const r=await query<{bucket:string;objectKey:string;mimeType:string}>(`SELECT bucket,object_key AS "objectKey",mime_type AS "mimeType" FROM assets WHERE id::text=$1 AND workspace_id=$2 AND asset_type='image' AND mime_type IN ('image/png','image/jpeg','image/webp') AND status='ready' AND deleted_at IS NULL AND byte_size>0 AND byte_size<=8388608 AND source_asset_id IS NULL AND COALESCE(metadata->>'kind','')<>'analysis-frame'`,[id,workspaceId]);
    if(!r?.rows[0]) throw new Error('商品参考图不可用，请上传真实商品图片，不能使用参考视频抽帧');
    const row=r.rows[0],bytes=await storage.readObject(row.bucket,row.objectKey,8*1024*1024);
    return {assetId:id,bytes,mimeType:row.mimeType};
  }));
}
export async function prepareOriginal(workspaceId:string,sourceId:string,analysisTaskId:unknown,productId:string|null) {
  if(!productId) throw new Error('原创改编必须选择目标商品');
  const base=await prepareSourceRemix(workspaceId,sourceId,analysisTaskId,productId);
  const brief=validateProductBrief(await productBrief(workspaceId,productId));
  if(!brief.revision) throw new Error('请先确认并保存真实商品资料');
  const result=await query<{parameters:Record<string,unknown>}>(`SELECT parameters FROM generation_versions WHERE workspace_id=$1 AND task_id=$2 AND origin<>'manual-edit' ORDER BY version DESC LIMIT 1`,[workspaceId,analysisTaskId]);
  const output=result?.rows[0]?.parameters.aiStructuredOutput;
  const method=validateCreativeMethod(isRecordLike(output)?output.creativeMethod:null);
  const images=await readProductImages(workspaceId,brief.imageAssetIds);
  return {...base,brief,method,images};
}
export async function loadOriginalStoryboards(workspaceId:string,taskId:unknown,analysisTaskId:unknown,videoId:string,brief:ProductBrief,evidence:Record<string,unknown>,durationSeconds?:number) {
  if(typeof taskId!=='string'||!/^[0-9a-f-]{36}$/i.test(taskId)) throw new Error('请先生成并确认原创分镜');
  const r=await query<{parameters:Record<string,unknown>}>(`SELECT gv.parameters FROM generation_versions gv JOIN generation_tasks gt ON gt.id=gv.task_id AND gt.workspace_id=gv.workspace_id WHERE gv.workspace_id=$1 AND gv.task_id=$2 AND gt.status='succeeded' AND gt.task_type='storyboard' AND gv.origin<>'manual-edit' ORDER BY gv.version DESC LIMIT 1`,[workspaceId,taskId]);
  const p=r?.rows[0]?.parameters;
  if(!p||p.renderMode!=='ai-original'||p.analysisTaskId!==analysisTaskId||(p.transcriptRevision??null)!==(evidence.transcriptRevision??null)||!isRecordLike(p.sourceContext)||p.sourceContext.videoId!==videoId||!isRecordLike(p.productBrief)||p.productBrief.revision!==brief.revision) throw new Error('分镜与当前商品资料、口播核查或参考视频不一致，请重新生成分镜');
  const plans = originalPlanValues(p.aiStructuredOutput).map(value => validateOriginalPlan(value,brief,isRecordLike(evidence.transcript)?String(evidence.transcript.text??''):'',Array.isArray(evidence.shotMatches)?evidence.shotMatches.filter(isRecordLike).map(s=>String(s.visual??'')):[],durationSeconds));
  validateDistinctOriginalPlans(plans);
  return plans;
}
export async function loadOriginalStoryboard(...args: [...Parameters<typeof loadOriginalStoryboards>, number?]) {
  const [workspaceId,taskId,analysisTaskId,videoId,brief,evidence,durationSeconds,variant=0]=args;
  const plans=await loadOriginalStoryboards(workspaceId,taskId,analysisTaskId,videoId,brief,evidence,durationSeconds);
  if(!Number.isInteger(variant)||variant<0||variant>=plans.length)throw new Error('所选分镜版本不存在，请重新确认');
  return plans[variant];
}
export async function registerOriginalFissionRoutes(app:FastifyInstance) {
  app.get('/api/v1/fission-pipeline/video-config',async request=>{
    const user=await workspaceUser(request);
    const saved=await videoSettings(user.workspaceId);
    const settings={...saved,durationSeconds:user.role==='platform_admin'?saved.durationSeconds:ordinaryVideoDuration,
      allowedDurations:user.role==='platform_admin'?adminVideoDurations:[ordinaryVideoDuration]};
    const platform=await getPlatformCapabilityConfig('video_generation');
    if(platform) return ok(request,{...settings,configId:'platform:video_generation',model:platform.model,platformManaged:true,connections:[{id:'platform:video_generation',name:'平台统一分配的视频模型',model:platform.model}],canEdit:user.role==='platform_admin'});
    const r=await query(`SELECT id,name,model FROM ai_model_configs WHERE workspace_id=$1 AND enabled=true AND deleted_at IS NULL ORDER BY is_default DESC,updated_at DESC`,[user.workspaceId]);
    return ok(request,{...settings,platformManaged:false,connections:r?.rows??[],canEdit:user.role==='platform_admin'});
  });
  app.put<{Body:VideoSettings}>('/api/v1/fission-pipeline/video-config',{schema:{body:{type:'object',additionalProperties:false,required:['configId','model','size'],properties:{configId:{anyOf:[{type:'string',minLength:36,maxLength:36},{const:'platform:video_generation'}]},model:{type:'string',maxLength:200},size:{enum:['720x1280','1280x720']},durationSeconds:{type:'integer',enum:[5,15,30,45,60,120,180],default:30}}}}},async request=>{
    const user=await workspaceUser(request,['platform_admin']);const body={...request.body,model:request.body.model.trim()};
    const platform=await getPlatformCapabilityConfig('video_generation');
    if(platform) {
      if(body.configId!=='platform:video_generation'||body.model!==platform.model) throw new HttpError(409,'VIDEO_CONFIG_MANAGED','视频模型由平台统一管理，请刷新配置');
    } else if(!body.model||!(await query(`SELECT 1 FROM ai_model_configs WHERE id::text=$1 AND workspace_id=$2 AND enabled=true AND deleted_at IS NULL`,[body.configId,user.workspaceId]))?.rowCount) throw new HttpError(400,'VIDEO_CONFIG_INVALID','请选择可用视频生成连接和模型');
    const stored=platform?{...await videoSettings(user.workspaceId),size:body.size,durationSeconds:body.durationSeconds}:body;
    await withTransaction(async c=>{await c.query(`INSERT INTO workspace_settings(workspace_id,section,values,updated_by) VALUES($1,'api-credentials',$2::jsonb,$3) ON CONFLICT(workspace_id,section) DO UPDATE SET values=jsonb_set(workspace_settings.values,'{providers}',COALESCE(workspace_settings.values->'providers','{}'::jsonb)||$4::jsonb),updated_by=$3,updated_at=now()`,[user.workspaceId,JSON.stringify({providers:{fission_video:{enabled:true,publicConfig:stored}}}),user.id,JSON.stringify({fission_video:{enabled:true,publicConfig:stored}})]);await audit(c,user.workspaceId,user.id,'fission.video.configure','workspace',user.workspaceId,request.requestId);});return ok(request,body);
  });
  app.get<{Params:{id:string}}>('/api/v1/fission-pipeline/products/:id',{schema:{params:idParams}},async request=>{const user=await workspaceUser(request);const brief=await productBrief(user.workspaceId,request.params.id);return ok(request,brief);});
  app.put<{Params:{id:string};Body:ProductBrief}>('/api/v1/fission-pipeline/products/:id',{schema:{params:idParams}},async request=>{
    const user=await workspaceUser(request,writerRoles);let brief:ProductBrief;
    try {brief=validateProductBrief(request.body);await readProductImages(user.workspaceId,brief.imageAssetIds);}catch(e){throw new HttpError(400,'PRODUCT_BRIEF_INVALID',e instanceof Error?e.message:'商品资料无效');}
    brief.revision=randomUUID();
    await withTransaction(async c=>{const r=await c.query(`UPDATE products SET metadata=jsonb_set(COALESCE(metadata,'{}'::jsonb),'{fissionProductBrief}',$3::jsonb),updated_at=now() WHERE id=$1 AND workspace_id=$2 AND status='active' RETURNING id`,[request.params.id,user.workspaceId,JSON.stringify(brief)]);if(!r.rowCount)throw new HttpError(404,'PRODUCT_NOT_FOUND');await audit(c,user.workspaceId,user.id,'fission.product.confirm','product',request.params.id,request.requestId);});return ok(request,brief);
  });
}
