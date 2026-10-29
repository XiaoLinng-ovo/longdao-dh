import { query } from '../infrastructure/postgres.js';
import { speechConfig } from '../infrastructure/ai-providers/speech.js';
import { readSourceVideo } from './video-frame-analysis.js';
import { isRecordLike } from '../workers/generation-output.js';
import { loadTranscriptReview } from './transcript-review-service.js';

export async function prepareSourceRemix(workspaceId: string, sourceId: string, analysisTaskId: unknown, productId?: string | null) {
  if (typeof analysisTaskId !== 'string' || !/^[0-9a-f-]{36}$/i.test(analysisTaskId)) throw new Error('请先完成口播与镜头分析，再生成原素材剪辑视频');
  const checked = await loadTranscriptReview(workspaceId, analysisTaskId);
  if (checked.evidence.transcriptReviewRequired === true && !checked.review) throw new Error('请先核查并确认语音转文字，再生成分镜');
  const evidence: Record<string, unknown> = { ...checked.evidence, ...(checked.review ? { transcript: checked.review.transcript, transcriptRevision: checked.review.id, transcriptConfirmed: true } : {}) };
  if (!isRecordLike(evidence) || !isRecordLike(evidence.transcript) || !Array.isArray(evidence.transcript.segments) || !evidence.transcript.segments.length) throw new Error('缺少已完成的原口播转写与时间戳，请先执行口播与镜头分析');
  const source = await readSourceVideo(workspaceId, sourceId);
  if (evidence.videoId !== source.videoId || evidence.inputAssetId !== source.assetId) throw new Error('分析结果与当前原视频不一致，请重新分析当前素材');
  if (productId && source.productId && productId !== source.productId) throw new Error('原视频关联商品与当前商品不一致');
  const speech = await speechConfig(workspaceId, 'speech');
  const output = checked.base.parameters.aiStructuredOutput;
  const trustedEvidence: Record<string, unknown> = { ...evidence, shotMatches: isRecordLike(output) ? output.shots : undefined };
  return { source, evidence: trustedEvidence, speech };
}

export async function loadRemixStoryboard(workspaceId: string, taskId: unknown, analysisTaskId: unknown, videoId: string, transcriptRevision?: unknown) {
  if (typeof taskId !== 'string' || !/^[0-9a-f-]{36}$/i.test(taskId)) throw new Error('请先生成并确认当前原视频的分镜脚本');
  const result = await query<{ parameters: Record<string, unknown> }>(`SELECT gv.parameters FROM generation_versions gv
    JOIN generation_tasks gt ON gt.id=gv.task_id AND gt.workspace_id=gv.workspace_id
    WHERE gv.workspace_id=$1 AND gv.task_id=$2 AND gt.status='succeeded' AND gt.task_type='storyboard'
      AND gv.origin<>'manual-edit' ORDER BY gv.version DESC LIMIT 1`, [workspaceId, taskId]);
  const params = result?.rows[0]?.parameters;
  if (!params || params.renderMode !== 'source-remix' || params.analysisTaskId !== analysisTaskId || (params.transcriptRevision ?? null) !== (transcriptRevision ?? null) ||
      !isRecordLike(params.sourceContext) || params.sourceContext.videoId !== videoId || !isRecordLike(params.aiStructuredOutput)) {
    throw new Error('分镜与当前原视频或口播分析不一致，请重新生成分镜');
  }
  return params.aiStructuredOutput;
}
