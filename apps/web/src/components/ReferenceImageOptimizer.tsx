import { useFailureState } from '../app/useFailureFeedback';
import { Check, ImagePlus, LoaderCircle, Plus, RotateCw, Send, WandSparkles, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { originalFissionApi } from '../services/fission-pipeline-api';
import { apiBaseUrl } from '../services/api-config';
import { OptimizationApiError, referenceImageApi, type OptimizationConversation, type OptimizationInput } from '../services/reference-image-api';
import { ReferenceImagePreview } from '../pages/content-fission/ReferenceImagePreview';
import { ResourcePickerButton } from './ResourcePickerButton';
import './reference-image-optimizer.css';

type Props = {
  imageAssetIds: string[];
  mainImage?: { productId: string; version: string };
  disabled?: boolean;
  onApply: (assetId: string, sourceId?: string) => void | Promise<void>;
};
const initialText = '本次目标是保留商品、去除真人，不是删除人物及其携带的全部物品。人物穿着的服装、鞋帽、佩戴的配饰及手持商品都不属于需要删除的人体；未明确指定某一件商品时，不擅自删除其中任何商品。请保留商品在原图中可见的形状、比例、颜色、材质、纹理、标签和标识，仅移除真人的脸、头发、皮肤、手脚及真人倒影。服装需保留为不含真人的独立商品展示，不要把衣服所在区域填成背景，不要只输出空背景。被遮挡、无法确认的商品结构和细节不要臆造。';
const assetUrl = (id: string) => apiBaseUrl.replace(/\/$/, '') + '/api/v1/assets/' + encodeURIComponent(id) + '/content';

export function ReferenceImageOptimizer({ imageAssetIds, mainImage, disabled = false, onApply }: Props) {
  const [open, setOpen] = useState(false);
  const [conversation, setConversation] = useState<OptimizationConversation | null>(null);
  const [uploadedIds, setUploadedIds] = useState<string[]>([]);
  const [resourceIds, setResourceIds] = useState<string[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [text, setText] = useState(initialText);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useFailureState('参考图片处理', true);
  const [appliedId, setAppliedId] = useState('');
  const [pending, setPending] = useState<OptimizationInput | null>(null);
  const [mainAssetId, setMainAssetId] = useState('');
  const [preparing, setPreparing] = useState(false);
  const [prepareError, setPrepareError] = useFailureState('参考图片处理', true);
  const [prepareAttempt, setPrepareAttempt] = useState(0);
  const actionLock = useRef(false), mounted = useRef(true);
  const replacements = useRef(new Map<string, string>());
  const titleId = useId(), dialogRef = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null), textRef = useRef<HTMLTextAreaElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const availableIds = [...new Set([...imageAssetIds, ...(mainAssetId ? [mainAssetId] : []), ...uploadedIds, ...resourceIds, ...(conversation?.messages.flatMap(message => message.imageAssetId ? [message.imageAssetId] : []) ?? [])])];
  const imageId = availableIds.includes(selectedId) ? selectedId : availableIds[0] || '';
  const needsMainImage = Boolean(mainImage && !availableIds.length);
  const mainProductId = mainImage?.productId, mainVersion = mainImage?.version;
  const imagesKey = JSON.stringify(imageAssetIds);
  const parents = new Map<string, string>();
  conversation?.messages.forEach((message, index, messages) => {
    const sourceId = messages[index - 1]?.imageAssetId;
    if (message.role === 'assistant' && message.imageAssetId && sourceId) parents.set(message.imageAssetId, sourceId);
  });
  const activeAppliedId = imageAssetIds.includes(appliedId) ? appliedId : '';
  const selectedIsReference = imageAssetIds.includes(imageId) || Boolean(imageId && appliedId === imageId);
  const imageLabel = (id: string) => id === mainAssetId ? '商品主图' : parents.has(id) ? '优化结果' : imageAssetIds.includes(id) ? '已选参考图' : resourceIds.includes(id) ? '资源中心图片' : '上传图片';
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { setAppliedId(current => (JSON.parse(imagesKey) as string[]).includes(current) ? current : ''); }, [imagesKey]);
  useEffect(() => {
    if (!open || !needsMainImage || !mainProductId || !mainVersion) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 30_000);
    let active = true;
    setPreparing(true); setPrepareError('');
    void referenceImageApi.prepareMainImage(mainProductId, mainVersion, controller.signal).then(result => {
      if (active && !controller.signal.aborted) { setMainAssetId(result.assetId); setSelectedId(result.assetId); }
    }).catch(cause => {
      if (active) setPrepareError(controller.signal.aborted ? '商品主图准备超时，请重试或上传替代图片' : cause instanceof Error ? cause.message : '商品主图准备失败，请重试或上传替代图片');
    }).finally(() => { window.clearTimeout(timeout); if (active) setPreparing(false); });
    return () => { active = false; controller.abort(); window.clearTimeout(timeout); setPreparing(false); };
  }, [open, needsMainImage, mainProductId, mainVersion, prepareAttempt]);
  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const overflow = document.body.style.overflow;
    dialog.showModal(); document.body.style.overflow = 'hidden'; textRef.current?.focus();
    return () => { dialog.close(); document.body.style.overflow = overflow; triggerRef.current?.focus(); };
  }, [open]);
  useEffect(() => { if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }, [conversation, busy, open]);

  async function upload(file: File) {
    if (actionLock.current || disabled || preparing) return;
    actionLock.current = true;
    setBusy(true); setError('');
    try {
      const id = await originalFissionApi.uploadImage(file);
      if (!mounted.current) return;
      setUploadedIds(ids => [...ids, id]); setSelectedId(id); setAppliedId('');
    } catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : '图片上传失败'); }
    finally { actionLock.current = false; if (mounted.current) setBusy(false); }
  }
  async function send(event?: FormEvent) {
    event?.preventDefault();
    if (actionLock.current || disabled || preparing || needsMainImage || (!pending && !text.trim())) return;
    if (!pending && !imageId) { setError('请先上传或选择一张图片'); return; }
    actionLock.current = true;
    setBusy(true); setError('');
    try {
      const current = conversation ?? await referenceImageApi.create();
      if (!mounted.current) return;
      setConversation(current);
      const input = pending ?? { requestId: crypto.randomUUID(), action: 'edit' as const, text: text.trim(), ...(imageId ? { imageAssetId: imageId } : {}) };
      setPending(input);
      const result = await referenceImageApi.send(current.id, input);
      if (!mounted.current) return;
      setConversation(result); setText(''); setPending(null);
      const output = result.messages.at(-1)?.imageAssetId;
      if (output) setSelectedId(output);
    } catch (cause) {
      if (!mounted.current) return;
      setError(cause instanceof Error ? cause.message : '图片优化请求失败');
      // A lost response can be recovered with the same key, without issuing a second paid edit.
      if (cause instanceof OptimizationApiError && cause.code !== 'REFERENCE_IMAGE_REQUEST_PROCESSING') setPending(null);
    } finally { actionLock.current = false; if (mounted.current) setBusy(false); }
  }
  async function apply(assetId: string, switchReference = false) {
    if (actionLock.current || disabled) return;
    actionLock.current = true;
    setBusy(true); setError('');
    const ancestors: string[] = [];
    let source = parents.get(assetId);
    while (source && !ancestors.includes(source)) { ancestors.push(source); source = parents.get(source); }
    const sourceId = ancestors.find(id => imageAssetIds.includes(id))
      ?? [assetId, ...ancestors].map(id => replacements.current.get(id)).find(id => id && imageAssetIds.includes(id))
      ?? (switchReference ? activeAppliedId || undefined : undefined);
    try {
      await onApply(assetId, sourceId ?? ancestors.at(-1));
      if (!mounted.current) return;
      for (const id of ancestors) replacements.current.set(id, assetId);
      if (sourceId) replacements.current.set(sourceId, assetId);
      setAppliedId(assetId);
    }
    catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : '参考图应用失败'); }
    finally { actionLock.current = false; if (mounted.current) setBusy(false); }
  }

  return <div className="reference-optimizer-launcher">
    <p className="reference-person-warning">参考图不能包含真人，请先去除真人后再使用。</p>
    <button ref={triggerRef} type="button" className="btn outline small" disabled={disabled} onClick={() => setOpen(true)}><WandSparkles size={15} aria-hidden="true" />去优化</button>
    {open && createPortal(<dialog ref={dialogRef} className="reference-optimizer-dialog" aria-labelledby={titleId} onCancel={() => setOpen(false)} onClose={() => setOpen(false)}>
      <header className="reference-optimizer-heading"><h3 id={titleId}>图片优化</h3><div>
        <button type="button" className="reference-optimizer-icon" title="新一轮优化" aria-label="新一轮优化" disabled={busy || preparing || Boolean(pending)} onClick={() => { setConversation(null); setSelectedId(''); setText(initialText); setError(''); setAppliedId(''); }}><Plus size={18} aria-hidden="true" /></button>
        <button type="button" className="reference-optimizer-icon" title="关闭图片优化" aria-label="关闭图片优化" onClick={() => setOpen(false)}><X size={20} aria-hidden="true" /></button>
      </div></header>
      <div className="reference-optimizer-log" data-empty={!conversation?.messages.length && Boolean(imageId) && !busy && !preparing} ref={logRef} role="log" aria-label="图片优化记录" aria-live="polite" aria-busy={busy || preparing}>
        {!conversation?.messages.length && !imageId && !needsMainImage && <p className="reference-optimizer-greeting">暂无参考图</p>}
        {conversation?.messages.map((message, index) => <article key={message.id} className={'reference-optimizer-message ' + message.role}>
          <span>{message.role === 'user' ? '我' : 'AI'}</span><p>{message.text}</p>
          {message.imageAssetId && (message.role === 'assistant' ? <>
            <div className="reference-optimizer-comparison">
              {conversation.messages[index - 1]?.imageAssetId && <figure><figcaption>处理前</figcaption><ReferenceImagePreview src={assetUrl(conversation.messages[index - 1].imageAssetId!)} alt="优化前的图片" /></figure>}
              <figure><figcaption>处理后</figcaption><ReferenceImagePreview src={assetUrl(message.imageAssetId)} alt="优化后的图片" /></figure>
            </div>
            <div className="reference-optimizer-result-actions">
              <button type="button" className="btn outline small" disabled={busy || disabled || Boolean(pending)} onClick={() => { setSelectedId(message.imageAssetId!); setText(initialText); textRef.current?.focus(); }}><WandSparkles size={15} aria-hidden="true" />继续优化</button>
              <button type="button" className="btn outline small" disabled={busy || disabled || appliedId === message.imageAssetId || imageAssetIds.includes(message.imageAssetId)} onClick={() => void apply(message.imageAssetId!)}>
                {appliedId === message.imageAssetId || imageAssetIds.includes(message.imageAssetId) ? '已用作参考图' : '用作参考图'}
              </button>
            </div>
          </> : <div className="reference-optimizer-image"><ReferenceImagePreview src={assetUrl(message.imageAssetId)} alt="本次参考图" /></div>)}
        </article>)}
        {(busy || preparing) && <p role="status" className="reference-optimizer-progress"><LoaderCircle size={20} className="reference-optimizer-spinner" aria-hidden="true" />{preparing ? '正在准备商品主图…' : '正在处理…'}</p>}
      </div>
      <form className="reference-optimizer-composer" onSubmit={event => void send(event)}>
        <fieldset disabled={disabled || busy || preparing || Boolean(pending)}>
          <div className="reference-optimizer-tools">
            <label className="reference-optimizer-upload btn outline small"><ImagePlus size={15} aria-hidden="true" />上传图片<input aria-label="上传待优化图片" type="file" accept="image/png,image/jpeg,image/webp" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void upload(file); }} /></label>
            <ResourcePickerButton purpose="reference-image" maxItems={1} excludedAssetIds={availableIds} disabled={disabled || busy || preparing || Boolean(pending)} onSelect={(items, signal) => {
              signal.throwIfAborted(); if (!mounted.current || actionLock.current) throw new Error('当前图片正在处理中');
              setResourceIds(current => [...new Set([...current, ...items.map(item => item.assetId)])]); setSelectedId(items[0].assetId); setError('');
            }} />
          </div>
          {availableIds.length > 0 && <>
            <div className="reference-optimizer-selected"><div className="reference-optimizer-image"><ReferenceImagePreview key={imageId} src={assetUrl(imageId)} alt="待优化图片" /></div>
              <div className="reference-optimizer-selected-controls"><label>本次处理图片<select className="ui-select" value={imageId} onChange={event => setSelectedId(event.target.value)}>{availableIds.map((id, index) => <option key={id} value={id}>{imageLabel(id)} {index + 1}</option>)}</select></label>
                <button type="button" className="btn outline small reference-optimizer-use-image" disabled={!imageId || selectedIsReference} onClick={() => void apply(imageId, true)}>
                  {selectedIsReference ? <><Check size={14} aria-hidden="true" />当前参考图</> : <><ImagePlus size={14} aria-hidden="true" />设为当前参考图</>}
                </button>
              </div>
            </div>
            {availableIds.length > 1 && <div className="reference-optimizer-thumbnails" role="group" aria-label="选择待优化图片">
              {availableIds.map((id, index) => <button key={id} type="button" title={`${imageLabel(id)} ${index + 1}`} aria-label={`选择${imageLabel(id)} ${index + 1}`} aria-pressed={imageId === id} onClick={() => setSelectedId(id)}>
                <img src={assetUrl(id)} alt="" loading="lazy" /><span>{imageLabel(id)} {index + 1}</span>
              </button>)}
            </div>}
          </>}
          <label className="reference-optimizer-text">修改要求<textarea ref={textRef} className="ui-input" rows={3} value={text} maxLength={2000} placeholder="例如：保留黑色上衣的版型、拉链和标识，只移除真人，不删除衣服。" onChange={event => setText(event.target.value)} /></label>
        </fieldset>
        {needsMainImage && prepareError && <div className="reference-optimizer-prepare-error"><p className="reference-optimizer-error" role="alert">{prepareError}</p>
          <button type="button" className="btn outline small" disabled={disabled || busy || preparing} onClick={() => setPrepareAttempt(value => value + 1)}><RotateCw size={15} aria-hidden="true" />重试读取主图</button></div>}
        {error && <p className="reference-optimizer-error" role="alert">{error}</p>}
        <footer>
          <button type="submit" className="btn primary small" disabled={disabled || busy || preparing || needsMainImage || (!pending && !text.trim())}><Send size={15} aria-hidden="true" />{pending && !busy ? '读取上次结果' : '开始优化'}</button>
        </footer>
      </form>
    </dialog>, document.body)}
  </div>;
}
