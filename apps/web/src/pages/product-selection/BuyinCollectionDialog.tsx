import { useFailureState } from '../../app/useFailureFeedback';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Search, X, Play } from 'lucide-react';
import type { BuyinCollectionCategory, BuyinCollectionConfig } from '../../features/workspace/types';
import './buyin-collection.css';

export type BuyinCollectionParams = Pick<BuyinCollectionConfig, 'timeRanges' | 'sort' | 'creatorLevel' | 'productsPerTarget' | 'videosPerProduct'>;

const DEFAULT_PARAMS: BuyinCollectionParams = { timeRanges: ['3', '4'], sort: '2', creatorLevel: '3', productsPerTarget: 20, videosPerProduct: 20 };

function initialParams(config?: BuyinCollectionConfig): BuyinCollectionParams {
  if (!config) return { ...DEFAULT_PARAMS, timeRanges: [...DEFAULT_PARAMS.timeRanges] };
  const ranges = config.timeRanges.filter((item): item is '3' | '4' => item === '3' || item === '4');
  return {
    timeRanges: ranges.length ? [...new Set(ranges)] : [...DEFAULT_PARAMS.timeRanges],
    sort: config.sort === '1' ? '1' : '2',
    creatorLevel: /^[0-7]$/.test(config.creatorLevel) ? config.creatorLevel : DEFAULT_PARAMS.creatorLevel,
    productsPerTarget: Number.isInteger(config.productsPerTarget) && config.productsPerTarget >= 1 && config.productsPerTarget <= 100 ? config.productsPerTarget : DEFAULT_PARAMS.productsPerTarget,
    videosPerProduct: Number.isInteger(config.videosPerProduct) && config.videosPerProduct >= 1 && config.videosPerProduct <= 100 ? config.videosPerProduct : DEFAULT_PARAMS.videosPerProduct,
  };
}

const bounded = (value: string, fallback: number) => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 100 ? parsed : fallback;
};

export function BuyinCollectionDialog({ loadCategories, busy, error, config, onClose, onSubmit }: {
  loadCategories?: () => Promise<BuyinCollectionCategory[]>;
  busy: boolean; error: string; config?: BuyinCollectionConfig;
  onClose(): void;
  onSubmit(category: BuyinCollectionCategory, params: BuyinCollectionParams): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [categories, setCategories] = useState<BuyinCollectionCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useFailureState('选品采集', true);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState('');
  const [retry, setRetry] = useState(0);
  const [params, setParams] = useState<BuyinCollectionParams>(() => initialParams(config));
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
  const togglePeriod = (period: '3' | '4') => setParams((current) => {
    const next = current.timeRanges.includes(period) ? current.timeRanges.filter((item) => item !== period) : [...current.timeRanges, period];
    return next.length ? { ...current, timeRanges: next } : current;
  });
  return createPortal(<dialog ref={dialog} className="buyin-category-dialog" aria-labelledby="buyin-dialog-title"
    onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={(event) => { event.preventDefault(); if (category && !busy && !loading && !loadError) onSubmit(category, params); }}>
      <header><h3 id="buyin-dialog-title">选择采集类目与参数</h3><button type="button" className="buyin-icon-button" aria-label="关闭类目选择" title="关闭" disabled={busy} onClick={onClose}><X size={18} /></button></header>
      <label className="buyin-category-search"><Search size={18} aria-hidden="true" /><input ref={searchInput} aria-label="搜索二级类目" placeholder="搜索二级类目" value={query} disabled={busy} onChange={(event) => setQuery(event.target.value)} /></label>
      <div className="buyin-category-options" aria-busy={loading}>
        {loading ? <p role="status">正在加载类目</p> : loadError ? <div role="alert">{loadError}<button type="button" className="btn outline" onClick={() => setRetry((value) => value + 1)}>重试</button></div> : visible.length ? visible.map((item) =>
          <label className="buyin-category-option" key={item.id}><input type="radio" name="buyin-category" value={item.id} checked={selected === item.id} disabled={busy} onChange={() => setSelected(item.id)} /><span>{item.name}<small>{item.industryName}</small></span></label>) : <p>没有匹配的二级类目</p>}
      </div>
      {category && <div className="buyin-category-selected">已选：{category.industryName} / {category.name}</div>}
      <fieldset className="buyin-collection-params" disabled={busy}>
        <legend>采集参数（与百应榜单筛选一致）</legend>
        <div className="buyin-param-row">
          <div className="buyin-param-field" role="group" aria-label="统计周期"><span>统计周期</span>
            <span className="buyin-param-checks">
              <label><input type="checkbox" checked={params.timeRanges.includes('3')} disabled={busy} onChange={() => togglePeriod('3')} data-testid="buyin.collection.period.3" /> 近7天</label>
              <label><input type="checkbox" checked={params.timeRanges.includes('4')} disabled={busy} onChange={() => togglePeriod('4')} data-testid="buyin.collection.period.4" /> 近30天</label>
            </span>
          </div>
          <label className="buyin-param-field">排序方式
            <select aria-label="排序方式" value={params.sort} disabled={busy} onChange={(event) => setParams((current) => ({ ...current, sort: event.target.value === '1' ? '1' : '2' }))} data-testid="buyin.collection.sort">
              <option value="2">新增结算金额</option>
              <option value="1">新增播放量</option>
            </select>
          </label>
        </div>
        <div className="buyin-param-row">
          <label className="buyin-param-field">作者等级
            <select aria-label="作者等级" value={params.creatorLevel} disabled={busy} onChange={(event) => setParams((current) => ({ ...current, creatorLevel: event.target.value }))} data-testid="buyin.collection.level">
              {Array.from({ length: 8 }, (_, index) => String(index)).map((level) => <option key={level} value={level}>Lv {level}</option>)}
            </select>
          </label>
          <label className="buyin-param-field">每榜单商品数
            <input aria-label="每榜单商品数" type="number" min={1} max={100} value={params.productsPerTarget} disabled={busy}
              onChange={(event) => setParams((current) => ({ ...current, productsPerTarget: bounded(event.target.value, current.productsPerTarget) }))} data-testid="buyin.collection.products" />
          </label>
          <label className="buyin-param-field">每商品视频数
            <input aria-label="每商品视频数" type="number" min={1} max={100} value={params.videosPerProduct} disabled={busy}
              onChange={(event) => setParams((current) => ({ ...current, videosPerProduct: bounded(event.target.value, current.videosPerProduct) }))} data-testid="buyin.collection.videos" />
          </label>
        </div>
      </fieldset>
      {error && <div className="empty error" role="alert">{error}</div>}
      <footer><button type="button" className="btn outline" disabled={busy} onClick={onClose}>取消</button><button type="submit" className="btn primary" disabled={busy || !category || loading || Boolean(loadError) || !params.timeRanges.length}><Play size={16} />{busy ? '正在创建' : '开始采集'}</button></footer>
    </form>
  </dialog>, document.body);
}
