import type { PoolClient } from 'pg';
import { HttpError } from '../infrastructure/http.js';
import { validateProductBrief, validateCreativeMethod, validateOriginalPlan, type ProductBrief, type CreativeMethod } from '../infrastructure/original-plan.js';
import { assertVideoGenerationPlan } from '../infrastructure/original-generation-clips.js';
import { isRecordLike } from '../workers/generation-output.js';
import { productBriefView } from './fission-product-reference.js';
import { loadFissionReference } from './fission-reference.js';
import { requireReferenceQuality } from '../infrastructure/reference-quality.js';
import { loadProductFactPack } from './product-fact-records.js';
import { requireProductFactPack, type buildProductFactPack } from '../infrastructure/product-fact-pack.js';
import { readProductImages, storyboardVideoModel, type prepareOriginal } from './fission-original.js';
import { creationProductBrief, creationItemDraftSql } from './creation-product-brief.js';
import { captureOutputQualityPolicy, type OutputQualityPolicy } from './output-quality-policy.js';
import { originalPlanValues } from '../infrastructure/original-plan.js';
import { isDeepStrictEqual } from 'node:util';
import { validateStoryboardExecution } from '../infrastructure/storyboard-draft.js';

type InputSnapshot = {
  version: 1;
  source: { videoId: string; assetId: string; productId: string | null; reviewStatus: string; bucket: string; objectKey: string };
  brief: ProductBrief;
  method: CreativeMethod;
  evidence: Record<string, unknown>;
  analysisTaskId: string;
  imageAssetIds: string[];
  productFactPack?: ReturnType<typeof buildProductFactPack>;
  outputQualityPolicy?: OutputQualityPolicy;
};

export async function captureGenerationInput(client: PoolClient, workspaceId: string,
  input: { productId?: string; videoId?: string; parameters: Record<string, unknown> }, batch?: {batchId:string;itemId:string}): Promise<InputSnapshot> {
  const p = input.parameters;
  const source = (await client.query<InputSnapshot['source']>(
    `SELECT v.id AS "videoId",v.product_id AS "productId",v.review_status AS "reviewStatus",
      a.id AS "assetId",a.bucket,a.object_key AS "objectKey" FROM video_materials v
      JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id
      WHERE v.id=$1 AND v.workspace_id=$2 AND a.status='ready' AND a.deleted_at IS NULL
        AND v.metadata->>'archivedAt' IS NULL FOR SHARE OF v,a`, [input.videoId, workspaceId])).rows[0];
  if (!source || source.assetId !== p.sourceAssetId || (input.productId && source.productId !== input.productId)) {
    throw new HttpError(409, 'GENERATION_INPUT_CHANGED', '参考视频已变化，请重新确认');
  }
  let raw: unknown, mainImage: unknown;
  if (typeof p.recreationSessionId === 'string') {
    raw = (await client.query(
      `SELECT name,appearance,facts,prohibited_claims AS "prohibitedClaims",image_asset_ids AS "imageAssetIds",revision
       FROM recreation_sessions WHERE id=$1 AND workspace_id=$2 FOR SHARE`, [p.recreationSessionId, workspaceId])).rows[0];
  } else {
    const product = (await client.query<{title: string; metadata: Record<string, unknown>}>(
      "SELECT title,metadata FROM products WHERE id=$1 AND workspace_id=$2 AND status='active' FOR SHARE",
      [input.productId, workspaceId])).rows[0];
    if (product) {
      if(batch){
        const item=(await client.query('SELECT '+creationItemDraftSql+' AS draft FROM fission_batch_items i WHERE i.id=$1 AND i.batch_id=$2 AND i.workspace_id=$3 AND i.product_id=$4 FOR SHARE OF i',[batch.itemId,batch.batchId,workspaceId,input.productId])).rows[0];
        if(!item)throw new HttpError(404,'FISSION_ITEM_NOT_FOUND');
        raw=await creationProductBrief(workspaceId,input.productId!,item.draft,false,client);
      }else raw = productBriefView(product.title, product.metadata);
      mainImage = product.metadata?.mainImageCache;
    }
  }
  const brief = validateProductBrief(raw, { allowNoUploads: Boolean(input.productId) });
  let productFactPack: InputSnapshot['productFactPack'];
  if(p.productFactPackFingerprint!==undefined&&input.productId) {
    const pack=await loadProductFactPack(workspaceId,input.productId,brief,typeof p.productSkuKey==='string'?p.productSkuKey:undefined,client);
    if(p.draftFirstVersion!==1)requireProductFactPack(pack);
    if(pack.fingerprint!==p.productFactPackFingerprint)throw new HttpError(409,'PRODUCT_FACT_CHANGED','商品事实已变化，未预留新的生成费用');
    productFactPack=pack;
  }
  if (!brief.revision || brief.revision !== p.productBriefRevision) throw new HttpError(409, 'GENERATION_INPUT_CHANGED', '商品或复刻资料已变化，请重新确认');
  const imageAssetIds = brief.imageAssetIds.length ? [...brief.imageAssetIds]
    : isRecordLike(mainImage) && typeof mainImage.assetId === 'string' ? [mainImage.assetId] : [];
  if (!imageAssetIds.length) throw new HttpError(409, 'GENERATION_INPUT_IMAGE_REQUIRED', '参考图尚未持久保存，请重新确认商品参考图');
  const images = await client.query(
    `SELECT id FROM assets WHERE workspace_id=$1 AND id=ANY($2::uuid[]) AND status='ready' AND deleted_at IS NULL
      AND asset_type='image' AND mime_type IN ('image/png','image/jpeg','image/webp') AND byte_size>0 AND byte_size<=8388608
      AND source_asset_id IS NULL AND COALESCE(metadata->>'kind','') NOT IN ('analysis-frame','appeal-private') FOR SHARE`, [workspaceId, imageAssetIds]);
  if (images.rowCount !== imageAssetIds.length) throw new HttpError(409, 'GENERATION_INPUT_IMAGE_REQUIRED', '参考图已不可用，请重新确认');
  const reference = await loadFissionReference(workspaceId, String(p.analysisTaskId), client);
  requireReferenceQuality(reference.evidence, p.referenceQualityPolicyVersion);
  if (reference.evidence.inputAssetId !== source.assetId || reference.evidence.videoId !== source.videoId) {
    throw new HttpError(409, 'GENERATION_INPUT_CHANGED', '参考视频理解与当前文件不一致');
  }
  let outputQualityPolicy:OutputQualityPolicy|undefined;
  if (p.videoGenerationPlan !== undefined) {
    const plans = originalPlanValues(p.confirmedStoryboard).map(value => (p.draftFirstVersion===1?validateStoryboardExecution:validateOriginalPlan)(value, brief, '', [], Number(p.durationSeconds), p.recreationOptions));
    assertVideoGenerationPlan(p.videoGenerationPlan, plans, await storyboardVideoModel(workspaceId, client));
  }
  if(p.outputQualityPolicyVersion===1) {
    if(imageAssetIds.length>4)throw new HttpError(409,'OUTPUT_REVIEW_PRODUCT_IMAGES_INVALID');
    const plans=originalPlanValues(p.confirmedStoryboard);
    if(!plans.length||plans.some(plan=>!isRecordLike(plan)||!Array.isArray(plan.shots)))throw new HttpError(409,'OUTPUT_REVIEW_STORYBOARD_REQUIRED');
    outputQualityPolicy=await captureOutputQualityPolicy(plans as {shots:unknown[]}[],workspaceId,typeof p.storyboardTaskId==='string'?p.storyboardTaskId:undefined,client);
    const confirmedPolicy=p.outputQualityPolicy;
    if(!isRecordLike(confirmedPolicy)||!isDeepStrictEqual(confirmedPolicy,outputQualityPolicy))
      throw new HttpError(409,'OUTPUT_REVIEW_CONFIG_CHANGED','复核模型或调用上限在计划确认后变化，请重新确认；未预留生成费用');
  }
  return { version: 1, source, brief, method: validateCreativeMethod(reference.method), evidence: reference.evidence,
    analysisTaskId: String(p.analysisTaskId), imageAssetIds, ...(productFactPack?{productFactPack}:{}),...(outputQualityPolicy?{outputQualityPolicy}:{}) };
}

export async function restoreGenerationInput(workspaceId: string, value: unknown): Promise<Awaited<ReturnType<typeof prepareOriginal>>> {
  if (!isRecordLike(value) || value.version !== 1 || !isRecordLike(value.source) || !isRecordLike(value.evidence)
    || !Array.isArray(value.imageAssetIds) || !value.imageAssetIds.length || typeof value.analysisTaskId !== 'string') {
    throw new HttpError(409, 'GENERATION_INPUT_SNAPSHOT_INVALID', '任务输入快照无效，已停止提交视频');
  }
  const snapshot = value as unknown as InputSnapshot;
  return { source: snapshot.source, brief: validateProductBrief(snapshot.brief, { allowNoUploads: true }),
    method: validateCreativeMethod(snapshot.method), evidence: snapshot.evidence, revision: String(snapshot.evidence.transcriptRevision),
    analysisTaskId: snapshot.analysisTaskId, images: await readProductImages(workspaceId, snapshot.imageAssetIds) };
}

export async function assertAssetNotGenerating(client: PoolClient, workspaceId: string, assetId: string) {
  const active = await client.query(
    `SELECT 1 FROM generation_tasks WHERE workspace_id=$1 AND status IN ('queued','running')
      AND (input_snapshot->'imageAssetIds' ? $2 OR input_snapshot->'source'->>'assetId'=$2) LIMIT 1`,
    [workspaceId, assetId]);
  if (active.rowCount) throw new HttpError(409, 'ASSET_IN_GENERATION', '该文件正用于生成任务，请在任务结束后删除或停用');
}
