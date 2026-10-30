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
