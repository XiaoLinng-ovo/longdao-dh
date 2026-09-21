interface ProductStartCardProps {
  category: string;
  onStart(): void;
}

export function ProductStartCard({ category, onStart }: ProductStartCardProps) {
  const currentIndustry = category.startsWith('全部') ? '全部行业' : category;
  return <section className="card start-card">
    <div className="start-icon">▱</div>
    <h3>开始选品分析</h3>
    <p>上方类目卡片支持行业、一级、二级、三级逐级选择，确定范围后开始分析 TOP20 高潜商品</p>
    <button className="btn primary large" onClick={onStart} data-testid="product.start">⌁ 开始选品</button>
    <div className="cascade-summary">当前行业：{currentIndustry}</div>
    <div className="category-hint">类目选择已统一在上方卡片完成，避免重复入口和旧分类组造成混淆</div>
  </section>;
}
