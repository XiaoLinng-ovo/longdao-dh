import { useFailureState } from '../../app/useFailureFeedback';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Search, X, Play } from 'lucide-react';
import type { BuyinCollectionCategory } from '../../features/workspace/types';
import './buyin-collection.css';

export function BuyinCollectionDialog({ loadCategories, busy, error, onClose, onSubmit }: {
  loadCategories?: () => Promise<BuyinCollectionCategory[]>;
  busy: boolean; error: string; onClose(): void;
  onSubmit(category: BuyinCollectionCategory): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [categories, setCategories] = useState<BuyinCollectionCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useFailureState('选品采集', true);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const node = dialog.current;
    if (node?.showModal) node.showModal();
    else node?.setAttribute('open', '');
    searchInput.current?.focus();
    return () => { if (node?.close) node.close(); };
  }, []);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError('');
    (loadCategories ? loadCategories() : Promise.reject(new Error('类目服务未配置')))
      .then((items) => { if (active) setCategories(items); })
      .catch(() => { if (active) setLoadError('采集类目加载失败'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [loadCategories, retry]);
  const visible = categories.filter((item) => (item.name + item.industryName).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const category = categories.find((item) => item.id === selected);
  return createPortal(<dialog ref={dialog} className="buyin-category-dialog" aria-labelledby="buyin-dialog-title"
    onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={(event) => { event.preventDefault(); if (category && !busy && !loading && !loadError) onSubmit(category); }}>
      <header><h3 id="buyin-dialog-title">选择采集类目</h3><button type="button" className="buyin-icon-button" aria-label="关闭类目选择" title="关闭" disabled={busy} onClick={onClose}><X size={18} /></button></header>
      <label className="buyin-category-search"><Search size={18} aria-hidden="true" /><input ref={searchInput} aria-label="搜索二级类目" placeholder="搜索二级类目" value={query} disabled={busy} onChange={(event) => setQuery(event.target.value)} /></label>
      <div className="buyin-category-options" aria-busy={loading}>
        {loading ? <p role="status">正在加载类目</p> : loadError ? <div role="alert">{loadError}<button type="button" className="btn outline" onClick={() => setRetry((value) => value + 1)}>重试</button></div> : visible.length ? visible.map((item) =>
          <label className="buyin-category-option" key={item.id}><input type="radio" name="buyin-category" value={item.id} checked={selected === item.id} disabled={busy} onChange={() => setSelected(item.id)} /><span>{item.name}<small>{item.industryName}</small></span></label>) : <p>没有匹配的二级类目</p>}
      </div>
      {category && <div className="buyin-category-selected">已选：{category.industryName} / {category.name}</div>}
      {error && <div className="empty error" role="alert">{error}</div>}
      <footer><button type="button" className="btn outline" disabled={busy} onClick={onClose}>取消</button><button type="submit" className="btn primary" disabled={busy || !category || loading || Boolean(loadError)}><Play size={16} />{busy ? '正在创建' : '开始采集'}</button></footer>
    </form>
  </dialog>, document.body);
}
