import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { workspaceUser, writerRoles, HttpError, audit, idParams, uuidSchema } from '../infrastructure/http.js';
import { getObjectStorage } from '../infrastructure/storage.js';
import { validateProductBrief, validateCreativeMethod, validateOriginalPlan, originalPlanValues, validateDistinctOriginalPlans, type ProductBrief } from '../infrastructure/original-plan.js';
import { validateStoryboardExecution } from '../infrastructure/storyboard-draft.js';
import { prepareSourceRemix } from './source-remix-service.js';
import { isRecordLike } from '../workers/generation-output.js';
import { ok } from '../types.js';
import { getEnterpriseCapabilityConfig, requireEnterpriseCapability, historicalEnterpriseConfig, sameEnterpriseSelection } from '../infrastructure/ai-providers/enterprise-config.js';

import { recreationBrief } from './recreation-sessions.js';
import { loadFissionReference } from './fission-reference.js';
import { resolveSourceVideo } from './video-frame-analysis.js';
import { productBriefView, productReferenceMissing, readMainProductImage, resolveProductReferenceImages } from './fission-product-reference.js';
import { readCachedProductMainImage } from './product-main-image-cache.js';
import { originalTargetDurations, planOriginalSegments } from '../infrastructure/original-segmentation.js';
import { videoFrameCapabilities } from '../infrastructure/ai-providers/video-capabilities.js';
import { VideoDurationError } from '../infrastructure/ai-providers/video-duration.js';
import { originalExecutionPolicies, type NativeAudioDirection } from '../infrastructure/original-execution.js';
import { originalTransitionMode, type OriginalTransitionMode } from '../infrastructure/original-continuation.js';
import { referenceAnalysisPolicy } from '../infrastructure/reference-analysis-policy.js';
import { readReferenceRollout } from './reference-analysis-rollout.js';
import { registerProductFactRoutes } from './product-fact-records.js';
import { registerReferenceQualityDiagnostics } from './reference-quality-diagnostics.js';
import { registerReferenceVideoDiagnostics } from './reference-video-diagnostics.js';
import { registerOutputCandidateDiagnostics } from './output-candidate-diagnostics.js';
import { registerQualityResilienceRoutes } from './quality-resilience-rollout.js';

export const videoDurations = originalTargetDurations;
export type VideoSettings = { configId: string; model: string; size: '720x1280' | '1280x720'; durationSeconds: number; transitionMode?: OriginalTransitionMode; audioMode?: 'model-native'; executionPolicy?: string; nativeAudio?: NativeAudioDirection };
export const defaultVideoSettings: VideoSettings = { configId:'', model:'', size:'720x1280', durationSeconds:5, transitionMode:'cut' };
export async function storyboardVideoModel(workspaceId: string, client?: PoolClient): Promise<string> {
  const config = await getEnterpriseCapabilityConfig(workspaceId, 'video_generation', client);
  if (!config?.model.trim()) throw new HttpError(409, 'VIDEO_MODEL_REQUIRED', '请先配置实际视频模型，不能按通用时长创作分镜');
  return config.model;
}
export async function videoSettings(workspaceId: string): Promise<VideoSettings> {
  const r = await query<{ value: unknown }>(`SELECT values->'providers'->'fission_video'->'publicConfig' AS value FROM workspace_settings WHERE workspace_id=$1 AND section='api-credentials'`, [workspaceId]);
  const v = r?.rows[0]?.value; return isRecordLike(v) ? {configId:typeof v.configId==='string'?v.configId:'',model:typeof v.model==='string'?v.model:'',size:v.size==='1280x720'?'1280x720':'720x1280',durationSeconds:typeof v.durationSeconds === 'number' && Number.isInteger(v.durationSeconds) && v.durationSeconds >= 4 && v.durationSeconds <= 180 ? v.durationSeconds : defaultVideoSettings.durationSeconds,transitionMode:originalTransitionMode(v.transitionMode)} : defaultVideoSettings;
}
export async function videoConfig(workspaceId:string,parameters?:{size?:unknown;transitionMode?:unknown;audioMode?:unknown;executionPolicy?:unknown},taskId?:string) {
 if(parameters?.audioMode!==undefined && (parameters.audioMode!=='model-native'||!originalExecutionPolicies.includes(String(parameters.executionPolicy))))throw new HttpError(409,'ORIGINAL_EXECUTION_POLICY_UNSUPPORTED','视频执行策略不受支持，尚未提交视频');
 const settings=await videoSettings(workspaceId),size=parameters?.size;
 const config:VideoSettings={...settings,...(size==='720x1280'||size==='1280x720'?{size}:{}),transitionMode:originalTransitionMode(parameters?.transitionMode)};

 const pinned=taskId?(await query<{id:string;revision:number}>(`SELECT enterprise_config_id AS id,enterprise_config_revision AS revision FROM fission_original_shots WHERE workspace_id=$1 AND task_id=$2 AND enterprise_config_id IS NOT NULL AND (provider_job_id IS NOT NULL OR asset_id IS NOT NULL) ORDER BY created_at LIMIT 1`,[workspaceId,taskId]))?.rows[0]:null;
 let enterprise=pinned?await historicalEnterpriseConfig(workspaceId,pinned.id,pinned.revision):await requireEnterpriseCapability(workspaceId,'video_generation');
 if(pinned){const current=await getEnterpriseCapabilityConfig(workspaceId,'video_generation').catch(()=>null);
  if(current?.identity.sourceConfigId===pinned.id&&current.identity.sourceRevision===pinned.revision)enterprise=current;}
 const selected=enterprise;
 const result={...config,...selected,...(parameters?.audioMode==='model-native'?{audioMode:'model-native' as const,executionPolicy:String(parameters.executionPolicy??'')}:{}),configId:'platform:video_generation',beforeRequest:async(stage?:string)=>{
  if(stage==='poll'||stage==='download') {await historicalEnterpriseConfig(workspaceId,selected.identity.sourceConfigId!,selected.identity.sourceRevision!);return;}
  const current=await requireEnterpriseCapability(workspaceId,'video_generation');
  if(!sameEnterpriseSelection(current,selected))throw new HttpError(409,'AI_CONFIG_CHANGED','企业视频配置已变更，已停止新提交；原任务仍使用原配置查询');
 }};

 return result;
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
    const r=await query<{bucket:string;objectKey:string;mimeType:string}>(`SELECT bucket,object_key AS "objectKey",mime_type AS "mimeType" FROM assets WHERE id::text=$1 AND workspace_id=$2 AND asset_type='image' AND mime_type IN ('image/png','image/jpeg','image/webp') AND status='ready' AND deleted_at IS NULL AND byte_size>0 AND byte_size<=8388608 AND source_asset_id IS NULL AND COALESCE(metadata->>'kind','') NOT IN ('analysis-frame','appeal-private')`,[id,workspaceId]);
    if(!r?.rows[0]) throw new Error('参考图不可用，请上传 PNG、JPEG 或 WebP 图片，不能使用参考视频抽帧');
    const row=r.rows[0],bytes=await storage.readObject(row.bucket,row.objectKey,8*1024*1024);
    return {assetId:id,bytes,mimeType:row.mimeType};
  }));
}
export async function loadFissionProductEvidence(workspaceId: string, productId: string | null, recreationSessionId?: string | null, imageDownloader?: Parameters<typeof readMainProductImage>[1], briefOverride?: ProductBrief) {
  const product = recreationSessionId ? null : await readProduct(workspaceId, productId!);
  const brief = validateProductBrief(briefOverride ?? (product ? productBriefView(product.title, product.metadata) : await recreationBrief(workspaceId, recreationSessionId!)), { allowNoUploads: Boolean(product) });
  if (!brief.revision) throw new HttpError(409, 'REFERENCE_BRIEF_REQUIRED', recreationSessionId ? '请先确认并保存复刻参考图' : '请先确认并保存真实商品资料');
  const images = await resolveProductReferenceImages(brief.imageAssetIds, product?.metadata?.imageUrl, ids => readProductImages(workspaceId, ids), () => readCachedProductMainImage(workspaceId, productId!, imageDownloader))
    .catch(error => { throw new HttpError(409, 'FISSION_PRODUCT_IMAGE_UNAVAILABLE', brief.imageAssetIds.length
      ? '已选的商品参考图无法读取，请打开商品资料核对参考图或重新上传'
      : error instanceof HttpError && ['PRODUCT_MAIN_IMAGE_FETCH_FAILED','PRODUCT_MAIN_IMAGE_CHANGED'].includes(error.code)
        ? error.message : productReferenceMissing); });
  return { brief, images };
}
export async function prepareOriginal(workspaceId:string,sourceId:string,analysisTaskId:unknown,productId:string|null,recreationSessionId?:string|null,machineReference=false, imageDownloader?: Parameters<typeof readMainProductImage>[1], briefOverride?: ProductBrief) {
  if(!productId&&!recreationSessionId) throw new Error('原创改编必须选择目标商品或复刻参考图');
  const base=machineReference ? { source:await resolveSourceVideo(workspaceId,sourceId), ...await loadFissionReference(workspaceId,String(analysisTaskId)) }
    : await prepareSourceRemix(workspaceId,sourceId,analysisTaskId,productId);
  if(base.evidence.videoId!==base.source.videoId||base.evidence.inputAssetId!==base.source.assetId) throw new Error('参考视频文件已变化，请重新理解当前视频');
  if(productId&&base.source.productId!==productId) throw new Error('参考视频与目标商品不一致');
  const result=machineReference ? null : await query<{parameters:Record<string,unknown>}>(`SELECT parameters FROM generation_versions WHERE workspace_id=$1 AND task_id=$2 AND origin<>'manual-edit' ORDER BY version DESC LIMIT 1`,[workspaceId,analysisTaskId]);
  const output=result?.rows[0]?.parameters.aiStructuredOutput;
  const method=validateCreativeMethod(machineReference && 'method' in base ? base.method : isRecordLike(output)?output.creativeMethod:null);
  const { brief, images } = await loadFissionProductEvidence(workspaceId, productId, recreationSessionId, imageDownloader, briefOverride);
  return {...base,brief,method,images,analysisTaskId:String(analysisTaskId)};
}
export async function loadOriginalStoryboards(workspaceId:string,taskId:unknown,analysisTaskId:unknown,videoId:string,brief:ProductBrief,evidence:Record<string,unknown>,durationSeconds?:number) {
  if(typeof taskId!=='string'||!/^[0-9a-f-]{36}$/i.test(taskId)) throw new Error('请先生成并确认原创分镜');
  const r=await query<{parameters:Record<string,unknown>}>(`SELECT gv.parameters FROM generation_versions gv JOIN generation_tasks gt ON gt.id=gv.task_id AND gt.workspace_id=gv.workspace_id WHERE gv.workspace_id=$1 AND gv.task_id=$2 AND gt.status='succeeded' AND gt.task_type='storyboard' AND gv.origin<>'manual-edit' ORDER BY gv.version DESC LIMIT 1`,[workspaceId,taskId]);
  const p=r?.rows[0]?.parameters;
  if(!p||p.renderMode!=='ai-original'||p.analysisTaskId!==analysisTaskId||(p.transcriptRevision??null)!==(evidence.transcriptRevision??null)||!isRecordLike(p.sourceContext)||p.sourceContext.videoId!==videoId||!isRecordLike(p.productBrief)||p.productBrief.revision!==brief.revision) throw new Error('分镜与当前商品资料、口播核查或参考视频不一致，请重新生成分镜');
  const plans = originalPlanValues(p.aiStructuredOutput).map(value => (p.draftFirstVersion===1?validateStoryboardExecution:validateOriginalPlan)(value,brief,isRecordLike(evidence.transcript)?String(evidence.transcript.text??''):'',Array.isArray(evidence.shotMatches)?evidence.shotMatches.filter(isRecordLike).map(s=>String(s.visual??'')):[],durationSeconds,p.recreationOptions));
  if(p.draftFirstVersion!==1)validateDistinctOriginalPlans(plans);
  return plans;
}
export async function loadOriginalStoryboard(...args: [...Parameters<typeof loadOriginalStoryboards>, number?]) {
  const [workspaceId,taskId,analysisTaskId,videoId,brief,evidence,durationSeconds,variant=0]=args;
  const plans=await loadOriginalStoryboards(workspaceId,taskId,analysisTaskId,videoId,brief,evidence,durationSeconds);
  if(!Number.isInteger(variant)||variant<0||variant>=plans.length)throw new Error('所选分镜版本不存在，请重新确认');
  return plans[variant];
}
export async function registerOriginalFissionRoutes(app:FastifyInstance, imageDownloader?: Parameters<typeof readMainProductImage>[1]) {
  await registerProductFactRoutes(app);
  await registerReferenceQualityDiagnostics(app);
  await registerReferenceVideoDiagnostics(app);
  await registerOutputCandidateDiagnostics(app);
  await registerQualityResilienceRoutes(app);
  app.get('/api/v1/fission-pipeline/analysis-policy',async request=>{
    const user=await workspaceUser(request);
    return ok(request,{limits:referenceAnalysisPolicy,rollout:await readReferenceRollout(user.workspaceId),qualityPolicyVersion:1,canEdit:user.role==='platform_admin'});
  });
  app.put<{Body:{enabled:boolean;percentage:number;expectedRevision:number}}>('/api/v1/fission-pipeline/analysis-policy/rollout',{
    schema:{body:{type:'object',additionalProperties:false,required:['enabled','percentage','expectedRevision'],properties:{enabled:{type:'boolean'},percentage:{type:'integer',minimum:0,maximum:100},expectedRevision:{type:'integer',minimum:0}}}},
  },async request=>{
    const user=await workspaceUser(request,['platform_admin']);
    return ok(request,await withTransaction(async c=>{
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['analysis-rollout:'+user.workspaceId]);
      const old=await readReferenceRollout(user.workspaceId,c);
      if(old.revision!==request.body.expectedRevision)throw new HttpError(409,'ANALYSIS_ROLLOUT_CHANGED','灰度配置已变化，请刷新后重试');
      await c.query(
        `INSERT INTO reference_analysis_rollouts(workspace_id,enabled,percentage,updated_by) VALUES($1,$2,$3,$4)
          ON CONFLICT(workspace_id) DO UPDATE SET enabled=EXCLUDED.enabled,percentage=EXCLUDED.percentage,
          revision=reference_analysis_rollouts.revision+1,updated_by=EXCLUDED.updated_by,updated_at=now()`,
        [user.workspaceId,request.body.enabled,request.body.percentage,user.id]);
      await audit(c,user.workspaceId,user.id,'analysis.rollout.update','workspace',user.workspaceId,request.requestId);
      return readReferenceRollout(user.workspaceId,c);
    }));
  });
  app.post<{Body:{durationSeconds:number;model?:string;transitionMode?:OriginalTransitionMode}}>('/api/v1/fission-pipeline/video-plan',{schema:{body:{type:'object',additionalProperties:false,required:['durationSeconds'],properties:{durationSeconds:{type:'integer',minimum:4,maximum:180},model:{type:'string',minLength:1,maxLength:200},transitionMode:{enum:['cut','tail-reference']}}}}},async request=>{
    const user=await workspaceUser(request);
    const platform=await getEnterpriseCapabilityConfig(user.workspaceId,'video_generation');
    const settings=await videoSettings(user.workspaceId);
    if(request.body.model!==undefined&&user.role!=='platform_admin') throw new HttpError(403,'VIDEO_CONFIG_MANAGED','视频模型由平台管理');
    if(platform&&request.body.model!==undefined&&request.body.model.trim()!==platform.model) throw new HttpError(409,'VIDEO_CONFIG_MANAGED','视频模型由平台统一管理，请刷新配置');
    const model=platform?.model??'';
    if(!model) throw new HttpError(409,'VIDEO_CONFIG_INVALID','请先配置视频模型');
    try { return ok(request,{...planOriginalSegments(request.body.durationSeconds,model),model,transitionMode:originalTransitionMode(request.body.transitionMode??settings.transitionMode),frameConstraints:videoFrameCapabilities()}); }
    catch(error) { if(error instanceof VideoDurationError) throw new HttpError(400,error.code,error.message); throw error; }
  });
  app.get('/api/v1/fission-pipeline/video-config',async request=>{
    const user=await workspaceUser(request);
    const saved=await videoSettings(user.workspaceId);
    const settings={...saved,allowedDurations:[...new Set([...videoDurations,saved.durationSeconds])].sort((a,b)=>a-b),frameConstraints:videoFrameCapabilities(),canEditParameters:writerRoles.includes(user.role)};
    const platform=await getEnterpriseCapabilityConfig(user.workspaceId,'video_generation');
    if(platform) return ok(request,{...settings,configId:'platform:video_generation',model:platform.model,platformManaged:true,connections:[{id:'platform:video_generation',name:'企业共享视频模型',model:platform.model}],canEdit:false});
    return ok(request,{...settings,configId:'',model:'',platformManaged:true,connections:[],canEdit:false});
  });
  app.put<{Body:Pick<VideoSettings,'size'|'durationSeconds'> & Partial<Pick<VideoSettings,'configId'|'model'|'transitionMode'>>}>('/api/v1/fission-pipeline/video-config',{schema:{body:{type:'object',additionalProperties:false,required:['size','durationSeconds'],properties:{configId:{anyOf:[{type:'string',minLength:36,maxLength:36},{const:'platform:video_generation'}]},model:{type:'string',maxLength:200},size:{enum:['720x1280','1280x720']},durationSeconds:{type:'integer',minimum:4,maximum:180},transitionMode:{enum:['cut','tail-reference']}}}}},async request=>{
    const user=await workspaceUser(request,writerRoles);const body={...request.body,model:request.body.model?.trim()};
    const admin=user.role==='platform_admin';
    if(!admin&&(body.configId!==undefined||body.model!==undefined))throw new HttpError(403,'VIDEO_CONFIG_MANAGED','普通用户只能修改视频时长和画幅');
    const platform=await getEnterpriseCapabilityConfig(user.workspaceId,'video_generation');
    const editsConnection=body.configId!==undefined||body.model!==undefined;
    if(editsConnection) throw new HttpError(409,'VIDEO_CONFIG_MANAGED','请在企业 AI 配置中管理视频模型');
    const changes={size:body.size,durationSeconds:body.durationSeconds,...(body.transitionMode!==undefined?{transitionMode:body.transitionMode}:{})};
    const model=platform?.model;
    if(model) {
      try { planOriginalSegments(body.durationSeconds,model); }
      catch(error) { if(error instanceof VideoDurationError) throw new HttpError(400,error.code,error.message); throw error; }
    }
    const stored=await withTransaction(async c=>{
      await c.query("INSERT INTO workspace_settings(workspace_id,section,values,updated_by) VALUES($1,'api-credentials','{}'::jsonb,$2) ON CONFLICT(workspace_id,section) DO NOTHING",[user.workspaceId,user.id]);
      const row=(await c.query("SELECT values FROM workspace_settings WHERE workspace_id=$1 AND section='api-credentials' FOR UPDATE",[user.workspaceId])).rows[0];
      const values=row.values??{},providers=values.providers??{},provider=providers.fission_video??{};
      const publicConfig={...defaultVideoSettings,...provider.publicConfig,...changes};
      await c.query("UPDATE workspace_settings SET values=$2::jsonb,updated_by=$3,updated_at=now() WHERE workspace_id=$1 AND section='api-credentials'",[user.workspaceId,JSON.stringify({...values,providers:{...providers,fission_video:{...provider,enabled:true,publicConfig}}}),user.id]);
      await audit(c,user.workspaceId,user.id,'fission.video.configure','workspace',user.workspaceId,request.requestId);
      return publicConfig;
    });
    return ok(request,{...stored,configId:platform?'platform:video_generation':'',model:platform?.model??'',allowedDurations:[...new Set([...videoDurations,body.durationSeconds])].sort((a,b)=>a-b),frameConstraints:videoFrameCapabilities(),canEdit:false,canEditParameters:true});
  });
  app.get<{Params:{id:string}}>('/api/v1/fission-pipeline/products/:id',{schema:{params:idParams}},async request=>{const user=await workspaceUser(request);const product=await readProduct(user.workspaceId,request.params.id);const {fissionProductBrief:_private,...metadata}=product.metadata??{};return ok(request,productBriefView(product.title,metadata));});
  app.get<{Params:{id:string}}>('/api/v1/fission-pipeline/products/:id/main-image',{schema:{params:idParams}},async (request, reply)=>{
    const user=await workspaceUser(request);
    const image=await readCachedProductMainImage(user.workspaceId,request.params.id,imageDownloader);
    reply.header('X-Reference-Cache',image.cacheStatus);
    if(image.cacheWarning) reply.header('X-Reference-Cache-Warning',image.cacheWarning);
    return reply.header('Cache-Control','private, no-store').header('X-Content-Type-Options','nosniff').type(image.mimeType).send(image.bytes);
  });
  app.post<{ Params: { id: string }; Body: { expectedVersion: string } }>('/api/v1/fission-pipeline/products/:id/main-image/reference', {
    schema: { params: idParams, body: { type: 'object', additionalProperties: false, required: ['expectedVersion'],
      properties: { expectedVersion: { type: 'string', pattern: '^[a-f0-9]{64}$' } } } },
  }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const { id } = request.params, { expectedVersion } = request.body;
    const assertVersion = async () => {
      if ((await productBrief(user.workspaceId, id)).mainImageVersion !== expectedVersion) {
        throw new HttpError(409, 'PRODUCT_MAIN_IMAGE_CHANGED', '商品主图已更新，请重新加载商品资料后再优化');
      }
    };
    await assertVersion();
    const image = await readCachedProductMainImage(user.workspaceId, id, imageDownloader);
    await assertVersion();
    if (image.sourceVersion !== expectedVersion) throw new HttpError(409, 'PRODUCT_MAIN_IMAGE_CHANGED', '商品主图已更新，请重新加载商品资料后再优化');
    if (!image.assetId || image.cacheStatus !== 'stored') {
      throw new HttpError(503, image.cacheWarning ?? 'PRODUCT_MAIN_IMAGE_CACHE_UNAVAILABLE', image.cacheWarning === 'STORAGE_CAPACITY_EXCEEDED'
        ? '存储空间不足，商品主图尚未准备好；请联系管理员处理后重试'
        : '商品主图存储暂时不可用，请重试或上传替代图片');
    }
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(image.mimeType) || image.bytes.length > 8 * 1024 * 1024) {
      throw new HttpError(400, 'REFERENCE_IMAGE_INVALID', '商品主图需为 8MB 以内的 PNG、JPEG 或 WebP 图片，请上传替代图片');
    }
    try { await sharp(image.bytes, { limitInputPixels: 4096 * 4096 }).metadata(); }
    catch { throw new HttpError(400, 'REFERENCE_IMAGE_INVALID', '商品主图无法读取或尺寸超过 4096 × 4096，请上传替代图片'); }
    return reply.header('Cache-Control', 'private, no-store').send(ok(request, { assetId: image.assetId, sourceVersion: image.sourceVersion }));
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
