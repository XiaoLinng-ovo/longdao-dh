import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { workspaceUser, writerRoles, HttpError, audit, idParams, uuidSchema } from '../infrastructure/http.js';
import { getObjectStorage } from '../infrastructure/storage.js';
import { validateProductBrief, validateCreativeMethod, validateOriginalPlan, originalPlanValues, validateDistinctOriginalPlans, type ProductBrief } from '../infrastructure/original-plan.js';
import { prepareSourceRemix } from './source-remix-service.js';
import { isRecordLike } from '../workers/generation-output.js';
import { ok } from '../types.js';
import { getPlatformCapabilityConfig } from '../infrastructure/ai-providers/platform-config.js';
import { recreationBrief } from './recreation-sessions.js';
import { loadFissionReference } from './fission-reference.js';
import { resolveSourceVideo } from './video-frame-analysis.js';
import { productBriefView, productReferenceMissing, readMainProductImage, resolveProductReferenceImages } from './fission-product-reference.js';
import { readCachedProductMainImage } from './product-main-image-cache.js';

export const videoDurations = [4, 5, 6, 7, 8, 9, 10, 11, 12];
export type VideoSettings = { configId: string; model: string; size: '720x1280' | '1280x720'; durationSeconds: number };
export const defaultVideoSettings: VideoSettings = { configId:'', model:'', size:'720x1280', durationSeconds:5 };
export async function videoSettings(workspaceId: string): Promise<VideoSettings> {
  const r = await query<{ value: unknown }>(`SELECT values->'providers'->'fission_video'->'publicConfig' AS value FROM workspace_settings WHERE workspace_id=$1 AND section='api-credentials'`, [workspaceId]);
  const v = r?.rows[0]?.value; return isRecordLike(v) ? {configId:typeof v.configId==='string'?v.configId:'',model:typeof v.model==='string'?v.model:'',size:v.size==='1280x720'?'1280x720':'720x1280',durationSeconds:typeof v.durationSeconds === 'number' && videoDurations.includes(v.durationSeconds) ? v.durationSeconds : defaultVideoSettings.durationSeconds} : defaultVideoSettings;
}
export async function videoConfig(workspaceId: string, parameters?: { size?: unknown }) {
  const settings = await videoSettings(workspaceId);
  const size = parameters?.size;
  const config: VideoSettings = size === '720x1280' || size === '1280x720' ? { ...settings, size } : settings;
  const platform = await getPlatformCapabilityConfig('video_generation');
  if (platform) return { ...config, ...platform, configId: 'platform:video_generation' };
  if (!config.configId || !config.model) throw new Error('请先配置支持 /v1/videos 的视频生成连接与模型；聊天模型不能代替视频生成模型');
  const r = await query<{ baseUrl:string; apiKey:string; name:string; revision:number; updatedAt:Date }>(`SELECT base_url AS "baseUrl",api_key AS "apiKey",name,config_revision AS revision,updated_at AS "updatedAt" FROM ai_model_configs WHERE workspace_id=$1 AND id::text=$2 AND enabled=true AND deleted_at IS NULL`,[workspaceId,config.configId]);
  const row = r?.rows[0];
  if(!row?.baseUrl || !row.apiKey) throw new HttpError(409, 'VIDEO_SOURCE_UNAVAILABLE', '视频生成连接已失效，请重新配置');
  return {...config,baseUrl:row.baseUrl,apiKey:row.apiKey,identity:{sourceConfigId:config.configId,sourceName:row.name,sourceRevision:row.revision,configUpdatedAt:row.updatedAt}};
}
async function readProduct(workspaceId: string, productId: string) {
  const r = await query<{ title:string; metadata:Record<string,unknown> | null }>(`SELECT title,metadata FROM products WHERE id::text=$1 AND workspace_id=$2 AND status='active'`,[productId,workspaceId]);
  if(!r?.rows[0]) throw new HttpError(404,'PRODUCT_NOT_FOUND');
  return r.rows[0];
}
export async function productBrief(workspaceId: string, productId: string) {
  const { title, metadata } = await readProduct(workspaceId, productId);
  return productBriefView(title, metadata);
}
export function requireFissionBrief(brief: ProductBrief & { hasMainImage?: boolean }, recreation: boolean) {
  if (!brief.revision) throw new HttpError(409, 'REFERENCE_BRIEF_REQUIRED', recreation ? '请先确认并保存复刻资料及参考图' : '请先确认并保存商品资料');
  if (!brief.imageAssetIds.length && (recreation || !brief.hasMainImage)) throw new HttpError(409, 'REFERENCE_BRIEF_REQUIRED', recreation ? '请上传复刻参考图' : productReferenceMissing);
}
export async function readProductImages(workspaceId: string, ids: string[]) {
  const storage=getObjectStorage();
  return Promise.all(ids.map(async id=>{
    const r=await query<{bucket:string;objectKey:string;mimeType:string}>(`SELECT bucket,object_key AS "objectKey",mime_type AS "mimeType" FROM assets WHERE id::text=$1 AND workspace_id=$2 AND asset_type='image' AND mime_type IN ('image/png','image/jpeg','image/webp') AND status='ready' AND deleted_at IS NULL AND byte_size>0 AND byte_size<=8388608 AND source_asset_id IS NULL AND COALESCE(metadata->>'kind','')<>'analysis-frame'`,[id,workspaceId]);
    if(!r?.rows[0]) throw new Error('参考图不可用，请上传 PNG、JPEG 或 WebP 图片，不能使用参考视频抽帧');
    const row=r.rows[0],bytes=await storage.readObject(row.bucket,row.objectKey,8*1024*1024);
    return {assetId:id,bytes,mimeType:row.mimeType};
  }));
}
export async function loadFissionProductEvidence(workspaceId: string, productId: string | null, recreationSessionId?: string | null, imageDownloader?: Parameters<typeof readMainProductImage>[1]) {
  const product = recreationSessionId ? null : await readProduct(workspaceId, productId!);
  const brief = validateProductBrief(product ? productBriefView(product.title, product.metadata) : await recreationBrief(workspaceId, recreationSessionId!), { allowNoUploads: Boolean(product) });
  if (!brief.revision) throw new HttpError(409, 'REFERENCE_BRIEF_REQUIRED', recreationSessionId ? '请先确认并保存复刻参考图' : '请先确认并保存真实商品资料');
  const images = await resolveProductReferenceImages(brief.imageAssetIds, product?.metadata?.imageUrl, ids => readProductImages(workspaceId, ids), () => readCachedProductMainImage(workspaceId, productId!, imageDownloader))
    .catch(error => { throw new HttpError(409, 'FISSION_PRODUCT_IMAGE_UNAVAILABLE', brief.imageAssetIds.length
      ? '已选的商品参考图无法读取，请打开商品资料核对参考图或重新上传'
      : error instanceof HttpError && ['PRODUCT_MAIN_IMAGE_FETCH_FAILED','PRODUCT_MAIN_IMAGE_CHANGED'].includes(error.code)
        ? error.message : productReferenceMissing); });
  return { brief, images };
}
export async function prepareOriginal(workspaceId:string,sourceId:string,analysisTaskId:unknown,productId:string|null,recreationSessionId?:string|null,machineReference=false, imageDownloader?: Parameters<typeof readMainProductImage>[1]) {
  if(!productId&&!recreationSessionId) throw new Error('原创改编必须选择目标商品或复刻参考图');
  const base=machineReference ? { source:await resolveSourceVideo(workspaceId,sourceId), ...await loadFissionReference(workspaceId,String(analysisTaskId)) }
    : await prepareSourceRemix(workspaceId,sourceId,analysisTaskId,productId);
  if(base.evidence.videoId!==base.source.videoId||base.evidence.inputAssetId!==base.source.assetId) throw new Error('参考视频文件已变化，请重新理解当前视频');
  if(productId&&base.source.productId!==productId) throw new Error('参考视频与目标商品不一致');
  const result=await query<{parameters:Record<string,unknown>}>(`SELECT parameters FROM generation_versions WHERE workspace_id=$1 AND task_id=$2 AND origin<>'manual-edit' ORDER BY version DESC LIMIT 1`,[workspaceId,analysisTaskId]);
  const output=result?.rows[0]?.parameters.aiStructuredOutput;
  const method=validateCreativeMethod(isRecordLike(output)?output.creativeMethod:null);
  const { brief, images } = await loadFissionProductEvidence(workspaceId, productId, recreationSessionId, imageDownloader);
  return {...base,brief,method,images,analysisTaskId:String(analysisTaskId)};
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
export async function registerOriginalFissionRoutes(app:FastifyInstance, imageDownloader?: Parameters<typeof readMainProductImage>[1]) {
  app.get('/api/v1/fission-pipeline/video-config',async request=>{
    const user=await workspaceUser(request);
    const saved=await videoSettings(user.workspaceId);
    const settings={...saved,allowedDurations:videoDurations,canEditParameters:writerRoles.includes(user.role)};
    const platform=await getPlatformCapabilityConfig('video_generation');
    if(platform) return ok(request,{...settings,configId:'platform:video_generation',model:platform.model,platformManaged:true,connections:[{id:'platform:video_generation',name:'平台统一分配的视频模型',model:platform.model}],canEdit:user.role==='platform_admin'});
    const r=await query(`SELECT id,name,model FROM ai_model_configs WHERE workspace_id=$1 AND enabled=true AND deleted_at IS NULL ORDER BY is_default DESC,updated_at DESC`,[user.workspaceId]);
    return ok(request,{...settings,platformManaged:false,connections:r?.rows??[],canEdit:user.role==='platform_admin'});
  });
  app.put<{Body:Pick<VideoSettings,'size'|'durationSeconds'> & Partial<Pick<VideoSettings,'configId'|'model'>>}>('/api/v1/fission-pipeline/video-config',{schema:{body:{type:'object',additionalProperties:false,required:['size','durationSeconds'],properties:{configId:{anyOf:[{type:'string',minLength:36,maxLength:36},{const:'platform:video_generation'}]},model:{type:'string',maxLength:200},size:{enum:['720x1280','1280x720']},durationSeconds:{type:'integer',enum:videoDurations}}}}},async request=>{
    const user=await workspaceUser(request,writerRoles);const body={...request.body,model:request.body.model?.trim()};
    const admin=user.role==='platform_admin';
    if(!admin&&(body.configId!==undefined||body.model!==undefined))throw new HttpError(403,'VIDEO_CONFIG_MANAGED','普通用户只能修改视频时长和画幅');
    const platform=await getPlatformCapabilityConfig('video_generation');
    const editsConnection=body.configId!==undefined||body.model!==undefined;
    if(editsConnection&&platform) {
      if(body.configId!=='platform:video_generation'||body.model!==platform.model) throw new HttpError(409,'VIDEO_CONFIG_MANAGED','视频模型由平台统一管理，请刷新配置');
    } else if(editsConnection&&(!body.model||!(await query(`SELECT 1 FROM ai_model_configs WHERE id::text=$1 AND workspace_id=$2 AND enabled=true AND deleted_at IS NULL`,[body.configId,user.workspaceId]))?.rowCount)) throw new HttpError(400,'VIDEO_CONFIG_INVALID','请选择可用视频生成连接和模型');
    const changes=editsConnection&&!platform?body:{size:body.size,durationSeconds:body.durationSeconds};
    const stored=await withTransaction(async c=>{
      await c.query("INSERT INTO workspace_settings(workspace_id,section,values,updated_by) VALUES($1,'api-credentials','{}'::jsonb,$2) ON CONFLICT(workspace_id,section) DO NOTHING",[user.workspaceId,user.id]);
      const row=(await c.query("SELECT values FROM workspace_settings WHERE workspace_id=$1 AND section='api-credentials' FOR UPDATE",[user.workspaceId])).rows[0];
      const values=row.values??{},providers=values.providers??{},provider=providers.fission_video??{};
      const publicConfig={...defaultVideoSettings,...provider.publicConfig,...changes};
      await c.query("UPDATE workspace_settings SET values=$2::jsonb,updated_by=$3,updated_at=now() WHERE workspace_id=$1 AND section='api-credentials'",[user.workspaceId,JSON.stringify({...values,providers:{...providers,fission_video:{...provider,enabled:true,publicConfig}}}),user.id]);
      await audit(c,user.workspaceId,user.id,'fission.video.configure','workspace',user.workspaceId,request.requestId);
      return publicConfig;
    });
    return ok(request,{...stored,...(platform?{configId:'platform:video_generation',model:platform.model}:{}),allowedDurations:videoDurations,canEdit:admin,canEditParameters:true});
  });
  app.get<{Params:{id:string}}>('/api/v1/fission-pipeline/products/:id',{schema:{params:idParams}},async request=>{const user=await workspaceUser(request);const brief=await productBrief(user.workspaceId,request.params.id);return ok(request,brief);});
  app.get<{Params:{id:string}}>('/api/v1/fission-pipeline/products/:id/main-image',{schema:{params:idParams}},async (request, reply)=>{
    const user=await workspaceUser(request);
    const image=await readCachedProductMainImage(user.workspaceId,request.params.id,imageDownloader);
    reply.header('X-Reference-Cache',image.cacheStatus);
    if(image.cacheWarning) reply.header('X-Reference-Cache-Warning',image.cacheWarning);
    return reply.header('Cache-Control','private, no-store').header('X-Content-Type-Options','nosniff').type(image.mimeType).send(image.bytes);
  });
  app.put<{Params:{id:string};Body:ProductBrief}>('/api/v1/fission-pipeline/products/:id',{schema:{params:idParams}},async request=>{
    const user=await workspaceUser(request,writerRoles);let brief:ProductBrief;
    try {brief=validateProductBrief(request.body,{allowNoUploads:true});await readProductImages(user.workspaceId,brief.imageAssetIds);}catch(e){throw new HttpError(400,'PRODUCT_BRIEF_INVALID',e instanceof Error?e.message:'商品资料无效');}
    brief.revision=randomUUID();
    const result=await withTransaction(async c=>{const r=await c.query<{title:string;metadata:Record<string,unknown>}>(`UPDATE products SET metadata=jsonb_set(COALESCE(metadata,'{}'::jsonb),'{fissionProductBrief}',$3::jsonb),updated_at=now() WHERE id=$1 AND workspace_id=$2 AND status='active' RETURNING title,metadata`,[request.params.id,user.workspaceId,JSON.stringify(brief)]);if(!r.rowCount)throw new HttpError(404,'PRODUCT_NOT_FOUND');await audit(c,user.workspaceId,user.id,'fission.product.confirm','product',request.params.id,request.requestId);return productBriefView(r.rows[0].title,r.rows[0].metadata);});return ok(request,result);
  });
  app.put<{Params:{id:string};Body:{imageAssetIds:string[]}}>('/api/v1/fission-pipeline/products/:id/images',{schema:{params:idParams,body:{type:'object',additionalProperties:false,required:['imageAssetIds'],properties:{imageAssetIds:{type:'array',maxItems:4,items:uuidSchema}}}}},async request=>{
    const user=await workspaceUser(request,writerRoles);const imageAssetIds=request.body.imageAssetIds;
    if(new Set(imageAssetIds).size!==imageAssetIds.length) throw new HttpError(400,'PRODUCT_IMAGE_INVALID','商品图片不能重复');
    try {await readProductImages(user.workspaceId,imageAssetIds);}catch(e){throw new HttpError(400,'PRODUCT_IMAGE_INVALID',e instanceof Error?e.message:'商品图片无效');}
    const result=await withTransaction(async c=>{
      const r=await c.query<{title:string;metadata:Record<string,unknown>}>(`UPDATE products SET metadata=jsonb_set(COALESCE(metadata,'{}'::jsonb),'{fissionProductBrief}',COALESCE(metadata->'fissionProductBrief','{}'::jsonb)||$3::jsonb
        || CASE WHEN metadata->'fissionProductBrief'->>'revision' IS NOT NULL THEN jsonb_build_object('revision',$4::text) ELSE '{}'::jsonb END),updated_at=now()
        WHERE id=$1 AND workspace_id=$2 AND status='active' RETURNING title,metadata`,[request.params.id,user.workspaceId,JSON.stringify({imageAssetIds}),randomUUID()]);
      if(!r.rowCount)throw new HttpError(404,'PRODUCT_NOT_FOUND');
      await audit(c,user.workspaceId,user.id,'fission.product.images.update','product',request.params.id,request.requestId);
      return productBriefView(r.rows[0].title,r.rows[0].metadata);
    });return ok(request,result);
  });
}
