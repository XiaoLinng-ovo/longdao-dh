interface ProductStartCardProps {
  category: string;
  onStart(): void;
}

export function ProductStartCard({ category, onStart }: ProductStartCardProps) {
  const currentIndustry = category.startsWith('全部') ? '全部行业' : category;
  return <section className="card start-card">
    <div className="start-icon">▱</div>
    <h3>开始选品分析</h3>
    <button className="btn primary large" onClick={onStart} data-testid="product.start">⌁ 开始选品</button>
    <div className="cascade-summary">当前行业：{currentIndustry}</div>
  </section>;
}
