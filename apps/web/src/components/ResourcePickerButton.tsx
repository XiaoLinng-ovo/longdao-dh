import { useFailureState } from '../app/useFailureFeedback';
import { Check, FolderOpen, ImageOff, LoaderCircle, Search, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { resourceCenterApi, resourceContentUrl, resourceMediaUrl, type ResourceCategory, type ResourceItem, type ResourcePage, type ResourcePurpose, type ResourceSelection, type ResourceSource } from '../services/resource-center-api';
import { useResourceScope } from '../pages/resource-center/useSavedResourceAssets';
import { ResourceRetention, resourceExpiry, useResourceClock } from '../pages/resource-center/ResourceRetention';
import './resource-picker.css';

type Props = {
  purpose: ResourcePurpose; maxItems?: number; excludedAssetIds?: string[]; disabled?: boolean;
  recreationSessionId?: string; contextKey?: string; originalTitle?: string;
  onSelect(items: ResourceSelection[], signal: AbortSignal): void | Promise<void>;
};
const sourceLabels: Record<ResourceSource, string> = { upload: '本地上传', manual: '手动保存', favorite: '收藏', like: '点赞', snapshot: '选品快照', generation: '生成结果' };
const statusLabels: Record<string, string> = { pending: '待入库', processing: '处理中', failed: '处理失败', cancelled: '已取消', unavailable: '文件不可用' };
export function resourceReuseBlocker(item: ResourceItem, purpose: ResourcePurpose, excluded: string[] = []) {
  if (item.expiresAt && resourceExpiry(item) <= Date.now()) return '资源已到期';
  const image = purpose === 'reference-image' || purpose === 'brand-image';
  if (item.assetId && (excluded.includes(item.assetId) || item.assetIds?.some(id => excluded.includes(id)))) return '已选择';
  if ((item.category === 'image') !== image) return '类型不符';
  if (item.status !== 'ready') return statusLabels[item.status] ?? '尚未就绪';
  if (!item.assetId) return '请先入库到当前空间';
  if (!item.byteSize || item.byteSize > (image ? 8 : 250) * 1024 * 1024) return image ? '超过 8MB' : '超过 250MB';
  if ((item.width ?? 0) > 4096 || (item.height ?? 0) > 4096) return '尺寸超过 4096';
  if (image ? !['image/png', 'image/jpeg', 'image/webp'].includes(item.mimeType ?? '') : item.mimeType !== 'video/mp4') return '格式不支持';
  if (!image && item.durationSeconds && item.durationSeconds > 600) return '超过 10 分钟';
  return '';
}
function ResourceImage({ src, alt, lazy = false }: { src: string; alt: string; lazy?: boolean }) {
  const [failed, setFailed] = useState(false);
  return failed ? <span className="resource-picker-image-error" role="img" aria-label={alt ? `${alt}：图片无法预览` : '图片无法预览'}><ImageOff size={20} aria-hidden="true" />图片无法预览</span>
    : <img src={src} alt={alt} loading={lazy ? 'lazy' : undefined} onError={() => setFailed(true)} />;
}
export function ResourcePickerButton(props: Props) {
  const scope = useResourceScope();
  return <ScopedResourcePickerButton key={`${scope}:${props.contextKey ?? ''}:${props.recreationSessionId ?? ''}`} {...props} />;
}
function ScopedResourcePickerButton(props: Props) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return <>
    <button ref={trigger} type="button" className="btn outline small" disabled={props.disabled || (props.maxItems ?? 1) < 1} onClick={() => setOpen(true)}><FolderOpen size={15} aria-hidden="true" />从资源中心选择</button>
    {open && <ResourcePicker {...props} onClose={() => { setOpen(false); trigger.current?.focus(); }} />}
  </>;
}
function ResourcePicker({ purpose, maxItems = 1, excludedAssetIds = [], disabled, recreationSessionId, originalTitle, onSelect, onClose }: Props & { onClose(): void }) {
  const image = purpose === 'reference-image' || purpose === 'brand-image';
  const [category, setCategory] = useState<ResourceCategory>(image ? 'image' : 'video');
  const [search, setSearch] = useState(''), [query, setQuery] = useState('');
  const [source, setSource] = useState<ResourceSource | ''>('');
  const [page, setPage] = useState<ResourcePage | null>(null), [cursor, setCursor] = useState<string | null>(null);
  const [selected, setSelected] = useState<ResourceItem[]>([]), [preview, setPreview] = useState<ResourceItem | null>(null);
  const now = useResourceClock(Math.min(...[...(page?.items ?? []), ...selected].filter(item => item.expiresAt && resourceExpiry(item) > Date.now()).map(resourceExpiry)));
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useFailureState('选择资源'), [retry, setRetry] = useState(0);
  const [rights, setRights] = useState(false), [original, setOriginal] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null), searchInput = useRef<HTMLInputElement>(null);
  const lifecycle = useRef(new AbortController()), lock = useRef(false), titleId = useId();
  const needsRights = purpose !== 'reference-image', needsOriginal = purpose === 'original-video';
  useEffect(() => {
    lifecycle.current = new AbortController();
    const node = dialog.current!, overflow = document.body.style.overflow;
    node.showModal(); document.body.style.overflow = 'hidden'; searchInput.current?.focus();
    return () => { lifecycle.current.abort(); node.close(); document.body.style.overflow = overflow; };
  }, []);
  useEffect(() => { const timer = window.setTimeout(() => { setQuery(search.trim()); setCursor(null); }, 250); return () => window.clearTimeout(timer); }, [search]);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError('');
    void resourceCenterApi.list({ category, ...(query ? { q: query } : {}), ...(source ? { source } : {}) }, cursor, controller.signal)
      .then(result => { if (!controller.signal.aborted) setPage(current => cursor && current ? { ...result, items: [...new Map([...current.items, ...result.items].map(item => [item.id, item])).values()] } : result); })
      .catch(cause => { if (!controller.signal.aborted) setError(cause); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [category, query, source, cursor, retry]);
  const toggle = (item: ResourceItem) => {
    if (lock.current || disabled || resourceReuseBlocker(item, purpose, excludedAssetIds)) return;
    setError(''); setRights(false); setOriginal(false);
    setSelected(current => current.some(value => value.assetId === item.assetId) ? current.filter(value => value.assetId !== item.assetId)
      : maxItems === 1 ? [item] : current.length < maxItems ? [...current, item] : current);
  };
  const confirm = async () => {
    if (lock.current || disabled || !selected.length || selected.length > maxItems || needsRights && !rights || needsOriginal && !original) return;
    if (selected.some(item => resourceReuseBlocker(item, purpose, excludedAssetIds))) { setError('所选资源状态已变化，请重新选择'); return; }
    lock.current = true; setBusy(true); setError('');
    const signal = lifecycle.current.signal;
    try {
      signal.throwIfAborted();
      const items = purpose === 'original-video' ? selected.map(item => ({ resourceId: item.id, assetId: item.assetId!, title: item.title }))
        : (await resourceCenterApi.resolve(selected.map(item => item.id), purpose, { ...(recreationSessionId ? { recreationSessionId } : {}), ...(needsRights ? { rightsConfirmed: true } : {}) }, signal)).items;
      signal.throwIfAborted();
      await onSelect(items, signal);
      signal.throwIfAborted(); onClose();
    } catch (cause) { if (!signal.aborted) setError(cause); }
    finally { if (!signal.aborted) { lock.current = false; setBusy(false); } }
  };
  return createPortal(<dialog ref={dialog} className="resource-picker" aria-labelledby={titleId} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!lock.current) onClose(); } }} onCancel={event => { event.preventDefault(); if (!lock.current) onClose(); }}>
    <header><div><h3 id={titleId}>{needsOriginal ? '选择对应原视频' : image ? '选择图片资源' : '选择参考视频'}</h3><span>已选 {selected.length}/{maxItems}</span></div><button type="button" className="icon-btn" title="关闭资源选择器" aria-label="关闭资源选择器" disabled={busy} onClick={onClose}><X size={18} /></button></header>
    <div className="resource-picker-filters">
      {!image && <div className="resource-picker-tabs" role="group" aria-label="视频类型">{(['video', 'ai-video'] as const).map(value => <button key={value} type="button" aria-pressed={category === value} disabled={busy} onClick={() => { setCategory(value); setCursor(null); setPage(null); setPreview(null); }}>{value === 'video' ? '视频素材' : 'AI 视频'}</button>)}</div>}
      <label className="resource-picker-search"><Search size={16} aria-hidden="true" /><input ref={searchInput} aria-label="搜索资源" placeholder="搜索资源名称" value={search} maxLength={200} disabled={busy} onChange={event => setSearch(event.target.value)} /></label>
      <select className="ui-select" aria-label="资源来源" value={source} disabled={busy} onChange={event => { setSource(event.target.value as ResourceSource | ''); setCursor(null); setPage(null); }}><option value="">全部来源</option>{Object.entries(sourceLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
    </div>
    <div className="resource-picker-body">
      <div className="resource-picker-results" aria-busy={loading}>
        <div className="resource-picker-grid">{page?.items.filter(item => !item.expiresAt || resourceExpiry(item) > now).map(item => {
          const blocker = resourceReuseBlocker(item, purpose, excludedAssetIds), checked = selected.some(value => value.assetId === item.assetId);
          const limitReached = !checked && maxItems > 1 && selected.length >= maxItems;
          return <article key={item.id} className={checked ? 'resource-picker-item selected' : 'resource-picker-item'}>
            <button type="button" className="resource-picker-thumb" aria-label={`预览：${item.title}`} disabled={!item.permittedActions.preview || busy} onClick={() => setPreview(item)}>
              {item.category === 'image' ? <ResourceImage key={resourceContentUrl(item)} src={resourceContentUrl(item)} alt="" lazy /> : item.coverUrl ? <ResourceImage key={item.coverUrl} src={resourceMediaUrl(item.coverUrl)} alt="" lazy /> : <span>视频</span>}
            </button>
            <label title={blocker || (limitReached ? `最多选择 ${maxItems} 项` : item.title)}><input type="checkbox" aria-label={`选择：${item.title}`} checked={checked} disabled={busy || Boolean(blocker) || limitReached} onChange={() => toggle(item)} /><span>{item.title}</span>{checked && <Check size={14} aria-hidden="true" />}</label>
            <small>{blocker || (item.byteSize ? `${(item.byteSize / 1024 / 1024).toFixed(1)} MB` : '大小未知')}</small>
            <ResourceRetention item={item} now={now}/>
          </article>;
        })}</div>
        {loading && <p role="status"><LoaderCircle size={16} className="spin" aria-hidden="true" />正在读取资源…</p>}
        {!loading && page?.items.length === 0 && <p role="status">没有符合条件的资源</p>}
        {!loading && !error && page?.pageInfo.hasMore && <button type="button" className="btn outline small" disabled={busy} onClick={() => setCursor(page.pageInfo.nextCursor)}>加载更多</button>}
      </div>
      {preview && (!preview.expiresAt || resourceExpiry(preview) > now) && <aside className="resource-picker-preview"><div><strong>{preview.title}</strong><button type="button" className="icon-btn" aria-label="关闭预览" title="关闭预览" onClick={() => setPreview(null)}><X size={16} /></button></div>{preview.category === 'image' ? <ResourceImage key={preview.id} src={resourceContentUrl(preview)} alt={preview.title} /> : <video key={preview.id} src={resourceContentUrl(preview)} controls preload="metadata" poster={preview.coverUrl ? resourceMediaUrl(preview.coverUrl) : undefined} />}</aside>}
    </div>
    <footer>
      {selected.length > 0 && <div className="resource-picker-selection">{selected.map(item => <button type="button" key={item.id} disabled={busy} title={`移除：${item.title}`} onClick={() => toggle(item)}><span>{item.title}</span><X size={12} aria-hidden="true" /></button>)}</div>}
      {needsOriginal && <label className="resource-picker-confirm"><input type="checkbox" checked={original} disabled={busy} onChange={event => setOriginal(event.target.checked)} />我确认该文件就是「{originalTitle ?? '当前素材'}」对应的原视频，不是其他参考视频或改编成片</label>}
      {needsRights && <label className="resource-picker-confirm"><input type="checkbox" checked={rights} disabled={busy} onChange={event => setRights(event.target.checked)} />我确认拥有所选{image ? '图片' : '视频'}的使用权</label>}
      {error && <p role="alert" className="form-error">{error}<button type="button" className="btn text small" disabled={busy} onClick={() => setRetry(value => value + 1)}>重试读取</button></p>}
      <div className="resource-picker-actions"><button type="button" className="btn outline small" disabled={busy} onClick={onClose}>取消</button><button type="button" className="btn primary small" disabled={busy || disabled || !selected.length || selected.some(item => item.expiresAt && resourceExpiry(item) <= now) || selected.length > maxItems || needsRights && !rights || needsOriginal && !original} onClick={() => void confirm()}>{busy && <LoaderCircle size={15} className="spin" aria-hidden="true" />}{busy ? '正在引用…' : '使用所选资源'}</button></div>
    </footer>
  </dialog>, document.body);
}
