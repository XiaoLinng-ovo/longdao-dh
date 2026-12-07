import { query } from '../infrastructure/postgres.js';
import { HttpError } from '../infrastructure/http.js';
import { assertGenerationExecution, generationExecutionToken } from '../infrastructure/generation-execution.js';
import { assertRestoreTaskAccess } from '../infrastructure/account-closure-access.js';

export async function assertGenerationAccess(taskId:string,workspaceId:string) {
  await assertRestoreTaskAccess(taskId);
  await assertGenerationExecution(taskId, workspaceId);
  const allowed=await query(`SELECT 1 FROM generation_tasks t JOIN workspaces w ON w.id=t.workspace_id JOIN organizations o ON o.id=w.organization_id
    JOIN users u ON u.id=t.created_by
    LEFT JOIN user_access_policies p ON p.user_id=t.created_by LEFT JOIN memberships m ON m.user_id=t.created_by AND m.workspace_id=t.workspace_id
    WHERE t.id=$1 AND t.workspace_id=$2 AND t.status='running' AND o.status='active'
    AND u.lifecycle_status='active' AND COALESCE(p.status,'active')='active' AND COALESCE(p.can_use_platform,true)
    AND m.status='active'
    AND (m.role='platform_admin' AND EXISTS(SELECT 1 FROM platform_administrators a WHERE a.user_id=t.created_by)
      OR EXISTS(SELECT 1 FROM billing_accounts b WHERE b.organization_id=w.organization_id AND b.status='active' AND b.subscription_until>now()))`,[taskId,workspaceId]);
  if(!allowed?.rowCount) throw new HttpError(403,'TASK_ENTERPRISE_ACCESS_REVOKED','任务已停止，或企业及创建者的权限已撤销');
}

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
  await assertGenerationAccess(taskId,workspaceId);
  const result = await query(
    `UPDATE generation_tasks SET progress=$3,
      provider_result=jsonb_set(COALESCE(provider_result,'{}'::jsonb),'{metadata}',
        COALESCE(provider_result->'metadata','{}'::jsonb) || $4::jsonb), updated_at=now()
      WHERE id=$1 AND workspace_id=$2 AND status='running' AND ($5::uuid IS NULL OR execution_token=$5) RETURNING id`,
    [taskId, workspaceId, progressPercentage(info), JSON.stringify({ progressInfo: info }), generationExecutionToken()],
  );
  if (!result?.rowCount) throw new Error('任务已停止，停止后续处理');
}

// Stage changes do not erase already measured work (including retry checkpoints).
export async function saveGenerationStage(taskId: string, workspaceId: string, stage: string) {
  await assertGenerationAccess(taskId,workspaceId);
  const result = await query(`UPDATE generation_tasks SET provider_result=jsonb_set(COALESCE(provider_result,'{}'::jsonb),'{metadata}',
    COALESCE(provider_result->'metadata','{}'::jsonb) || jsonb_build_object('progressInfo',
      COALESCE(provider_result->'metadata'->'progressInfo','{"kind":"indeterminate"}'::jsonb) || jsonb_build_object('stage',$3::text))),
    updated_at=now() WHERE id=$1 AND workspace_id=$2 AND status='running'
    AND ($4::uuid IS NULL OR execution_token=$4) RETURNING id`, [taskId, workspaceId, stage, generationExecutionToken()]);
  if (!result?.rowCount) throw new Error('任务已停止，停止后续处理');
}

export function referenceAnalysisProgress(stage: 'reading' | 'transcribing' | 'proofreading' | 'matching' | 'analyzing' | 'saving', transcribeAudio: boolean): MeasuredProgress {
  const names = { reading: '读取参考视频与抽帧', transcribing: '识别参考视频口播', proofreading: '核查口播内容',
    matching: '等待参考视频理解结果', analyzing: '等待参考视频理解结果', saving: '校验完成，正在保存参考信息' };
  const completed = { reading: 0, transcribing: 1, proofreading: 2, matching: 3, analyzing: transcribeAudio ? 3 : 1, saving: transcribeAudio ? 4 : 2 };
  return { kind: 'units', stage: names[stage], completed: completed[stage], total: transcribeAudio ? 5 : 3, unit: '步' };
}

export function storyboardProgress(variant: number, count: number, phase: 'concept' | 'script' | 'audit' | 'checked', stage?: string): MeasuredProgress {
  if (!Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(variant) || variant < 1 || variant > count) throw new Error('Invalid storyboard progress counters');
  const offsets = { concept: 0, script: 1, audit: 2, checked: 3 };
  const names = { concept: '正在构思创意方案', script: '正在生成完整脚本', audit: '正在核对成稿商品事实', checked: '已完成脚本核对' };
  return { kind: 'units', stage: stage ?? `第 ${variant}/${count} 版：${names[phase]}`, completed: (variant - 1) * 3 + offsets[phase], total: count * 3 + 1, unit: '步' };
}
