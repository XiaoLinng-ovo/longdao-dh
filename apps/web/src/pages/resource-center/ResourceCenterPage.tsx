import { useFailureReporter, useFailureState } from '../../app/useFailureFeedback';
import { useEffect, useRef, useState } from 'react';
import { watchGenerationArchive } from '../../app/useGenerationArchiveNotifications';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownToLine, ChevronDown, Database, Film, Image as ImageIcon, Play, RefreshCw, Search, ScanSearch, ShieldCheck, Sparkles, Upload } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useRole } from '../../features/auth/useRole';
import { canManageResources } from './resource-permissions';
import { ResourcePersonalTools } from './ResourcePersonalTools';
import { ResourceName } from './ResourceName';
import { ResourceRetention, resourceExpiry, useResourceClock } from './ResourceRetention';
import { CreationAttemptHistory } from '../creation-history/CreationAttemptHistory';
import { PageHeader } from '../../components/PageHeader';
import { OperationProgress } from '../../components/OperationProgress';
import { useOptionalAuthSession } from '../../features/auth/auth-session';
import { useGlobalStore } from '../../app/providers/global-store';
import { useOptionalPlatformState } from '../../app/usePlatformState';
import { dataQueryKeys } from '../../services/data/query-hooks';
import { usePlatformDataContext } from '../../services/data/platform-data-provider';
import { resourceCenterApi, resourceSavedMessage, resourceCenterKey, resourceContentUrl, resourceMediaUrl, type ResourceFilters, type ResourceItem, type ResourceUploadResult } from '../../services/resource-center-api';
import { ResourceBasicData } from './ResourceBasicData';
import { ResourceArchiveHealth } from './ResourceArchiveHealth';
import { ResourceStorageHealth } from './ResourceStorageHealth';
import { ResourceDialog } from './ResourceDialog';
import { ResourceUpload } from './ResourceUpload';
import { ResourceImageSimilarity } from './ResourceImageSimilarity';
import { ResourceMarks } from './ResourceMarks';
import { videoMarksChanged } from '../../services/video-favorites-api';
import './resource-center.css';

const categories = [{ id: 'image', label: '图片', Icon: ImageIcon }, { id: 'video', label: '视频素材', Icon: Film }, { id: 'ai-video', label: 'AI视频', Icon: Sparkles }] as const;
const sources = { upload: '自行上传', manual: '手动保存', favorite: '收藏', like: '喜欢', snapshot: '选品快照', generation: '裂变生成' } as const;
const statuses = { ready: '已就绪', pending: '待入库', processing: '处理中', failed: '失败', cancelled:'已取消', unavailable: '不可用' } as const;
function ResourceProgress({item}:{item:ResourceItem}){return item.taskStatus&&<div className="rc-generation-progress">{['queued','running'].includes(item.taskStatus)?<><span>{item.progressInfo?.stage||(item.taskStatus==='queued'?'排队中':'生成中')}</span><progress aria-label="生成进度" max={100} value={item.progressInfo?.kind==='indeterminate'?undefined:item.progress??0}/></>:<span>{item.status==='ready'&&['failed','cancelled'].includes(item.taskStatus)?'部分成片已保存，任务'+(item.taskStatus==='failed'?'失败':'已取消'):item.taskStatus==='succeeded'?'生成完成':statuses[item.status]}</span>}</div>;}
const date = (value: string) => new Date(value).toLocaleString('zh-CN', { hour12: false });
function sourceLabel(item: ResourceItem) { return [...new Set(item.sources.map(source => sources[source.type]))].join(' · '); }
function dimensions(item: ResourceItem) { return item.width && item.height ? item.width + ' × ' + item.height : ''; }
function duration(item: ResourceItem) { const seconds = Math.round(item.durationSeconds ?? 0); return seconds ? Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') : ''; }
function useDownloadController() {
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  return controller;
}
function ResourceCover({ item, retryKey }: { item: ResourceItem; retryKey:number }) {
  const [failed, setFailed] = useState(false);
  const reportFailure=useFailureReporter('封面加载');
  useEffect(()=>setFailed(false),[item.id,item.coverUrl,item.status,retryKey]);
  return <>{item.coverUrl && item.status!=='unavailable' && !failed ? <img src={resourceMediaUrl(item.coverUrl)} alt={item.title} loading="lazy" decoding="async" onError={() => {setFailed(true);reportFailure('封面暂不可用，请稍后刷新重试');}}/>
    : <div className="rc-cover-empty">{item.category === 'image' ? <ImageIcon size={32}/> : <Film size={32}/>}<span>{item.status==='unavailable' ? '资源不可用' : failed ? '封面暂不可用' : '暂无封面'}</span></div>}</>;
}
function ResourcePreview({ itemId, scope, visibility, onClose }: { itemId: string; scope: string; visibility:'visible'|'hidden'; onClose(): void }) {
  const controller = useDownloadController();
  const detail = useQuery({ queryKey: [...resourceCenterKey, scope, 'detail', itemId, visibility], queryFn: ({ signal }) => resourceCenterApi.detail(itemId, signal, visibility), staleTime: 0, refetchInterval:query=>['queued','running'].includes(query.state.data?.taskStatus??'')?3000:false });
  const [error, setError] = useFailureState('资源操作'), [downloading, setDownloading] = useState(false);
  const now = useResourceClock(detail.data ? resourceExpiry(detail.data) : Infinity);
  const item = detail.data && (!detail.data.expiresAt || resourceExpiry(detail.data) > now) ? detail.data : undefined;
  const download = async () => {
    if (!item || downloading) return;
    setDownloading(true); setError('');
    controller.current = new AbortController();
    try { await resourceCenterApi.download(item, controller.current.signal); } catch (cause) { setError(cause); }
    finally { setDownloading(false); }
  };
  return <ResourceDialog title={item?.title ?? '资源详情'} onClose={onClose}>
    {detail.isLoading && <OperationProgress title="正在读取资源"/>}
    {detail.data && !item && <p role="status">资源已到期，请重新上传文件。</p>}
    {detail.isError && <div className="rc-empty" role="alert"><p>资源不存在、已移除或暂时无法读取。</p><button className="btn outline" onClick={() => void detail.refetch()}><RefreshCw size={16}/>重试</button></div>}
    {item && !detail.isError && <>
      <div className="rc-preview">{item.permittedActions.preview ? (item.category === 'image' ? <img src={resourceContentUrl(item)} alt={item.title} onError={() => setError('图片暂时无法读取，请稍后重试')}/>
        : <video src={resourceContentUrl(item)} controls playsInline preload="metadata" poster={item.coverUrl ? resourceMediaUrl(item.coverUrl) : undefined} onError={() => setError('视频暂时无法读取，请稍后重试')}/>)
        : <p>{statuses[item.status]}</p>}</div>
      {error && <p role="alert" className="rc-error">{error}</p>}
      <dl className="rc-details"><div><dt>来源</dt><dd>{sourceLabel(item)}</dd></div><div><dt>状态</dt><dd>{statuses[item.status]}</dd></div><div><dt>保存时间</dt><dd>{date(item.savedAt)}</dd></div>{dimensions(item) && <div><dt>尺寸</dt><dd>{dimensions(item)}</dd></div>}{duration(item) && <div><dt>时长</dt><dd>{duration(item)}</dd></div>}{item.variantIndex !== null && <div><dt>成片序号</dt><dd>{item.variantIndex}</dd></div>}{item.generationVersion&&<div><dt>版本</dt><dd>{item.generationVersion}</dd></div>}</dl>
      <details><summary>保存来源（{item.sources.length}）{(item.duplicateCount??1)>1?' · 已合并 '+item.duplicateCount+' 个记录':''}</summary><ul>{item.sources.map(source=><li key={source.type+source.id+source.slot}>{sources[source.type]} · {source.context?.title||source.slot||'资源'} · {date(source.createdAt)}</li>)}</ul></details>
      <ResourceRetention item={item} now={now}/><ResourceProgress item={item}/>{item.taskError&&<p className="rc-error" role="alert">{item.taskError}</p>}
      <ResourcePersonalTools key={item.id} item={item}/>{item.batchId&&<CreationAttemptHistory batchId={item.batchId}/>}
      <details className="rc-technical"><summary>技术信息</summary><dl className="rc-details"><div><dt>格式</dt><dd>{item.mimeType ?? '未知'}</dd></div><div><dt>大小</dt><dd>{item.byteSize ? (item.byteSize / 1024 / 1024).toFixed(2) + ' MB' : '未知'}</dd></div>{item.productId && <div><dt>商品 ID</dt><dd>{item.productId}</dd></div>}</dl></details>
      <footer><ResourceMarks item={item}/>{[...new Set(item.sources.filter(source=>source.type==='snapshot').map(source=>source.id))].map(id=><Link key={id} className="btn outline" to={"/product-selection?snapshot="+encodeURIComponent(id)}>返回选品快照</Link>)}{item.permittedActions.openWorkspace && <Link className="btn outline" to={item.workspaceUrl??"/creation-history"}>返回工作台</Link>}{item.permittedActions.download && <button className="btn primary" disabled={downloading} onClick={() => void download()}><ArrowDownToLine size={16}/>{downloading ? '下载中' : '下载'}</button>}</footer>
    </>}
  </ResourceDialog>;
}

export function ResourceCenterPage() {
  const auth = useOptionalAuthSession();
  const workspaceId = useGlobalStore(store => store.currentWorkspace?.id);
  const refreshing = useGlobalStore(store => store.workspaceDataRefreshing);
  const scope = JSON.stringify([auth?.session?.id, auth?.session?.workspaceId, workspaceId]);
  return refreshing ? <OperationProgress title="正在切换工作空间"/> : <ResourceGallery key={scope} scope={scope}/>;
}
function ResourceGallery({ scope }: { scope: string }) {
  const controller = useDownloadController();
  const {role}=useRole(),canManage=canManageResources(role);
  const [selected,setSelected]=useState<Set<string>>(new Set()),[managing,setManaging]=useState(false),[confirmManage,setConfirmManage]=useState(false);
  const { client } = usePlatformDataContext();
  const queryClient = useQueryClient(), platform = useOptionalPlatformState();
  useEffect(()=>{
    const sync=()=>{void queryClient.invalidateQueries({queryKey:resourceCenterKey});};
    window.addEventListener(videoMarksChanged,sync);
    return()=>window.removeEventListener(videoMarksChanged,sync);
  },[queryClient]);
  const [view, setView] = useState<'gallery' | 'basic'>('gallery');
  const [healthOpen,setHealthOpen]=useState(false);
  const [storageOpen,setStorageOpen]=useState(false);
  const [similarityOpen,setSimilarityOpen]=useState(false);
  const [filters, setFilters] = useState<ResourceFilters>({ category: 'image', sort: 'newest' });
  const [search, setSearch] = useState('');
  const [productSearch, setProductSearch] = useState('');
  const [moreOpen, setMoreOpen] = useState(false);
  const snapshots=useInfiniteQuery({queryKey:[...resourceCenterKey,scope,'snapshot-options'],initialPageParam:1,
    queryFn:({pageParam,signal})=>resourceCenterApi.snapshots(pageParam,signal),
    getNextPageParam:(last,pages)=>pages.length*20<last.total?pages.length+1:undefined,
    enabled:view==='gallery' && filters.source==='snapshot'});
  const products = useQuery({ queryKey: ['resource-upload-products', scope], queryFn: () => client.products.list(), enabled: moreOpen && view === 'gallery' });
  const [from, setFrom] = useState(''), [to, setTo] = useState('');
  const [upload, setUpload] = useState<'image' | 'video' | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [warning, setWarning] = useState('');
  const [downloadId, setDownloadId] = useState<string | null>(null);
  const [error, setError] = useFailureState('资源操作');
  const summary = useQuery({ queryKey: [...resourceCenterKey, scope, 'summary'], queryFn: ({ signal }) => resourceCenterApi.summary(signal), enabled: view === 'gallery', refetchInterval: 60000 });
  const [coverRetryKey,setCoverRetryKey]=useState(0);
  const resources = useInfiniteQuery({
    queryKey: [...resourceCenterKey, scope, 'items', filters],
    queryFn: ({ pageParam, signal }) => resourceCenterApi.list(filters, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: last => last.pageInfo.hasMore ? last.pageInfo.nextCursor ?? undefined : undefined,
    enabled: view === 'gallery',
    refetchInterval:query=>query.state.data?.pages.some(page=>page.items.some(item=>['queued','running'].includes(item.taskStatus??'')))?3000:60000,
  });
  useEffect(()=>{setSelected(new Set());setConfirmManage(false);},[filters]);
  const loadedItems = [...new Map(resources.data?.pages.flatMap(page => page.items).map(item => [item.id, item]) ?? []).values()];
  const now = useResourceClock(Math.min(...loadedItems.filter(item => item.expiresAt && resourceExpiry(item) > Date.now()).map(resourceExpiry)));
  const items = loadedItems.filter(item => !item.expiresAt || resourceExpiry(item) > now);
  const expiredIds = loadedItems.filter(item => item.expiresAt && resourceExpiry(item) <= now).map(item => item.id).sort().join(',');
  useEffect(() => { if (expiredIds) void queryClient.invalidateQueries({queryKey: resourceCenterKey}); }, [expiredIds, queryClient]);
  const reportedTotal = resources.data?.pages[0]?.total;
  const total = reportedTotal === undefined ? undefined : Math.max(0, reportedTotal - (loadedItems.length - items.length));
  const activeTasks=items.filter(item=>item.generationTaskId&&['queued','running'].includes(item.taskStatus??'')).map(item=>item.generationTaskId!).sort().join(',');
  useEffect(()=>{for(const id of activeTasks.split(',').filter(Boolean))watchGenerationArchive(id,scope);},[activeTasks,scope]);
  useEffect(()=>{void queryClient.invalidateQueries({queryKey:[...resourceCenterKey,scope,'summary']});},[activeTasks,scope,queryClient]);
  const managementLock=useRef(false);
  const manage=async()=>{if(managementLock.current||!selected.size||selected.size>100)return;managementLock.current=true;setManaging(true);setError('');const abort=new AbortController();controller.current=abort;
    try{const result=await resourceCenterApi.manage([...selected],filters.visibility==='hidden'?'restore':'hide',abort.signal);
      if(abort.signal.aborted)return;setSelected(new Set(result.failed.map(item=>item.id)));setConfirmManage(false);
      if(result.succeeded.length)platform?.notify(String(result.succeeded.length)+(filters.visibility==='hidden'?' 项资源已恢复到资源中心':' 项资源已移出'),{duration:3500});
      if(result.failed.length)setError(String(result.failed.length)+' 项无权访问或来源已失效，未修改');
      void queryClient.invalidateQueries({queryKey:resourceCenterKey});
    }catch(e){if(!abort.signal.aborted)setError(e);}finally{managementLock.current=false;if(!abort.signal.aborted)setManaging(false);}};
  const categoryLabel = categories.find(category => category.id === filters.category)!.label;
  const save = (result: ResourceUploadResult) => {
    setUpload(null); setWarning(result.warning ?? '');
    if (result.resourceCenter.saved && result.resourceCenter.itemId) platform?.notify(resourceSavedMessage(result.resourceCenter), { duration: 3500 });
    if(result.warning)setError(result.warning);
    void queryClient.invalidateQueries({ queryKey: resourceCenterKey });
    void queryClient.invalidateQueries({ queryKey: dataQueryKeys.assets() });
    void queryClient.invalidateQueries({ queryKey: dataQueryKeys.videoMaterials() });
  };
  const download = async (item: ResourceItem) => {
    if (downloadId) return;
    setDownloadId(item.id); setError('');
    controller.current = new AbortController();
    try { const fresh = await resourceCenterApi.detail(item.id, controller.current.signal, filters.visibility??'visible'); await resourceCenterApi.download(fresh, controller.current.signal); }
    catch (cause) { setError(cause); }
    finally { setDownloadId(null); }
  };
  const applySearch = () => {
    if (from && to && from > to) { setError('开始日期不能晚于结束日期'); return; }
    setError(''); setFilters(current => ({ ...current, q: search.trim() || undefined, productId: productSearch.trim() || undefined, from: from ? new Date(from + 'T00:00:00').toISOString() : undefined, to: to ? new Date(to + 'T23:59:59.999').toISOString() : undefined }));
  };
  return <div className="page-card resource-center-page rc-page">
    <div className="rc-heading"><PageHeader eyebrow="我的资源" title="资源中心"/><div className="rc-actions">{view==='gallery'&&filters.category==='image'&&<button className="btn outline" onClick={()=>setSimilarityOpen(true)}><ScanSearch size={16}/>相似图片</button>}<button className="btn outline" onClick={()=>setHealthOpen(true)}><ShieldCheck size={16}/>归档检查</button><button className="btn outline" onClick={()=>setStorageOpen(true)}><ScanSearch size={16}/>文件检查</button><button className="btn outline" aria-pressed={view === 'basic'} onClick={() => setView(view === 'basic' ? 'gallery' : 'basic')}><Database size={16}/>{view === 'basic' ? '资源画廊' : '基础资料'}</button>{view === 'gallery' && <><button className="btn outline" onClick={() => setUpload('image')}><ImageIcon size={16}/>上传图片</button><button className="btn primary" onClick={() => setUpload('video')}><Upload size={16}/>上传视频</button></>}</div></div>
    {view === 'basic' ? <ResourceBasicData/> : <>
      <div className="rc-tabs" role="tablist" aria-label="资源分类">{categories.map(({ id, label, Icon }, index) => <button role="tab" aria-selected={filters.category === id} aria-controls="rc-gallery" tabIndex={filters.category === id ? 0 : -1} id={'rc-tab-' + id} key={id} onKeyDown={event => {
        const next = event.key === 'ArrowRight' ? (index + 1) % categories.length : event.key === 'ArrowLeft' ? (index + categories.length - 1) % categories.length : event.key === 'Home' ? 0 : event.key === 'End' ? categories.length - 1 : null;
        if (next === null) return;
        event.preventDefault(); document.getElementById('rc-tab-' + categories[next].id)?.focus();
        setFilters(current => ({ ...current, category: categories[next].id })); setError('');
      }} onClick={() => { setFilters(current => ({ ...current, category: id })); setError(''); }}><Icon size={18}/><span>{label}</span><span className="rc-count">{summary.data?.categories[id] ?? '—'}</span></button>)}</div>
      <form className="rc-filters" onSubmit={event => { event.preventDefault(); applySearch(); }}>
        <label className="rc-search"><Search size={16}/><input aria-label="搜索资源" placeholder="搜索资源名称" value={search} onChange={event => setSearch(event.target.value)}/></label>
        <select aria-label="来源筛选" value={filters.source ?? ''} onChange={event => setFilters(current => ({ ...current, snapshotId:undefined, source: event.target.value as ResourceFilters['source'] || undefined }))}><option value="">全部来源</option>{Object.entries(sources).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
        {filters.source==='snapshot' && <><select aria-label="快照筛选" value={filters.snapshotId??''} onChange={event=>setFilters(current=>({...current,snapshotId:event.target.value||undefined}))}><option value="">全部选品快照</option>{snapshots.data?.pages.flatMap(page=>page.items).map(snapshot=><option key={snapshot.id} value={snapshot.id}>{snapshot.name??date(snapshot.createdAt)}</option>)}</select>{snapshots.hasNextPage && <button className="btn outline" type="button" disabled={snapshots.isFetchingNextPage} onClick={()=>void snapshots.fetchNextPage()}>加载更多快照</button>}{snapshots.isError && <button className="btn outline" type="button" onClick={()=>void snapshots.refetch()}>重试快照列表</button>}</>}
        <select aria-label="状态筛选" value={filters.status ?? ''} onChange={event => setFilters(current => ({ ...current, status: event.target.value as ResourceFilters['status'] || undefined }))}><option value="">全部状态</option>{Object.entries(statuses).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
        <select aria-label="排序" value={filters.sort} onChange={event => setFilters(current => ({ ...current, sort: event.target.value as ResourceFilters['sort'] }))}><option value="newest">最近保存</option><option value="oldest">最早保存</option></select>
        <button className="icon-btn" type="submit" title="搜索" aria-label="搜索"><Search size={18}/></button>
        <button className="icon-btn" type="button" title="刷新资源" aria-label="刷新资源" disabled={resources.isFetching} onClick={() => {setCoverRetryKey(key=>key+1); void resources.refetch(); void summary.refetch(); }}><RefreshCw size={18}/></button>
        <details className="rc-filter-more" onToggle={event => setMoreOpen(event.currentTarget.open)}><summary>更多筛选<ChevronDown size={14}/></summary><div><label>关联商品<select value={productSearch} disabled={products.isLoading} onChange={event => setProductSearch(event.target.value)}><option value="">全部商品</option>{products.data?.map(product => <option key={product.id} value={product.id}>{product.name}</option>)}</select></label><label>开始日期<input type="date" value={from} onChange={event => setFrom(event.target.value)}/></label><label>结束日期<input type="date" value={to} onChange={event => setTo(event.target.value)}/></label><button className="btn outline" type="submit">应用</button></div>{products.isError && <p role="alert">关联商品加载失败。<button type="button" className="btn outline small" onClick={() => void products.refetch()}>重试商品</button></p>}</details>
      </form>
      {error && <p className="rc-error" role="alert">{error}</p>}{warning && <p className="rc-warning" role="alert">{warning}</p>}
      {summary.isError && <p className="rc-error" role="alert">分类数量暂不可用。<button className="btn outline small" onClick={() => void summary.refetch()}>重试数量</button></p>}
      <div className="rc-management"><label>资源范围<select aria-label="资源范围" value={filters.visibility??'visible'} onChange={event=>setFilters(current=>({...current,visibility:event.target.value as 'visible'|'hidden'}))}><option value="visible">我的资源</option><option value="hidden">已移出</option></select></label>{canManage&&<><label><input type="checkbox" aria-label="选择当前已加载资源" disabled={!items.length||managing} checked={items.length>0&&items.slice(0,100).every(item=>selected.has(item.id))} onChange={event=>setSelected(event.target.checked?new Set(items.slice(0,100).map(item=>item.id)):new Set())}/>已加载项（最多100项）</label><span>已选 {selected.size} 项</span><button className="btn outline small" disabled={!selected.size||selected.size>100||managing} onClick={()=>filters.visibility==='hidden'?void manage():setConfirmManage(true)}>{filters.visibility==='hidden'?'恢复所选':'移出所选'}</button></>}</div>
      <div className="rc-results"><span>{total === undefined ? categoryLabel : '共 ' + total + ' 项'}</span>{resources.isFetching && !resources.isLoading && <span role="status">正在更新</span>}</div>
      <section role="tabpanel" id="rc-gallery" aria-labelledby={'rc-tab-' + filters.category}>
        {resources.isLoading && <OperationProgress title="正在加载资源"/>}
        {resources.isError && <div className="rc-empty" role="alert"><p>资源加载失败，请稍后重试。</p><button className="btn outline" onClick={() => void resources.refetch()}><RefreshCw size={16}/>重试</button></div>}
        {!resources.isLoading && !resources.isError && !items.length && <div className="rc-empty" role="status"><ImageIcon size={36}/><h3>暂无{categoryLabel}</h3>{filters.q || filters.source || filters.status || filters.from || filters.to || filters.productId ? <button className="btn outline" onClick={() => { setFilters({ category: filters.category, sort: 'newest' }); setSearch(''); setProductSearch(''); setFrom(''); setTo(''); }}>清除筛选</button> : filters.category !== 'ai-video' && <button className="btn outline" onClick={() => setUpload(filters.category as 'image' | 'video')}><Upload size={16}/>{filters.category === 'image' ? '上传图片' : '上传视频'}</button>}</div>}
        <div className="rc-grid">{items.map(item => <article key={item.id} className="rc-item">
          <button className="rc-cover" title={'查看 ' + item.title} aria-label={'查看 ' + item.title} onClick={() => setPreviewId(item.id)}><ResourceCover key={item.coverUrl} item={item} retryKey={coverRetryKey}/>{item.category !== 'image' && item.permittedActions.preview && <span className="rc-play"><Play size={24}/></span>}<span className={'rc-status rc-status-' + item.status}>{statuses[item.status]}</span>{duration(item) && <span className="rc-duration">{duration(item)}</span>}</button>
          <div className="rc-item-body">{canManage&&<label className="rc-select"><input type="checkbox" aria-label={"选择 "+item.title} checked={selected.has(item.id)} disabled={managing||(!selected.has(item.id)&&selected.size>=100)} onChange={event=>setSelected(current=>{const next=new Set(current);if(event.target.checked)next.add(item.id);else next.delete(item.id);return next;})}/>选择</label>}<ResourceName item={item} canRename={canManage}/><ResourceProgress item={item}/><ResourceRetention item={item} now={now}/><div className="rc-item-footer"><time dateTime={item.savedAt}>{date(item.savedAt)}</time><span className="rc-item-tools"><ResourceMarks item={item}/>{item.permittedActions.download && <button className="icon-btn" title={'下载 ' + item.title} aria-label={'下载 ' + item.title} disabled={Boolean(downloadId)} onClick={() => void download(item)}><ArrowDownToLine size={17}/></button>}</span></div></div>
        </article>)}</div>
        {resources.hasNextPage && <div className="rc-pagination"><button className="btn outline" disabled={resources.isFetching} onClick={() => void resources.fetchNextPage()}><ChevronDown size={16}/>{resources.isFetchingNextPage ? '加载中' : '加载更多'}</button></div>}
      </section>
    </>}
    {confirmManage&&<ResourceDialog title="移出所选资源" busy={managing} onClose={()=>setConfirmManage(false)}><p>将 {selected.size} 项资源从本人资源中心移出。原文件、喜欢和收藏均保留，可在“已移出”中恢复。</p><footer><button className="btn outline" disabled={managing} onClick={()=>setConfirmManage(false)}>取消</button><button className="btn primary" disabled={managing} onClick={()=>void manage()}>{managing?'正在移出':'确认移出'}</button></footer></ResourceDialog>}
    {similarityOpen&&<ResourceImageSimilarity scope={scope} canManage={canManage} onClose={()=>setSimilarityOpen(false)}/>}
    {healthOpen&&<ResourceArchiveHealth scope={scope} onClose={()=>setHealthOpen(false)}/>}
    {storageOpen&&<ResourceStorageHealth scope={scope} onClose={()=>setStorageOpen(false)}/>}
    {upload && <ResourceUpload scope={scope} kind={upload} onClose={() => setUpload(null)} onSaved={save}/>}
    {previewId && <ResourcePreview key={previewId} scope={scope} visibility={filters.visibility??'visible'} itemId={previewId} onClose={() => setPreviewId(null)}/>}
  </div>;
}
