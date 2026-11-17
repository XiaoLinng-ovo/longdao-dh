import { OperationProgress } from '../../components/OperationProgress';
import { useEffect, useId, useRef, useState } from 'react';
import { Card } from '../../components/ui';
import { originalFissionApi, type ProductBrief, type VideoConfiguration } from '../../services/fission-pipeline-api';
import { apiBaseUrl } from '../../services/api-config';
import { FissionValidationModal } from './FissionValidationModal';
import { saveAssetToResourceCenter } from '../../services/asset-resource-api';
import { ReferenceImagePreview } from './ReferenceImagePreview';

type Props = { productId?: string; recreationSessionId?: string; busy: boolean; method: Record<string, unknown> | null; operatorMode?:boolean; onReady: (ready: { product: boolean; video: boolean }) => void; onProductSaved: () => void; onDirtyChange?: (dirty:boolean)=>void };
const emptyBrief: ProductBrief = { name: '', facts: [], appearance: '', prohibitedClaims: '', imageAssetIds: [] };
const methodLabels: Record<string, string> = { hookPattern: '开场吸引方式', pacing: '节奏安排', demonstration: '卖点展示方法', conversion: '行动引导', reusableTechniques: '可借鉴的方法', avoidCopying: '需要重新设计的内容' };
const videoDurations = [4, 5, 6, 7, 8, 9, 10, 11, 12];

function MainImagePreview({ src }: { src: string }) {
  return <div className="fission-brief-wide fission-brief-previews"><div className="fission-brief-image">
    <ReferenceImagePreview src={src} alt="商品主图" missingMessage="商品主图无法预览，可上传参考图" />
    <span>默认参考图</span>
  </div></div>;
}

export function OriginalCreativePanel({ productId, recreationSessionId, busy, method, operatorMode=false, onReady, onProductSaved, onDirtyChange }: Props) {
  const modelId = useId();
  const savedDuration = useRef(5);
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
  const isRecreation = Boolean(recreationSessionId);
  const briefPath = recreationSessionId ? `recreation-sessions/${recreationSessionId}` : productId ? `fission-pipeline/products/${productId}` : '';
  useEffect(() => {
    const controller = new AbortController();
    setLoaded(false); setBrief(emptyBrief); setFacts(''); setDirty(false); setError('');
    void Promise.all([
      briefPath ? originalFissionApi.request<ProductBrief>(briefPath, 'GET', undefined, controller.signal) : Promise.resolve(emptyBrief),
      originalFissionApi.request<VideoConfiguration>('fission-pipeline/video-config', 'GET', undefined, controller.signal).catch(e=>{if(!operatorMode)throw e;return null;}),
    ]).then(([product, video]) => {
      if (controller.signal.aborted) return;
      if(!video){setBrief(product);setFacts(product.facts.join('\n'));setConfig(null);setLoaded(true);return;}
      const allowedDurations = videoDurations;
      savedDuration.current = video.durationSeconds ?? 5;
      const legacyDuration = !allowedDurations.includes(savedDuration.current);
      const model = video.model.trim() ? video.model : video.connections.find(c => c.id === video.configId)?.model?.trim() ?? '';
      setBrief(product); setFacts(product.facts.join('\n')); setConfig({ ...video, allowedDurations, model, durationSeconds: legacyDuration ? 5 : savedDuration.current }); setVideoDirty(Boolean((video.canEditParameters || video.canEdit) && legacyDuration) || (video.canEdit && model !== video.model)); setLoaded(true);
    }).catch(e => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '读取资料失败'); });
    return () => controller.abort();
  }, [briefPath,operatorMode]);
  const productReady = loaded && Boolean(brief.revision) && (brief.imageAssetIds.length > 0 || (!isRecreation && brief.hasMainImage === true)) && !dirty && !working;
  const videoReady = loaded && Boolean(config?.configId && config?.model.trim()) && !videoDirty && !working;
  const dirtyRef=useRef(onDirtyChange);dirtyRef.current=onDirtyChange;
  useEffect(()=>{dirtyRef.current?.(dirty||(!operatorMode&&videoDirty));},[dirty,videoDirty,operatorMode]);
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
      await saveAssetToResourceCenter(assetId, `${brief.name || (isRecreation ? '复刻' : '商品')}参考图`);
      setResourceSavedIds(current => new Set(current).add(assetId));
      setMessage(isRecreation ? '复刻参考图已保存到资源中心' : '商品图片已保存到资源中心');
    } catch (cause) { setError(cause instanceof Error ? cause.message : isRecreation ? '保存复刻参考图失败' : '保存商品图片失败'); }
    finally { setResourceSavingId(null); }
  }
  const subject = isRecreation ? '复刻资料' : '商品资料';
  const imageLabel = isRecreation ? '复刻参考图' : '真实商品图片';
  const hasUploads = brief.imageAssetIds.length > 0;
  const mainImageSrc = brief.hasMainImage && productId ? `${apiBaseUrl.replace(/\/$/, '')}/api/v1/fission-pipeline/products/${encodeURIComponent(productId)}/main-image?v=${encodeURIComponent(brief.revision ?? '')}` : null;
  return <Card title={isRecreation ? '原创改编与复刻参考资料' : '原创改编与真实商品资料'}  className="mt fission-original-panel">
    <OperationProgress active={working || Boolean(resourceSavingId)} title={working ? `正在保存${subject}与生成配置` : `正在保存${imageLabel}`} />
    <OperationProgress active={!loaded&&!error} title={`正在加载${subject}与视频配置`} />
    <div className="fission-original-grid">
      {!operatorMode&&<section className="fission-original-method" aria-label="视频表现方法">
        {method ? <div className="storyboard-detail"><h4>已拆解的表现方法</h4>{Object.entries(methodLabels).map(([key, label]) => {
          const value = method[key]; return value ? <p key={key}><b>{label}：</b>{Array.isArray(value) ? value.join('；') : String(value)}</p> : null;
        })}</div> : <p className="fission-analysis-status">暂无表现方法分析</p>}
      </section>}
      <section className="fission-original-product" aria-label={`${subject}与生成配置`}>
      <fieldset className="fission-brief-fields" disabled={busy || working || !loaded || !briefPath}>
      <label className="fission-brief-wide">{isRecreation ? '复刻素材名称' : '商品名称'}<input className="ui-input" value={brief.name} onChange={e => edit({ name: e.target.value })} maxLength={200} /></label>
      <label className="fission-brief-wide">{isRecreation ? '已确认的复刻主体事实' : '已确认的商品事实'}<textarea className="ui-input" rows={4} value={facts} onChange={e => { setFacts(e.target.value); setDirty(true); setMessage(''); }} /></label>
      <label>{isRecreation ? '参考图外观约束' : '商品外观约束'}<textarea className="ui-input" rows={2} value={brief.appearance} onChange={e => edit({ appearance: e.target.value })} maxLength={1500} /></label>
      <label>禁止或未经证实的宣传内容<textarea className="ui-input" rows={2} value={brief.prohibitedClaims} onChange={e => edit({ prohibitedClaims: e.target.value })} maxLength={1500} /></label>
      <label className="fission-brief-wide fission-brief-upload">{imageLabel}{!isRecreation && '（选填）'}<input type="file" accept="image/png,image/jpeg,image/webp" multiple onChange={e => {
        const files = Array.from(e.target.files ?? []); e.target.value = '';
        if (!files.length) return;
        void perform(async () => {
          if (files.length + brief.imageAssetIds.length > 4) throw new Error(`最多上传 4 张${isRecreation ? '复刻参考图' : '商品图'}`);
          const ids: string[] = [];
          for (const file of files) ids.push(await originalFissionApi.uploadImage(file));
          edit({ imageAssetIds: [...brief.imageAssetIds, ...ids] });
        });
      }} /></label>
      {loaded && !isRecreation && productId && (hasUploads
        ? <p className="fission-brief-wide fission-analysis-status">参考图：已上传商品图片</p>
        : mainImageSrc ? <MainImagePreview key={mainImageSrc} src={mainImageSrc} />
          : <p className="fission-brief-wide fission-analysis-status">暂无商品主图；生成前请上传参考图</p>)}
      {hasUploads && <div className="fission-brief-wide fission-brief-previews">{brief.imageAssetIds.map((id, index) => <div className="fission-brief-image" key={id}>
        <ReferenceImagePreview src={`${apiBaseUrl.replace(/\/$/, '')}/api/v1/assets/${encodeURIComponent(id)}/content`} alt={`${imageLabel} ${index + 1}`} />
        <button className="btn outline small" disabled={resourceSavingId === id || resourceSavedIds.has(id)} onClick={() => void saveImageToResourceCenter(id)}>{resourceSavingId === id ? '保存中…' : resourceSavedIds.has(id) ? '已保存到资源中心' : '保存到资源中心'}</button>
        <button className="btn outline small" onClick={() => edit({ imageAssetIds: brief.imageAssetIds.filter(x => x !== id) })}>移除第 {index + 1} 张</button>
      </div>)}</div>}
      <div className="fission-brief-wide fission-brief-actions">
      <button className="btn outline" onClick={() => void perform(async () => {
        if (isRecreation && !brief.imageAssetIds.length) throw new Error('请至少上传 1 张复刻参考图');
        const { name, appearance, prohibitedClaims, imageAssetIds } = brief;
        const saved = await originalFissionApi.request<ProductBrief>(briefPath, 'PUT', { name, appearance, prohibitedClaims, imageAssetIds, facts: facts.split('\n').map(s => s.trim()).filter(Boolean) });
        setBrief(saved); setFacts(saved.facts.join('\n')); setDirty(false); onProductSaved(); setMessage(`${subject}已保存`);
      })}>{working ? '处理中…' : productReady ? `重新确认${subject}` : `确认并保存${subject}`}</button>
      </div>
      </fieldset>
    {config && (config.canEditParameters || config.canEdit) ? <details className="fission-video-settings"><summary>视频参数{config ? ` · ${config.durationSeconds} 秒` : ''}{videoReady ? ' · 已保存' : ' · 待配置'}</summary>
      <fieldset className="fission-brief-fields fission-video-fields" disabled={busy || working}>
        {config.canEdit && <><label>视频生成连接<select className="ui-select" disabled={config.configId === 'platform:video_generation'} value={config.configId} onChange={e => {
          const configId = e.target.value;
          if (configId === config.configId) return;
          const model = config.connections.find(c => c.id === configId)?.model?.trim() ?? '';
          setConfig({ ...config, configId, model }); setVideoDirty(true); setMessage('');
        }}><option value="">请选择</option>{config.connections.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label htmlFor={modelId}><span id={`${modelId}-label`}>视频模型</span><input id={modelId} aria-labelledby={`${modelId}-label`} className="ui-input" disabled={config.configId === 'platform:video_generation'} value={config.model} placeholder="填写该连接支持的视频模型 ID" aria-describedby={`${modelId}-hint`} onChange={e => { setConfig({ ...config, model: e.target.value }); setVideoDirty(true); }} /><small id={`${modelId}-hint`}>填写视频接口支持的模型 ID，不是连接名称；聊天模型不能代替视频生成模型。</small></label></>}
        <label>画幅<select className="ui-select" value={config.size} onChange={e => { setConfig({ ...config, size: e.target.value as VideoConfiguration['size'] }); setVideoDirty(true); }}><option value="720x1280">竖屏 9:16</option><option value="1280x720">横屏 16:9</option></select></label>
        <label>成片时长<select className="ui-select" value={config.durationSeconds} onChange={e => { setConfig({ ...config, durationSeconds: Number(e.target.value) }); setVideoDirty(true); setMessage(''); }}>{(config.allowedDurations ?? videoDurations).map(seconds => <option key={seconds} value={seconds}>{seconds} 秒</option>)}</select></label>
        <div className="fission-brief-actions"><button className="btn outline" onClick={() => void perform(async () => {
          const configId = config.configId.trim();
          const model = config.model.trim();
          if (config.canEdit && !configId) throw new Error('请选择视频生成连接');
          if (config.canEdit && !model) throw new Error('请填写视频模型 ID。连接名称不能代替视频模型，请填写该连接支持的视频模型名称。');
          const saved = await originalFissionApi.request<VideoConfiguration>('fission-pipeline/video-config', 'PUT', { ...(config.canEdit && configId !== 'platform:video_generation' ? {configId, model} : {}), size: config.size, durationSeconds: config.durationSeconds });
          const durationChanged = savedDuration.current !== saved.durationSeconds;
          savedDuration.current = saved.durationSeconds;
          setConfig({ ...config, ...saved }); setVideoDirty(false);
          if (durationChanged) onProductSaved();
          setMessage(durationChanged ? '视频时长已保存，请重新生成分镜。' : '视频生成配置已保存。');
        })}>保存视频生成配置</button></div>
      </fieldset>
    </details> : config ? <p className="fission-model-user-status" role="status">{videoReady ? '视频生成配置已由平台统一管理，可直接生成内容。' : '平台视频配置尚未就绪，暂时无法制作视频。'}</p> : loaded && operatorMode && <p className="fission-model-user-status" role="status">视频配置暂不可用，暂时无法制作视频。</p>}
    {dirty && <p className="fission-analysis-status">{subject}有未保存修改</p>}
    <FissionValidationModal message={error} onClose={() => setError('')} />
    {message && <p role="status">{message}</p>}
      </section>
    </div>
  </Card>;
}
