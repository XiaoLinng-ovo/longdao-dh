import { categoryGroups } from '../../features/products/catalog';

interface ProductStartCardProps {
  category: string;
  onCategoryChange(category: string): void;
  onStart(): void;
}

export function ProductStartCard({ category, onCategoryChange, onStart }: ProductStartCardProps) {
  const currentGroup = categoryGroups.find((group) => group.firstOptions.some((item) => item.name === category)) ?? categoryGroups.find((group) => group.id === 'food');
  return <section className="card start-card">
    <div className="start-icon">▱</div>
    <h3>选择品类</h3>
    <p>可选择到一级、二级或三级类目，系统将自动为每个品类产出 TOP20 爆款产品</p>
    <button className="btn primary large" onClick={onStart} data-testid="product.start">⌁ 开始选品</button>
    <div className="cascade-summary">当前淘宝分类组：{currentGroup?.label ?? '全部类目'}</div>
    <div className="industry-groups">{categoryGroups.map((group) => {
      const selected = group.firstOptions.some((item) => item.name === category);
      return <button key={group.id} onClick={() => onCategoryChange(group.firstOptions[0]?.name ?? category)} className={selected ? 'selected' : ''}><span>▦</span>{group.label}</button>;
    })}</div>
    <div className="category-hint">一级类目：{category === '全部类目' ? '全部类目' : category} · 可在下方筛选器继续细分</div>
  </section>;
}
