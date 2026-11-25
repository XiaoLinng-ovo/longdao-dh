import { useFailureState } from '../../app/useFailureFeedback';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Upload } from 'lucide-react';
import { usePlatformDataContext } from '../../services/data/platform-data-provider';
import { createVideoUploadAttempt,resourceCenterApi, type ResourceUploadResult,type VideoUploadAttempt } from '../../services/resource-center-api';
import { OperationProgress } from '../../components/OperationProgress';
import { ResourceDialog } from './ResourceDialog';

export function ResourceUpload({ kind, scope, onClose, onSaved }: { kind: 'image' | 'video'; scope: string; onClose(): void; onSaved(result: ResourceUploadResult): void }) {
  const { client } = usePlatformDataContext();
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [productId, setProductId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useFailureState('上传资源');
  const submitting = useRef(false), active = useRef(true);
  const controller = useRef<AbortController | null>(null);
  const videoAttempt=useRef<VideoUploadAttempt|null>(null);
  useEffect(() => { active.current = true; return () => { active.current = false; controller.current?.abort(); }; }, []);
  const products = useQuery({ queryKey: ['resource-upload-products', scope], queryFn: () => client.products.list(), enabled: kind === 'video' });
  const submit = async () => {
    if (submitting.current || !file || !title.trim()) return;
    submitting.current = true; setBusy(true); setError('');
    controller.current = new AbortController();
    try {
      if(kind==='video'&&(!videoAttempt.current||videoAttempt.current.file!==file||videoAttempt.current.title!==title.trim()||videoAttempt.current.productId!==(productId||undefined)))videoAttempt.current=createVideoUploadAttempt(file,title,productId||undefined);
      const result = kind === 'image' ? await resourceCenterApi.uploadImage(file, title, controller.current.signal) : await resourceCenterApi.uploadVideo(file, title, productId || undefined, controller.current.signal,videoAttempt.current!);
      if (active.current) {
        if(result.warning)setError(result.warning);
        else onSaved(result);
      }
    } catch (cause) { if (active.current) setError(cause); }
    finally { submitting.current = false; if (active.current) setBusy(false); }
  };
  return <ResourceDialog title={kind === 'image' ? '上传图片' : '上传视频'} busy={busy} onClose={onClose}>
    <form className="rc-upload" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <label className="rc-upload-file">{kind === 'image' ? '图片文件' : '视频文件'}<input type="file" aria-label={kind === 'image' ? '图片文件' : '视频文件'} accept={kind === 'image' ? 'image/png,image/jpeg,image/webp' : 'video/mp4'} disabled={busy} required onChange={event => { const next = event.target.files?.[0] ?? null; videoAttempt.current=null; setFile(next); setTitle(next?.name.replace(/\.[^.]+$/, '') ?? ''); setError(''); }}/></label>
      <label>资源名称<input required maxLength={200} value={title} disabled={busy || !!videoAttempt.current?.uploaded} onChange={event => setTitle(event.target.value)}/></label>
      {kind === 'video' && <label>关联商品（可选）<select value={productId} disabled={busy || products.isLoading || !!videoAttempt.current?.uploaded} onChange={event => setProductId(event.target.value)}><option value="">不关联商品</option>{products.data?.map(product => <option key={product.id} value={product.id}>{product.name}</option>)}</select></label>}
      {products.isError && kind === 'video' && <p role="alert">商品加载失败，仍可不关联商品上传。<button type="button" className="btn outline small" onClick={() => void products.refetch()}>重试</button></p>}
      {error && <p className="rc-error" role="alert">{error}</p>}
      {busy && <OperationProgress title="正在上传并保存资源"/>}
      <footer><button type="button" className="btn outline" disabled={busy} onClick={onClose}>取消</button><button className="btn primary" disabled={busy || !file || !title.trim()}><Upload size={16}/>{busy ? '保存中' : videoAttempt.current?.uploaded ? '重试登记' : '上传'}</button></footer>
    </form>
  </ResourceDialog>;
}

