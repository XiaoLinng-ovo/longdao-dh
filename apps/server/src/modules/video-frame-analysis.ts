import { randomUUID,createHash } from 'node:crypto';
import { query } from '../infrastructure/postgres.js';
import { getObjectStorage } from '../infrastructure/storage.js';
import { MAX_VIDEO_BYTES } from '../infrastructure/video-ingest.js';
import { extractVideoFrames,validateReferenceFrameSampling,type ReferenceFrameSampling } from '../infrastructure/video-frames.js';
import { isRecordLike } from '../workers/generation-output.js';
import { planReferenceVisuals, referenceVisualPolicyVersion } from '../infrastructure/reference-visual-policy.js';
import { planAdaptiveReferenceVisuals,validateReferenceSceneSurvey,type ReferenceSceneSurvey } from '../infrastructure/reference-scene-survey.js';
import {planMotionReferenceVisuals,validateReferenceMotionSurvey,type ReferenceMotionSurvey} from '../infrastructure/reference-motion-survey.js';

export async function resolveSourceVideo(workspaceId: string, sourceId: string) {
  const found = await query<{ videoId: string; assetId: string; productId: string | null; reviewStatus: string; bucket: string; objectKey: string }>(`
    SELECT v.id AS "videoId", v.product_id AS "productId", v.review_status AS "reviewStatus", a.id AS "assetId", a.bucket, a.object_key AS "objectKey"
    FROM video_materials v JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id
    WHERE v.workspace_id=$1 AND (v.id::text=$2 OR v.metadata->>'originalSourceId'=$2)
      AND v.metadata->>'archivedAt' IS NULL AND a.status='ready' AND a.deleted_at IS NULL
      AND a.asset_type='video' AND a.mime_type LIKE 'video/%' AND a.byte_size>0
    ORDER BY (v.id::text=$2) DESC, v.created_at DESC LIMIT 1`, [workspaceId, sourceId]);
  const source = found?.rows[0];
  if (!source?.bucket || !source.objectKey) {
    throw Object.assign(new Error('所选素材尚无可读取的原视频文件，请先在短视频素材中下载或上传原视频；网页链接和封面不能用于画面分析'), { code: 'SOURCE_VIDEO_FILE_REQUIRED' });
  }
  return source;
}

export async function readSourceVideo(workspaceId: string, sourceId: string) {
  const source = await resolveSourceVideo(workspaceId, sourceId);
  const storage = getObjectStorage();
  const bytes = await storage.readObject(source.bucket, source.objectKey, MAX_VIDEO_BYTES);
  return { ...source, bytes };
}

type FrameEvidence = { analysisBasis: string; videoId: string; inputAssetId: string; durationSeconds: number; width: number; height: number;
  frames: { assetId: string; timestampSeconds: number }[]; audioAnalyzed: boolean; hasAudioTrack: boolean; visualPolicyVersion?: number;sceneSurvey?:ReferenceSceneSurvey;motionSurvey?:ReferenceMotionSurvey;frameSampling?:ReferenceFrameSampling };

async function restoreFrames(workspaceId: string, source: Awaited<ReturnType<typeof resolveSourceVideo>>, checkpoint: unknown, windowed = false,samplingVersion=1,sourceSha256?:string,motionEnabled=false) {
  if (!isRecordLike(checkpoint) || checkpoint.videoId !== source.videoId || checkpoint.inputAssetId !== source.assetId ||
      !Array.isArray(checkpoint.frames) || !checkpoint.frames.length || checkpoint.frames.length > (windowed ? 180 : 16) ||
      (windowed && checkpoint.visualPolicyVersion !== (samplingVersion===2?2:referenceVisualPolicyVersion)) ||
      !Number.isFinite(checkpoint.durationSeconds) || typeof checkpoint.hasAudioTrack !== 'boolean') return null;
  const evidence = checkpoint as FrameEvidence;
  if(evidence.frameSampling!==undefined){
    try{if(samplingVersion!==2)return null;validateReferenceFrameSampling(evidence.frameSampling,sourceSha256!);}catch{return null;}
  }
  if (windowed) {
    const survey=evidence.sceneSurvey;
    let expected:number[];
    try{
      if(!motionEnabled&&evidence.motionSurvey)return null;
      const motion=motionEnabled?validateReferenceMotionSurvey(evidence.motionSurvey,evidence.durationSeconds,sourceSha256!):undefined;
      expected=(motion?planMotionReferenceVisuals(evidence.durationSeconds,validateReferenceSceneSurvey(survey,evidence.durationSeconds,sourceSha256!).boundaries,motion):samplingVersion===2?planAdaptiveReferenceVisuals(evidence.durationSeconds,validateReferenceSceneSurvey(survey,evidence.durationSeconds,sourceSha256!).boundaries):planReferenceVisuals(evidence.durationSeconds)).flatMap(window=>window.timestamps);
    }
    catch{return null;}
    if (expected.length !== evidence.frames.length || expected.some((time,i) => time !== evidence.frames[i].timestampSeconds)) return null;
  }
  const assets = await query<{ id: string; bucket: string; objectKey: string; frameSampling:unknown }>(`SELECT id,bucket,object_key AS "objectKey",metadata->'frameSampling' AS "frameSampling" FROM assets
    WHERE workspace_id=$1 AND source_asset_id=$2 AND id::text=ANY($3::text[]) AND status='ready'
      AND deleted_at IS NULL AND metadata->>'kind'='analysis-frame'`, [workspaceId, source.assetId, evidence.frames.map(f=>f.assetId)]);
  const byId = new Map(assets?.rows.map(row=>[row.id,row]));
  if (byId.size !== evidence.frames.length) return null;
  try{
    for(const object of byId.values()){
      const hasSampling=object.frameSampling!==null&&object.frameSampling!==undefined;
      if(hasSampling!==(evidence.frameSampling!==undefined))return null;
      if(hasSampling&&JSON.stringify(validateReferenceFrameSampling(object.frameSampling,sourceSha256!))!==
        JSON.stringify(validateReferenceFrameSampling(evidence.frameSampling,sourceSha256!)))return null;
    }
  }catch{return null;}
  try {
    const visualFrames = await Promise.all(evidence.frames.map(async frame=>{
      const object = byId.get(frame.assetId)!;
      const bytes = await getObjectStorage().readObject(object.bucket,object.objectKey,2*1024*1024);
      return {timestampSeconds:frame.timestampSeconds,dataUrl:`data:image/jpeg;base64,${bytes.toString('base64')}`};
    }));
    return { visualFrames, evidence };
  } catch { return null; }
}

export async function prepareVideoFrameAnalysis(workspaceId: string, taskId: string, sourceId: string, adaptive = false, checkpoint?: unknown, windowed = false,samplingVersion=1,motionEnabled=false) {
  const source = await resolveSourceVideo(workspaceId, sourceId);
  const storage = getObjectStorage();
  const bytes = await storage.readObject(source.bucket,source.objectKey,MAX_VIDEO_BYTES);
  const restored = adaptive ? await restoreFrames(workspaceId,source,checkpoint,windowed,samplingVersion,samplingVersion===2?createHash('sha256').update(bytes).digest('hex'):undefined,motionEnabled) : null;
  if (restored) return { ...restored, sourceBytes:bytes, framesReused:true };
  const decoded = await extractVideoFrames(bytes, adaptive, windowed,samplingVersion,motionEnabled);
  const frames: { assetId: string; timestampSeconds: number }[] = [];
  const visualFrames: { dataUrl: string; timestampSeconds: number }[] = [];
  for (const frame of decoded.frames) {
    const assetId = randomUUID();
    const key = `${workspaceId}/analysis/${taskId}/${assetId}.jpg`;
    const uploaded = await storage.putObject({ objectKey: key, body: frame.buffer, mimeType: 'image/jpeg' });
    try {
      await query(`INSERT INTO assets(id,workspace_id,storage_provider,bucket,object_key,asset_type,mime_type,byte_size,status,source_asset_id,metadata)
        VALUES($1,$2,$3,$4,$5,'thumbnail','image/jpeg',$6,'ready',$7,$8::jsonb)`,
      [assetId, workspaceId, storage.storageProvider, uploaded.bucket, key, frame.buffer.length, source.assetId,
        JSON.stringify({ kind: 'analysis-frame', taskId, timestampSeconds: frame.timestampSeconds,...(decoded.frameSampling?{frameSampling:decoded.frameSampling}:{}) })]);
    } catch (error) {
      await storage.deleteObject(uploaded.bucket, key);
      throw error;
    }
    frames.push({ assetId, timestampSeconds: frame.timestampSeconds });
    visualFrames.push({ timestampSeconds: frame.timestampSeconds, dataUrl: `data:image/jpeg;base64,${frame.buffer.toString('base64')}` });
  }
  return {
    visualFrames,
    sourceBytes: bytes,
    framesReused:false,
    evidence: { analysisBasis: 'video-frames', videoId: source.videoId, inputAssetId: source.assetId,
      durationSeconds: decoded.durationSeconds, width: decoded.width, height: decoded.height, frames, audioAnalyzed: false, hasAudioTrack: decoded.hasAudioTrack,
      ...(decoded.frameSampling?{frameSampling:decoded.frameSampling}:{}),
      ...(windowed ? {visualPolicyVersion:samplingVersion===2?2:referenceVisualPolicyVersion,...(decoded.sceneSurvey?{sceneSurvey:decoded.sceneSurvey}:{}),...(decoded.motionSurvey?{motionSurvey:decoded.motionSurvey}:{})} : {}) },
  };
}

export async function analysisFramePreviews(workspaceId: string, taskId: string) {
  const result = await query<{ id: string; bucket: string; objectKey: string; timestampSeconds: number }>(`
    SELECT id,bucket,object_key AS "objectKey",(metadata->>'timestampSeconds')::float AS "timestampSeconds"
    FROM assets WHERE workspace_id=$1 AND status='ready' AND deleted_at IS NULL
      AND metadata->>'kind'='analysis-frame' AND metadata->>'taskId'=$2
    ORDER BY created_at DESC LIMIT 4`, [workspaceId, taskId]);
  return (result?.rows ?? []).map(row => ({ assetId: row.id, timestampSeconds: row.timestampSeconds,
    url: '/api/v1/assets/' + encodeURIComponent(row.id) + '/content' }));
}
