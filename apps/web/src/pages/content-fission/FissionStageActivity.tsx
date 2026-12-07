import { CheckCircle2, Clock3, LoaderCircle, XCircle } from 'lucide-react';
import { LoadingProgress } from '../../components/LoadingProgress';
import { taskProgress } from '../../components/task-progress';
import './fission-stage-activity.css';

export type FissionStage = 'analysis' | 'transcript' | 'storyboard' | 'generate';
export type FissionStageTask = { id: string; status: string; progress: number; progressInfo?: unknown; error?: string; errorCode?: string; variant?: number;
  referenceCoverage?: {mode:string;omittedSegments:number}|null;
  referenceAnalysis?: {status:string;basis:string;warnings:string[]} };
export type FissionStageState = { tasks: FissionStageTask[]; paused?: boolean };
const names: Record<FissionStage, string> = {
  analysis: '原视频画面分析', transcript: '口播转写与镜头匹配', storyboard: 'AI 分镜生成', generate: '裂变视频生成',
};

export function FissionStageActivity({ stage, state, loading = false, submitting = false, displayName, stale = false }: {
  stage: FissionStage; state?: FissionStageState; loading?: boolean; submitting?: boolean; displayName?: string; stale?: boolean;
}) {
  const name = displayName ?? names[stage];
  // A new submission must not keep displaying the previous successful run.
  const tasks = submitting && state?.tasks.every(t => !['queued', 'running'].includes(t.status)) ? [] : state?.tasks ?? [];
  if (!tasks.length && !loading) return null;
  const running = tasks.some(t => t.status === 'running');
  const queued = tasks.some(t => t.status === 'queued');
  const failed = tasks.filter(t => t.status === 'failed');
  const durationReview = failed.some(t => t.errorCode === 'ORIGINAL_NATIVE_DURATION_REVIEW_REQUIRED' || t.errorCode === 'VIDEO_PROVIDER_DURATION_MISMATCH');
  const processingOnly = stage === 'generate' && failed.length > 0 && failed.every(t => t.errorCode?.startsWith('ORIGINAL_NATIVE_'));
  const blocked = tasks.filter(t => t.errorCode === 'REFERENCE_DEPENDENCY_FAILED');
  const waiting = tasks.some(t => t.status === 'awaiting-confirmation');
  const degraded = tasks.some(t => t.status === 'degraded' || t.referenceAnalysis?.status === 'unavailable');
  const completed = tasks.filter(t => t.status === 'succeeded' || t.status === 'degraded').length;
  const done = tasks.length > 0 && completed === tasks.length;
  const phase = running ? 'running' : queued ? 'queued' : waiting ? 'awaiting-confirmation' : failed.length ? 'failed' : blocked.length ? 'blocked' : done ? 'succeeded' : tasks.length ? 'cancelled' : 'submitting';
  const readings = tasks.map(t => t.status === 'degraded' ? { value: 100, label: '参考分析已降级' } : taskProgress(t, true));
  const uncertain = tasks.length > 1 && readings.some(r => r.value === null);
  const measured = tasks.length === 1 ? readings[0] :
    { value: tasks.length ? Math.floor(readings.reduce((sum, r) => sum + (r.value ?? 0), 0) / tasks.length) : null, label: '任务完成进度' };
  const progress = measured.value;
  const label = phase === 'running' ? name + '中' : phase === 'queued' ? (state?.paused ? '已暂停，等待恢复派发' : '已排队，等待处理') :
    phase === 'submitting' ? '正在提交' + name : phase === 'failed' ? (durationReview ? '时长待核对，已有生成记录已保留' : processingOnly ? '镜头已生成，后期处理待完成' : completed ? '部分完成，存在失败任务' : name + '失败') :
    phase === 'succeeded' ? degraded ? '参考资料不足，已按商品资料继续创作' : name + '已完成' : phase === 'awaiting-confirmation' ? '本次要求已保留，可继续创作' : phase === 'blocked' ? name + '未执行' : '已停止';
  const Icon = phase === 'running' || phase === 'submitting' ? LoaderCircle : phase === 'succeeded' ? CheckCircle2 : phase === 'failed' ? XCircle : Clock3;
  const showProgress = running || queued || done || phase === 'submitting' || progress !== null;
  const animating = !stale && (running || phase === 'submitting' || (queued && !state?.paused));
  return <section className="fission-stage-activity" data-state={phase} data-testid={'content.stage.' + stage} aria-label={name + '任务状态'}>
    <div className="fission-stage-heading" role="status" aria-live="polite" aria-atomic="true">
      <Icon size={17} aria-hidden="true" className={animating ? 'stage-spinner' : undefined} />
      <strong>{name !== names[stage] && phase === 'queued' ? name + ' · ' : ''}{label}{stale ? '（状态待同步）' : ''}</strong>
      {tasks.length > 1 && <span>已完成 {completed}/{tasks.length}{stage === 'generate' ? ' 版' : ' 项'}</span>}
      {showProgress && <b>{progress === null ? '百分比待返回' : (uncertain ? '已确认 ' : '') + progress + '%'}</b>}
    </div>
    {showProgress && <LoadingProgress value={progress} label={name + '进度'} active={animating} showValue={false} />}
    {tasks.length === 1 && !done && !waiting && !blocked.length && !failed.length && <p className="fission-stage-detail">{measured.label}</p>}
    {tasks.map(({id,referenceCoverage:coverage})=>coverage?.mode==='visual-only'||coverage?.mode==='partial-audio' ?
      <p className="fission-stage-detail" key={id}>已跳过 {coverage.omittedSegments} 段存疑口播；{coverage.mode==='visual-only'?'仅参考画面与结构':'使用其余可靠口播及画面'}</p> : null)}
    {tasks.length > 1 && tasks.filter(t => t.status === 'running').map(t => <p className="fission-stage-detail" key={t.id}>第 {t.variant ?? 1} 版：{taskProgress(t, true).label}</p>)}
    {failed.map(t => <p role="alert" className="fission-stage-error" key={t.id}>
      {tasks.length > 1 && t.variant ? '第 ' + t.variant + ' 版：' : ''}{t.error || '任务失败，请重试失败项'}
      {t.errorCode && <small> · 错误编号：{t.errorCode}</small>}
    </p>)}
    {blocked.map(t => <p className="fission-stage-detail" key={t.id}>{t.error || '参考视频理解未完成，下游未执行'}{t.errorCode && <small> · 错误编号：{t.errorCode}</small>}</p>)}
  </section>;
}
