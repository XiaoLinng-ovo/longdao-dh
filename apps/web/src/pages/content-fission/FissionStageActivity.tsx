import { CheckCircle2, Clock3, LoaderCircle, Smartphone, XCircle } from 'lucide-react';
import './fission-stage-activity.css';

export type FissionStage = 'analysis' | 'transcript' | 'storyboard' | 'generate';
export type FissionStageTask = { id: string; status: string; progress: number; error?: string; variant?: number };
export type FissionStageState = { tasks: FissionStageTask[]; paused?: boolean };
const names: Record<FissionStage, string> = {
  analysis: '原视频画面分析', transcript: '口播转写与镜头匹配', storyboard: 'AI 分镜生成', generate: '裂变视频生成',
};

export function FissionStageActivity({ stage, state, loading = false }: {
  stage: FissionStage; state?: FissionStageState; loading?: boolean;
}) {
  const tasks = state?.tasks ?? [];
  if (!tasks.length && !loading) return null;
  const running = tasks.some(t => t.status === 'running');
  const queued = tasks.some(t => t.status === 'queued');
  const failed = tasks.filter(t => t.status === 'failed');
  const completed = tasks.filter(t => t.status === 'succeeded').length;
  const done = tasks.length > 0 && completed === tasks.length;
  const phase = running ? 'running' : queued ? 'queued' : failed.length ? 'failed' : done ? 'succeeded' : tasks.length ? 'cancelled' : 'submitting';
  const progress = tasks.length ? Math.floor(tasks.reduce((sum, t) => sum + (t.status === 'succeeded' ? 100 :
    t.status === 'running' && Number.isFinite(t.progress) ? Math.max(0, Math.min(99, t.progress)) : 0), 0) / tasks.length) : 0;
  const label = phase === 'running' ? names[stage] + '中' : phase === 'queued' ? (state?.paused ? '已暂停，等待恢复派发' : '已排队，等待处理') :
    phase === 'submitting' ? '正在提交' + names[stage] : phase === 'failed' ? (completed ? '部分完成，存在失败任务' : names[stage] + '失败') :
    phase === 'succeeded' ? names[stage] + '已完成' : '已停止';
  const Icon = phase === 'running' || phase === 'submitting' ? LoaderCircle : phase === 'succeeded' ? CheckCircle2 : phase === 'failed' ? XCircle : Clock3;
  const showProgress = running || queued || done;
  return <section className="fission-stage-activity" data-state={phase} data-testid={'content.stage.' + stage} aria-label={names[stage] + '任务状态'}>
    <div className="fission-stage-heading" role="status" aria-live="polite" aria-atomic="true">
      <Icon size={17} aria-hidden="true" className={running || phase === 'submitting' ? 'stage-spinner' : undefined} />
      <strong>{label}</strong>
      {tasks.length > 1 && <span>已完成 {completed}/{tasks.length}{stage === 'generate' ? ' 版' : ' 项'}</span>}
      {showProgress && <b>{progress}%</b>}
    </div>
    {showProgress && <div className="fission-stage-progress" role="progressbar" aria-label={names[stage] + '进度'} aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
      <span style={{ width: progress + '%' }} />
      {running && <i style={{ left: Math.max(2, Math.min(98, progress)) + '%' }}><Smartphone size={19} aria-hidden="true" /></i>}
    </div>}
    {failed.map(t => <p className="fission-stage-error" key={t.id}>
      {tasks.length > 1 && t.variant ? '第 ' + t.variant + ' 版：' : ''}{t.error || '任务失败，请重试失败项'}
    </p>)}
  </section>;
}
