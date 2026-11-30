import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { withTransaction } from '../infrastructure/postgres.js';
import { generationExecutionToken } from '../infrastructure/generation-execution.js';
import { HttpError } from '../infrastructure/http.js';
import { validVideoQuoteEvidence, type VideoQuoteEvidence } from '../infrastructure/ai-providers/video-quote-evidence.js';

export async function recordOriginalVideoQuote(input: { workspaceId: string; taskId: string; attemptId: string; evidence: VideoQuoteEvidence }) {
  if (!validVideoQuoteEvidence(input.evidence)) throw new HttpError(409,'VIDEO_QUOTE_EVIDENCE_INVALID','报价证据格式不受支持，尚未提交镜头生成');
  await withTransaction(async c => {
    const task = (await c.query('SELECT status,execution_token,parameters FROM generation_tasks WHERE workspace_id=$1 AND id=$2 FOR SHARE', [input.workspaceId,input.taskId])).rows[0];
    const token = generationExecutionToken();
    if (!task || task.status !== 'running' || (token && task.execution_token !== token)) throw new HttpError(409,'GENERATION_EXECUTION_REPLACED','任务已停止或执行权已转移，尚未提交新镜头');
    if (task.parameters?.videoQuoteJournalVersion !== 1) throw new HttpError(409,'VIDEO_QUOTE_POLICY_REQUIRED','任务缺少报价留存策略，尚未提交镜头生成');
    const attempt = (await c.query('SELECT a.status,a.request_snapshot FROM original_shot_attempts a JOIN fission_original_shots s ON s.id=a.shot_id AND s.current_attempt_id=a.id WHERE a.id=$1 AND s.workspace_id=$2 AND s.task_id=$3 FOR UPDATE OF a', [input.attemptId,input.workspaceId,input.taskId])).rows[0];
    if (!attempt || attempt.status !== 'prepared' || !attempt.request_snapshot) throw new HttpError(409,'VIDEO_SUBMISSION_UNCERTAIN','镜头已由其他执行者提交或状态不明确，已阻止重复提交');
    if (attempt.request_snapshot.model !== input.evidence.request.model || attempt.request_snapshot.seconds !== input.evidence.request.duration_seconds
      || !['720x1280','1280x720'].includes(attempt.request_snapshot.size) || input.evidence.request.resolution !== '720p'
      || input.evidence.request.operation !== 'image-to-video')
      throw new HttpError(409,'VIDEO_QUOTE_REQUEST_CHANGED','报价参数与冻结镜头请求不一致，尚未提交生成');
    const count = (await c.query('SELECT count(*)::int AS n FROM original_video_quote_observations WHERE task_id=$1 AND attempt_id=$2', [input.taskId,input.attemptId])).rows[0].n;
    if (count >= 16) throw new HttpError(409,'VIDEO_QUOTE_OBSERVATION_LIMIT','当前镜头报价记录达到上限，已停止继续提交');
    const id = randomUUID();
    const snapshot = attempt.request_snapshot;
    await c.query('INSERT INTO original_video_quote_observations(id,workspace_id,task_id,attempt_id,origin_observation_id,evidence,source_config_id,source_revision,request_snapshot_sha256) VALUES($1,$2,$3,$4,$1,$5::jsonb,$6,$7,$8)',
      [id,input.workspaceId,input.taskId,input.attemptId,JSON.stringify(input.evidence),snapshot.sourceConfigId??null,snapshot.sourceRevision??null,createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')]);
  });
}

export async function copyOriginalVideoQuotes(c: PoolClient, workspaceId: string, fromTask: string, toTask: string, fromAttempt: string, toAttempt: string) {
  // Copies retain their immutable origin identity. They are not additional charges.
  await c.query('INSERT INTO original_video_quote_observations(workspace_id,task_id,attempt_id,origin_observation_id,evidence,created_at,source_config_id,source_revision,request_snapshot_sha256) '
    + 'SELECT q.workspace_id,t.id,$5,q.origin_observation_id,q.evidence,q.created_at,q.source_config_id,q.source_revision,q.request_snapshot_sha256 FROM original_video_quote_observations q '
    + 'JOIN generation_tasks t ON t.id=$3 AND t.workspace_id=q.workspace_id '
    + 'WHERE q.workspace_id=$1 AND q.task_id=$2 AND q.attempt_id=$4 ON CONFLICT(task_id,attempt_id,origin_observation_id) DO NOTHING',
    [workspaceId,fromTask,toTask,fromAttempt,toAttempt]);
}
