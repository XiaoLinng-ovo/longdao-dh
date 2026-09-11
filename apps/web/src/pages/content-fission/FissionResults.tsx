import { Card, Status } from '../../components/ui';

export function FissionResults({ results, approved, onApprove, onExport, onPush }: { results: string[]; approved: boolean; onApprove(): void; onExport(): void; onPush(): void }) {
  if (!results.length) return null;
  return <Card title="裂变生成结果" subtitle="可预览后推送投流" className="mt">
    <div className="result-toolbar"><Status tone={approved ? 'green' : 'orange'}>{approved ? '已审核' : '待审核'}</Status><button className="btn outline small" onClick={onApprove} data-testid="content.fission.approve">✓ 审核通过</button><button className="btn outline small" onClick={onExport} data-testid="content.export">⇩ 批量导出</button><button className="btn primary small" onClick={onPush} data-testid="content.push.adflow">↗ 推送投流</button></div>
    <div className="result-grid">{results.map((item) => <div className="result-card" key={item}><div className="result-cover">▶</div><b>{item}</b><small>商品专属裂变素材</small></div>)}</div>
  </Card>;
}
