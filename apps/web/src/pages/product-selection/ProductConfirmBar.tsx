interface ProductConfirmBarProps {
  selectedCount: number;
  saving?: boolean;
  snapshotSaved?: boolean;
  allSelected?: boolean;
  selectAllLoading?: boolean;
  selectAllDisabled?: boolean;
  onSelectAll(): void | Promise<void>;
  onClearSelection(): void;
  onSaveSnapshot?(): void;
  onConfirm(): void;
}

export function ProductConfirmBar({ selectedCount, saving = false, snapshotSaved = false, allSelected = false, selectAllLoading = false, selectAllDisabled = false, onSelectAll, onClearSelection, onSaveSnapshot, onConfirm }: ProductConfirmBarProps) {
  const selectAllLabel = selectAllLoading ? '正在全选...' : allSelected ? '取消全选' : '全选当前榜单';
  return <div className="sticky-confirm">
    <span>已勾选 <b>{selectedCount}</b> 个商品，确认后进入 <strong>短视频素材筛选</strong>{snapshotSaved && <em className="status green">快照已保存</em>}</span>
    <div>
      {onSaveSnapshot && <button className="btn outline" disabled={!selectedCount || saving || selectAllLoading} onClick={onSaveSnapshot} data-testid="product.snapshot.save">{saving ? '保存中...' : '保存选品快照'}</button>}
      <button className="btn outline" disabled={selectAllLoading || selectAllDisabled} aria-pressed={allSelected} aria-busy={selectAllLoading} onClick={onSelectAll} data-testid="product.select.all">{selectAllLabel}</button>
      <button className="btn outline" disabled={!selectedCount} onClick={onClearSelection} data-testid="product.clear">清空选择</button>
      <button className="btn primary" disabled={!selectedCount || selectAllLoading} onClick={onConfirm} data-testid="product.confirm">确认商品，筛选素材 ↗</button>
    </div>
  </div>;
}
