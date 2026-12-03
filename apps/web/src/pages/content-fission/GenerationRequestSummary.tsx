import type { VideoGenerationPlanSummary } from '../../services/fission-batch-api';

export function GenerationRequestSummary({ position, variant, execution }: { position: number; variant: number; execution: VideoGenerationPlanSummary }) {
  return <li className="batch-generation-request">素材 {position} · {execution.model} · {execution.requestCount} 次生成 · 总请求时长 {execution.totalRequestedSeconds} 秒
    {execution.variants.map(item => <p key={item.variantIndex}>第 {variant > 0 ? variant : item.variantIndex} 版：{item.targetDurationSeconds} 秒成片 · {item.clips.map(clip => clip.requestedDurationSeconds).join(' + ')} 秒</p>)}
    <p>尚未取得网关报价，金额以服务商实际报价及账单为准。</p>
  </li>;
}
