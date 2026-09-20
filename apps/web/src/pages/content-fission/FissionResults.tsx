import { Card, Status } from '../../components/ui';
import type { VideoMaterial } from '../../features/workspace/types';

export function FissionResults({ results, approved, serverPendingReview = false, generatedMaterials = [], onApprove, onExport, onOpenReview, onPush }: { results: string[]; approved: boolean; serverPendingReview?: boolean; generatedMaterials?: VideoMaterial[]; onApprove(): void; onExport(): void; onOpenReview?(): void; onPush(): void }) {
  if (!results.length) return null;
  return <Card title="裂变生成结果" subtitle="可预览后推送投流" className="mt">
    <div className="result-toolbar"><Status tone={approved ? 'green' : 'orange'}>{approved ? '已审核' : '待审核'}</Status><button className="btn outline small" onClick={onApprove} data-testid="content.fission.approve">✓ 审核通过</button><button className="btn outline small" onClick={onExport} data-testid="content.export">⇩ 批量导出</button><button className="btn primary small" onClick={onPush} data-testid="content.push.adflow">↗ 推送投流</button>{serverPendingReview ? <button className="btn outline small" onClick={onOpenReview} data-testid="content.open.review">到审核中心通过素材后投流</button> : null}</div>
    <div className="result-grid">{generatedMaterials.length > 0 ? generatedMaterials.map((item) => <div className="result-card condensed" key={item.id}><div className="result-cover">▶</div><b>{item.title}</b><small>真实生成 · {item.reviewStatus ?? 'pending'} · {item.platform} · 播放 {item.views.toLocaleString()} · 转化 {item.conversionRate}%</small>{item.publishCopy || item.spokenScript || item.scriptHooks?.length ? <p className="result-copy">{item.publishCopy || item.spokenScript || item.scriptHooks?.join(' / ')}</p> : null}</div>) : results.map((item) => <div className="result-card" key={item}><div className="result-cover">▶</div><b>{item}</b><small>商品专属裂变素材</small></div>)}</div>
  </Card>;
}
