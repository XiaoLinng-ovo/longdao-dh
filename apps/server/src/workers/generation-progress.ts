import { query } from '../infrastructure/postgres.js';

export type MeasuredProgress = { kind: 'indeterminate'; stage: string } |
  { kind: 'units'; stage: string; completed: number; total: number; unit: string; currentPercent?: number };

export function progressPercentage(info: MeasuredProgress): number {
  if (info.kind === 'indeterminate') return 0;
  if (!Number.isFinite(info.completed) || !Number.isFinite(info.total) || info.total <= 0 || info.completed < 0 || info.completed > info.total) {
    throw new Error('Invalid measured progress counters');
  }
  if (info.currentPercent !== undefined && (!Number.isFinite(info.currentPercent) || info.currentPercent < 0 || info.currentPercent > 100)) throw new Error('Invalid provider progress');
  const current = info.completed < info.total ? (info.currentPercent ?? 0) / 100 : 0;
  return Math.floor((info.completed + current) / info.total * 100);
}

export async function saveGenerationProgress(taskId: string, workspaceId: string, info: MeasuredProgress) {
  const result = await query(
    `UPDATE generation_tasks SET progress=$3,
      provider_result=jsonb_set(COALESCE(provider_result,'{}'::jsonb),'{metadata}',
        COALESCE(provider_result->'metadata','{}'::jsonb) || $4::jsonb), updated_at=now()
      WHERE id=$1 AND workspace_id=$2 AND status='running' RETURNING id`,
    [taskId, workspaceId, progressPercentage(info), JSON.stringify({ progressInfo: info })],
  );
  if (!result?.rowCount) throw new Error('任务已停止，停止后续处理');
}

// Stage changes do not erase already measured work (including retry checkpoints).
export async function saveGenerationStage(taskId: string, workspaceId: string, stage: string) {
  const result = await query(`UPDATE generation_tasks SET provider_result=jsonb_set(COALESCE(provider_result,'{}'::jsonb),'{metadata}',
    COALESCE(provider_result->'metadata','{}'::jsonb) || jsonb_build_object('progressInfo',
      COALESCE(provider_result->'metadata'->'progressInfo','{"kind":"indeterminate"}'::jsonb) || jsonb_build_object('stage',$3::text))),
    updated_at=now() WHERE id=$1 AND workspace_id=$2 AND status='running' RETURNING id`, [taskId, workspaceId, stage]);
  if (!result?.rowCount) throw new Error('任务已停止，停止后续处理');
}

export function referenceAnalysisProgress(stage: 'reading' | 'transcribing' | 'proofreading' | 'matching' | 'analyzing' | 'saving', transcribeAudio: boolean): MeasuredProgress {
  const names = { reading: '读取参考视频与抽帧', transcribing: '识别参考视频口播', proofreading: '核查口播内容',
    matching: '等待参考视频理解结果', analyzing: '等待参考视频理解结果', saving: '校验完成，正在保存参考信息' };
  const completed = { reading: 0, transcribing: 1, proofreading: 2, matching: 3, analyzing: transcribeAudio ? 3 : 1, saving: transcribeAudio ? 4 : 2 };
  return { kind: 'units', stage: names[stage], completed: completed[stage], total: transcribeAudio ? 5 : 3, unit: '步' };
}
