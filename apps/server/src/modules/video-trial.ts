import type { PoolClient } from 'pg';
import { HttpError } from '../infrastructure/http.js';

export const ordinaryVideoDuration = 5;
export const adminVideoDurations = [5, 15, 30, 45, 60, 120, 180];

export async function videoTrialUsage(client: PoolClient, userId: string, workspaceId: string) {
  const row = (await client.query<{ role: string; enabled: boolean; limit: number; used: number; reserved: number }>(`
    SELECT m.role,COALESCE(p.can_generate_video,true) AS enabled,
      LEAST(COALESCE(p.video_generation_limit,3),3) AS limit,COALESCE(p.video_generation_used,0) AS used,
      COALESCE((SELECT sum(r.units) FROM video_generation_reservations r WHERE r.user_id=m.user_id AND r.status='reserved' AND NOT r.legacy),0)::int AS reserved
    FROM memberships m LEFT JOIN user_access_policies p ON p.user_id=m.user_id WHERE m.user_id=$1 AND m.workspace_id=$2`,
  [userId, workspaceId])).rows[0];
  if (!row || row.role === 'platform_admin') return null;
  return { ...row, remaining: Math.max(0, row.limit - row.used - row.reserved), durationSeconds: ordinaryVideoDuration };
}

export function requireTrialAllowance(usage: Awaited<ReturnType<typeof videoTrialUsage>>, count = 1) {
  if (!usage) return;
  if (!usage.enabled) throw new HttpError(403, 'VIDEO_GENERATION_DISABLED', '管理员已关闭当前账号的视频生成权限');
  if (count > usage.remaining) throw new HttpError(429, 'VIDEO_GENERATION_QUOTA_EXCEEDED',
    usage.reserved > 0 ? `当前还有 ${usage.remaining} 次可用，进行中的视频任务暂占 ${usage.reserved} 次；失败后释放` : '三次成功视频生成额度已用完，请联系平台管理员');
}
