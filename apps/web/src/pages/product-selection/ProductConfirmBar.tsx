interface ProductConfirmBarProps {
  selectedCount: number;
  onSelectAll(): void;
  onConfirm(): void;
}

export function ProductConfirmBar({ selectedCount, onSelectAll, onConfirm }: ProductConfirmBarProps) {
  return <div className="sticky-confirm"><span>已勾选 <b>{selectedCount}</b> 个商品，确认后进入 <strong>短视频素材筛选</strong></span><div><button className="btn outline" onClick={onSelectAll} data-testid="product.select.all">全选当前榜单</button><button className="btn primary" disabled={!selectedCount} onClick={onConfirm} data-testid="product.confirm">确认商品，筛选素材 ↗</button></div></div>;
}
