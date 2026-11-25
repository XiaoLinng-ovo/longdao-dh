import { useFailureState } from '../../app/useFailureFeedback';
import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { originalFissionApi, type VideoSegmentPlan } from '../../services/fission-pipeline-api';
import './video-segment-preview.css';

export function VideoSegmentPreview({ durationSeconds, modelOverride, transitionMode = 'cut' }: { durationSeconds: number; modelOverride?: string; transitionMode?: VideoSegmentPlan['transitionMode'] }) {
  const [plan, setPlan] = useState<VideoSegmentPlan | null>(null);
  const [error, setError] = useFailureState('视频片段加载', true);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setPlan(null); setError('');
    const timer = window.setTimeout(() => {
      void originalFissionApi.request<VideoSegmentPlan>('fission-pipeline/video-plan', 'POST', {
        durationSeconds, transitionMode, ...(modelOverride ? { model: modelOverride } : {}),
      }, controller.signal).then(value => {
        if (!controller.signal.aborted) setPlan(value);
      }).catch(reason => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '读取分段预案失败');
      });
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [durationSeconds, modelOverride, transitionMode, attempt]);
  return <section className="fission-segment-preview" aria-label="分段预案" aria-live="polite" aria-busy={!plan && !error}>
    {error ? <p className="fission-segment-error">{error}<button type="button" className="btn outline" aria-label="重新读取分段预案" title="重新读取分段预案" onClick={() => setAttempt(value => value + 1)}><RefreshCw size={16} /></button></p>
      : plan ? <>
        <p><strong>时长预案</strong> · {plan.targetDurationSeconds} 秒 · {plan.segments.length} 段 · {plan.mode === 'single' ? '单段生成' : '分段生成后拼接'}</p>
        <ol>{plan.segments.map(segment => <li key={segment.index}><span>第 {segment.index} 段</span><strong>{segment.durationSeconds} 秒</strong><span>{segment.startSeconds}–{segment.endSeconds} 秒</span></li>)}</ol>
        <p>衔接：{plan.transitionMode === 'tail-reference' ? '尾帧参考接续 · 效果待真实样片验证' : '普通切镜'} · 严格首尾帧：{plan.frameConstraints.firstLastFrames ? '可用' : '接口能力未确认'}</p>
        <small>实际分段以确认后的分镜为准</small>
      </> : <p>正在计算分段预案…</p>}
  </section>;
}
