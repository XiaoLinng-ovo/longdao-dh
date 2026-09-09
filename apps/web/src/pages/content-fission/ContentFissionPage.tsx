import { useState } from 'react';

type CardProps = { title?: string; subtitle?: string; children: React.ReactNode; className?: string };

type ContentFissionPageProps = {
  count: number;
  approved: boolean;
  onCountChange: (count: number) => void;
  onApprovedChange: (approved: boolean) => void;
  onNotify: (message: string) => void;
  onPushToAdflow: () => void;
  onChangeVideo?: () => void;
};

function Card({ title, subtitle, children, className = '' }: CardProps) {
  return <section className={`card ${className}`}>
    {title && <div className="card-header"><div><h3>{title}</h3>{subtitle && <span>{subtitle}</span>}</div></div>}
    <div className="card-body">{children}</div>
  </section>;
}

function Status({ children, tone = 'gray' }: { children: React.ReactNode; tone?: string }) {
  return <span className={`status ${tone}`}>{children}</span>;
}

function PageHeader({ actions }: { actions?: React.ReactNode }) {
  return <div className="page-header">
    <div><span className="eyebrow">03 · 裂变短视频</span><h2>让一条内容变成一组增长素材</h2><p>单帧分析、AI 分镜与视频裂变协同生成商品专属内容</p></div>
    <div className="page-actions">{actions}</div>
  </div>;
}

export function ContentFissionPage({ count, approved, onCountChange, onApprovedChange, onNotify, onPushToAdflow, onChangeVideo }: ContentFissionPageProps) {
  const [running, setRunning] = useState(false);
  const [storyboard, setStoryboard] = useState(false);
  const [videoReady, setVideoReady] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [frame, setFrame] = useState(0);
  const [analysis, setAnalysis] = useState('真实场景开箱，突出使用前后对比');
  const [results, setResults] = useState<string[]>([]);

  const start = () => {
    if (!storyboard || !videoReady) {
      onNotify('请先生成分镜脚本和商品视频');
      return;
    }
    setRunning(true);
    window.setTimeout(() => {
      setRunning(false);
      setResults(Array.from({ length: count }, (_, index) => `裂变视频 ${index + 1}`));
    }, 900);
  };

  return <>
    <PageHeader actions={<button className="btn outline" onClick={onChangeVideo}>↔ 更换视频</button>} />
    <div className="fission-layout">
      <div>
        <Card title="源视频单帧分析" subtitle="AI 自动拆解 · 可人工微调">
          <div className="frame-strip">{[0, 1, 2, 3].map((item) => <button key={item} className={frame === item ? 'active' : ''} onClick={() => setFrame(item)} data-testid="content.frame.switch"><span>{item + 1}</span>关键帧 {item + 1}</button>)}</div>
          <div className="analysis-grid">
            <div className="analysis-preview"><span>画面 {frame + 1}</span></div>
            <div className="analysis-fields">
              <label>场景类型<input value="居家生活" readOnly /></label>
              <label>人物特征<input value="25-30岁女性" readOnly /></label>
              <label>文案钩子<input value={analysis} onChange={(event) => setAnalysis(event.target.value)} data-testid="content.analysis.edit" /></label>
              <label>裂变方向<textarea value={'测评对比\n场景种草\n痛点解决'} readOnly /></label>
            </div>
          </div>
          <div className="analysis-actions"><button className="btn outline" onClick={() => onNotify('分析修改已取消')}>取消</button><button className="btn primary" onClick={() => onNotify('分析结果已保存')}>保存微调</button></div>
        </Card>

        <Card title="AI 分镜脚本" subtitle="根据所选商品和源视频自动仿写" className="mt">
          <div className="task-panel"><Status tone={storyboard ? 'green' : 'orange'}>{storyboard ? '已生成' : '待生成'}</Status><p>{storyboard ? '开场痛点 → 产品展示 → 使用对比 → 行动引导' : '单帧分析完成后自动生成商品专属分镜脚本。'}</p><button className="btn outline" onClick={() => setStoryboard(true)} data-testid="content.storyboard.generate">✦ 生成 AI 分镜脚本</button></div>
        </Card>

        <Card title="生成新视频" subtitle="根据分镜脚本和素材图生成演示视频" className="mt">
          <div className="task-panel"><Status tone={videoReady ? 'green' : 'gray'}>{videoReady ? 'v2 已就绪' : '待生成'}</Status><p>{videoReady ? '商品专属演示视频已生成，可以开始裂变。' : '请先完成 AI 分镜脚本，再生成商品专属视频。'}</p><button className="btn primary" disabled={!storyboard} onClick={() => setVideoReady(true)} data-testid="content.video.generate">▣ 生成新视频</button></div>
        </Card>
      </div>

      <div>
        <Card title="裂变配置" subtitle="AI 组合人物、场景和文案变化">
          <div className="count-control"><span>裂变数量</span><div><button onClick={() => onCountChange(Math.max(1, count - 1))} aria-label="减少裂变数量">−</button><b>{count}</b><button onClick={() => onCountChange(Math.min(20, count + 1))} aria-label="增加裂变数量">+</button></div><small>支持 1-20 条</small></div>
          <button className="advanced-toggle" onClick={() => setAdvanced(!advanced)}>{advanced ? '⌃' : '⌄'} 高级选项（可选）</button>
          {advanced && <div className="advanced-box"><label>裂变商品策略<select><option>保持当前商品（推荐）</option><option>替换为同类目商品</option><option>使用自定义商品</option></select></label><label>自定义方向<textarea placeholder="每行一个方向" /></label></div>}
          <button className="btn primary large full" onClick={start} disabled={running || !storyboard || !videoReady} data-testid="content.fission.generate">{running ? '正在生成...' : '开始生成裂变视频 ↗'}</button>
        </Card>

        {results.length > 0 && <Card title="裂变生成结果" subtitle="可预览后推送投流" className="mt">
          <div className="result-toolbar"><Status tone={approved ? 'green' : 'orange'}>{approved ? '已审核' : '待审核'}</Status><button className="btn outline small" onClick={() => onApprovedChange(true)} data-testid="content.fission.approve">✓ 审核通过</button><button className="btn outline small" onClick={() => onNotify(`已批量导出 ${results.length} 条视频`)} data-testid="content.export">⇩ 批量导出</button><button className="btn primary small" onClick={() => { if (!approved) { onNotify('请先审核通过'); return; } onPushToAdflow(); }} data-testid="content.push.adflow">↗ 推送投流</button></div>
          <div className="result-grid">{results.map((item) => <div className="result-card" key={item}><div className="result-cover">▶</div><b>{item}</b><small>商品专属裂变素材</small></div>)}</div>
        </Card>}
      </div>
    </div>
  </>;
}
