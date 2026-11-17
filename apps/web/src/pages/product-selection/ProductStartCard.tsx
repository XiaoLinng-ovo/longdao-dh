import { Play } from 'lucide-react';

interface ProductStartCardProps {
  category: string;
  onStart(): void;
}

export function ProductStartCard({ category, onStart }: ProductStartCardProps) {
  const currentIndustry = category.startsWith('全部') ? '全部行业' : category;
  return <section className="card start-card">
    <div className="start-card-copy">
      <span className="eyebrow">选品任务</span>
      <div><h3>开始选品分析</h3><p>基于当前筛选条件读取商品榜单并生成候选结果。</p></div>
    </div>
    <div className="start-card-actions">
      <div className="cascade-summary">当前行业：{currentIndustry}</div>
      <button className="btn primary" onClick={onStart} data-testid="product.start"><Play size={15} fill="currentColor" aria-hidden="true" />开始选品</button>
    </div>
  </section>;
}
