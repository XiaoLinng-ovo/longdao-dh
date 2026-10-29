import type { PoolClient } from 'pg';
import { query } from '../infrastructure/postgres.js';
import { HttpError } from '../infrastructure/http.js';
import { isRecordLike } from '../workers/generation-output.js';
import type { ProofreadResult } from '../skills/transcript-proofread/index.js';

export async function loadTranscriptReview(workspaceId: string, taskId: string, client?: PoolClient) {
  const execute = client ? client.query.bind(client) : query;
  const result = await execute<{ id: string; parameters: Record<string, unknown> }>(`SELECT gv.id,gv.parameters
    FROM generation_versions gv JOIN generation_tasks gt ON gt.id=gv.task_id AND gt.workspace_id=gv.workspace_id
    WHERE gv.workspace_id=$1 AND gv.task_id=$2 AND gt.status='succeeded' AND gt.task_type='frame-analysis'
      AND gv.origin<>'manual-edit' ORDER BY gv.version DESC LIMIT 1`, [workspaceId, taskId]);
  const base = result?.rows[0], evidence = base?.parameters.analysisEvidence;
  if (!base || !isRecordLike(evidence) || evidence.audioAnalyzed !== true || !isRecordLike(evidence.asrTranscript) || !Array.isArray(evidence.asrTranscript.segments) || !evidence.asrTranscript.segments.length) {
    throw new HttpError(404, 'TRANSCRIPT_NOT_FOUND', '尚无可核查的语音转文字结果，请重新分析原视频');
  }
  const saved = await execute<{ id: string; transcript: Record<string, unknown>; confirmedBy: string; confirmedAt: string }>(`SELECT id,transcript,confirmed_by AS "confirmedBy",created_at AS "confirmedAt"
    FROM fission_transcript_reviews WHERE workspace_id=$1 AND analysis_task_id=$2 AND analysis_version_id=$3
    ORDER BY created_at DESC LIMIT 1`, [workspaceId, taskId, base.id]);
  const review = saved?.rows[0];
  const proofreads = await execute<{ id: string; result: ProofreadResult }>(`SELECT id,result FROM fission_transcript_proofreads
    WHERE workspace_id=$1 AND analysis_task_id=$2 AND analysis_version_id=$3 ORDER BY created_at DESC LIMIT 1`, [workspaceId, taskId, base.id]);
  const proofread = proofreads?.rows[0];
  const draft = proofread?.result.transcript ?? evidence.transcript ?? evidence.asrTranscript;
  return { base, evidence, review, draft, data: {
    analysisVersionId: base.id, revision: review?.id ?? null, confirmed: Boolean(review),
    duration: Number(evidence.durationSeconds), transcript: review?.transcript ?? draft,
    asrTranscript: evidence.asrTranscript,
    proofread: proofread?.result.report ?? evidence.transcriptProofread ?? null,
    proofreadRevision: proofread?.id ?? null,
    transcriptSource: review ? 'confirmed' : proofread || evidence.transcriptProofread ? 'proofread' : 'asr',
    reviewRequired: evidence.transcriptReviewRequired === true, confirmedAt: review?.confirmedAt,
  } };
}
