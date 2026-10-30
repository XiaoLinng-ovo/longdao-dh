import { OperationProgress } from '../../components/OperationProgress';
import { useEffect, useId, useRef, useState } from 'react';
import { Card } from '../../components/ui';
import { originalFissionApi, type ProductBrief, type VideoConfiguration } from '../../services/fission-pipeline-api';
import { apiBaseUrl } from '../../services/api-config';
import { FissionValidationModal } from './FissionValidationModal';
import { saveAssetToResourceCenter } from '../../services/asset-resource-api';

type Props = { productId?: string; busy: boolean; method: Record<string, unknown> | null; onReady: (ready: { product: boolean; video: boolean }) => void; onProductSaved: () => void; onVideoLimitChange?: (limit: number | undefined) => void; onDirtyChange?: (dirty:boolean)=>void };
const emptyBrief: ProductBrief = { name: '', facts: [], appearance: '', prohibitedClaims: '', imageAssetIds: [] };
const methodLabels: Record<string, string> = { hookPattern: '开场吸引方式', pacing: '节奏安排', demonstration: '卖点展示方法', conversion: '行动引导', reusableTechniques: '可借鉴的方法', avoidCopying: '需要重新设计的内容' };
const videoDurations = [5, 15, 30, 45, 60, 120, 180];

export function OriginalCreativePanel({ productId, busy, method, onReady, onProductSaved, onVideoLimitChange, onDirtyChange }: Props) {
  const modelId = useId();
  const savedDuration = useRef(30);
  const [brief, setBrief] = useState<ProductBrief>(emptyBrief);
  const [facts, setFacts] = useState('');
  const [config, setConfig] = useState<VideoConfiguration | null>(null);
  const [dirty, setDirty] = useState(false);
  const [videoDirty, setVideoDirty] = useState(false);
  const [working, setWorking] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [resourceSavingId, setResourceSavingId] = useState<string | null>(null);
  const [resourceSavedIds, setResourceSavedIds] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    const controller = new AbortController();
    setLoaded(false); setBrief(emptyBrief); setFacts(''); setDirty(false); setError('');
    void Promise.all([
      productId ? originalFissionApi.request<ProductBrief>(`fission-pipeline/products/${productId}`, 'GET', undefined, controller.signal) : Promise.resolve(emptyBrief),
      originalFissionApi.request<VideoConfiguration>('fission-pipeline/video-config', 'GET', undefined, controller.signal),
    ]).then(([product, video]) => {
      if (controller.signal.aborted) return;
      onVideoLimitChange?.(video.canEdit ? undefined : 3);
      const allowedDurations = video.canEdit ? video.allowedDurations ?? videoDurations : [5];
      savedDuration.current = video.canEdit ? video.durationSeconds ?? 30 : 5;
      const legacyDuration = !allowedDurations.includes(savedDuration.current);
      const model = video.model.trim() ? video.model : video.connections.find(c => c.id === video.configId)?.model?.trim() ?? '';
      setBrief(product); setFacts(product.facts.join('\n')); setConfig({ ...video, allowedDurations, model, durationSeconds: legacyDuration ? 30 : savedDuration.current }); setVideoDirty(video.canEdit && (legacyDuration || model !== video.model)); setLoaded(true);
    }).catch(e => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '读取资料失败'); });
    return () => controller.abort();
  }, [productId, onVideoLimitChange]);
  const productReady = loaded && Boolean(brief.revision) && !dirty && !working;
  const videoReady = loaded && Boolean(config?.configId && config?.model.trim()) && !videoDirty && !working;
  const dirtyRef=useRef(onDirtyChange);dirtyRef.current=onDirtyChange;
  useEffect(()=>{dirtyRef.current?.(dirty||videoDirty);},[dirty,videoDirty]);
  useEffect(() => { onReady({ product: productReady, video: videoReady }); }, [productReady, videoReady, onReady]);
  function edit(next: Partial<ProductBrief>) { setBrief(b => ({ ...b, ...next })); setDirty(true); setMessage(''); }
  async function perform(action: () => Promise<void>) {
    setWorking(true); setError(''); setMessage('');
    try { await action(); } catch (e) { setError(e instanceof Error ? e.message : '保存失败'); } finally { setWorking(false); }
  }
  async function saveImageToResourceCenter(assetId: string) {
    if (resourceSavingId || resourceSavedIds.has(assetId)) return;
    setResourceSavingId(assetId); setError(''); setMessage('');
    try {
      await saveAssetToResourceCenter(assetId, `${brief.name || '商品'}商品图`);
      setResourceSavedIds(current => new Set(current).add(assetId));
      setMessage('商品图片已保存到资源中心');
    } catch (cause) { setError(cause instanceof Error ? cause.message : '保存商品图片失败'); }
    finally { setResourceSavingId(null); }
  }
  return <Card title="原创改编与真实商品资料"  className="mt fission-original-panel">
    <OperationProgress active={working || Boolean(resourceSavingId)} title={working ? '正在保存商品资料与生成配置' : '正在保存商品图片'} />
    <OperationProgress active={!loaded&&!error} title="正在加载商品资料与视频配置" />
    <div className="fission-original-grid">
      <section className="fission-original-method" aria-label="视频表现方法">
        {method ? <div className="storyboard-detail"><h4>已拆解的表现方法</h4>{Object.entries(methodLabels).map(([key, label]) => {
          const value = method[key]; return value ? <p key={key}><b>{label}：</b>{Array.isArray(value) ? value.join('；') : String(value)}</p> : null;
        })}</div> : <p className="fission-analysis-status">暂无表现方法分析</p>}
      </section>
      <section className="fission-original-product" aria-label="商品资料与生成配置">
      <fieldset className="fission-brief-fields" disabled={busy || working || !loaded || !productId}>
      <label className="fission-brief-wide">商品名称<input className="ui-input" value={brief.name} onChange={e => edit({ name: e.target.value })} maxLength={200} /></label>
      <label className="fission-brief-wide">已确认的商品事实<textarea className="ui-input" rows={4} value={facts} onChange={e => { setFacts(e.target.value); setDirty(true); setMessage(''); }} /></label>
      <label>商品外观约束<textarea className="ui-input" rows={2} value={brief.appearance} onChange={e => edit({ appearance: e.target.value })} maxLength={1500} /></label>
      <label>禁止或未经证实的宣传内容<textarea className="ui-input" rows={2} value={brief.prohibitedClaims} onChange={e => edit({ prohibitedClaims: e.target.value })} maxLength={1500} /></label>
      <label className="fission-brief-wide fission-brief-upload">真实商品图片<input type="file" accept="image/png,image/jpeg,image/webp" multiple onChange={e => {
        const files = Array.from(e.target.files ?? []); e.target.value = '';
        void perform(async () => {
          if (files.length + brief.imageAssetIds.length > 4) throw new Error('最多上传 4 张商品图');
          const ids: string[] = [];
          for (const file of files) ids.push(await originalFissionApi.uploadImage(file));
          edit({ imageAssetIds: [...brief.imageAssetIds, ...ids] });
        });
      }} /></label>
      {brief.imageAssetIds.length > 0 && <div className="fission-brief-wide fission-brief-previews">{brief.imageAssetIds.map((id, index) => <div className="fission-brief-image" key={id}>
        <img src={`${apiBaseUrl.replace(/\/$/, '')}/api/v1/assets/${encodeURIComponent(id)}/content`} alt={`真实商品图 ${index + 1}`} />
        <button className="btn outline small" disabled={resourceSavingId === id || resourceSavedIds.has(id)} onClick={() => void saveImageToResourceCenter(id)}>{resourceSavingId === id ? '保存中…' : resourceSavedIds.has(id) ? '已保存到资源中心' : '保存到资源中心'}</button>
        <button className="btn outline small" onClick={() => edit({ imageAssetIds: brief.imageAssetIds.filter(x => x !== id) })}>移除第 {index + 1} 张</button>
      </div>)}</div>}
      <div className="fission-brief-wide fission-brief-actions">
      <button className="btn outline" onClick={() => void perform(async () => {
        const saved = await originalFissionApi.request<ProductBrief>(`fission-pipeline/products/${productId}`, 'PUT', { ...brief, facts: facts.split('\n').map(s => s.trim()).filter(Boolean) });
        setBrief(saved); setFacts(saved.facts.join('\n')); setDirty(false); onProductSaved(); setMessage('商品资料已保存');
      })}>{working ? '处理中…' : productReady ? '重新确认商品资料' : '确认并保存商品资料'}</button>
      </div>
      </fieldset>
    {config?.canEdit ? <details className="fission-video-settings"><summary>AI 视频生成连接{config ? ` · ${config.durationSeconds} 秒` : ''}{videoReady ? ' · 已保存' : ' · 待配置'}</summary>
      <fieldset className="fission-brief-fields fission-video-fields" disabled={busy || working}>
        <label>视频生成连接<select className="ui-select" disabled={config.configId === 'platform:video_generation'} value={config.configId} onChange={e => {
          const configId = e.target.value;
          if (configId === config.configId) return;
          const model = config.connections.find(c => c.id === configId)?.model?.trim() ?? '';
          setConfig({ ...config, configId, model }); setVideoDirty(true); setMessage('');
        }}><option value="">请选择</option>{config.connections.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label htmlFor={modelId}><span id={`${modelId}-label`}>视频模型</span><input id={modelId} aria-labelledby={`${modelId}-label`} className="ui-input" disabled={config.configId === 'platform:video_generation'} value={config.model} placeholder="填写该连接支持的视频模型 ID" aria-describedby={`${modelId}-hint`} onChange={e => { setConfig({ ...config, model: e.target.value }); setVideoDirty(true); }} /><small id={`${modelId}-hint`}>填写视频接口支持的模型 ID，不是连接名称；聊天模型不能代替视频生成模型。</small></label>
        <label>画幅<select className="ui-select" value={config.size} onChange={e => { setConfig({ ...config, size: e.target.value as VideoConfiguration['size'] }); setVideoDirty(true); }}><option value="720x1280">竖屏 9:16</option><option value="1280x720">横屏 16:9</option></select></label>
        <label>成片时长<select className="ui-select" value={config.durationSeconds} onChange={e => { setConfig({ ...config, durationSeconds: Number(e.target.value) }); setVideoDirty(true); setMessage(''); }}>{(config.allowedDurations ?? (config.canEdit ? videoDurations : [5])).map(seconds => <option key={seconds} value={seconds}>{seconds} 秒</option>)}</select></label>
        <div className="fission-brief-actions"><button className="btn outline" onClick={() => void perform(async () => {
          const configId = config.configId.trim();
          const model = config.model.trim();
          if (!configId) throw new Error('请选择视频生成连接');
          if (!model) throw new Error('请填写视频模型 ID。连接名称不能代替视频模型，请填写该连接支持的视频模型名称。');
          const saved = await originalFissionApi.request<VideoConfiguration>('fission-pipeline/video-config', 'PUT', { configId, model, size: config.size, durationSeconds: config.durationSeconds });
          const durationChanged = savedDuration.current !== saved.durationSeconds;
          savedDuration.current = saved.durationSeconds;
          setConfig({ ...config, ...saved }); setVideoDirty(false);
          if (durationChanged) onProductSaved();
          setMessage(durationChanged ? '视频时长已保存，请重新生成分镜。' : '视频生成配置已保存。');
        })}>保存视频生成配置</button></div>
      </fieldset>
    </details> : config && <p className="fission-model-user-status" role="status">视频生成配置已由平台统一管理，可直接生成内容。</p>}
    {dirty && <p className="fission-analysis-status">商品资料有未保存修改</p>}
    <FissionValidationModal message={error} onClose={() => setError('')} />
    {message && <p role="status">{message}</p>}
      </section>
    </div>
  </Card>;
}
