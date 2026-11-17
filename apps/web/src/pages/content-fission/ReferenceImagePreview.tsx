import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ImageOff, LoaderCircle, RotateCw, X } from 'lucide-react';
import './reference-image-preview.css';

const invalidImage = '图片格式不受支持或文件已损坏，请更换参考图';
const readFailed = '图片暂时无法读取，请重试';
type LoadState = { status: 'loading' } | { status: 'ready'; url: string; warning?: string } | { status: 'failed'; message: string };
type Props = { src: string; alt: string; missingMessage?: string };

export function ReferenceImagePreview(props: Props) {
  return <Preview key={props.src} {...props} />;
}

function Preview({ src, alt, missingMessage = '参考图不可用，请重新上传' }: Props) {
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [open, setOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();

  useEffect(() => {
    const controller = new AbortController();
    let url: string | undefined;
    const releaseUrl = () => {
      if (url) URL.revokeObjectURL(url);
      url = undefined;
    };
    const timeout = window.setTimeout(() => {
      controller.abort();
      releaseUrl();
      setState({ status: 'failed', message: '图片加载超时，请重试' });
    }, 20_000);
    const fail = (message: string) => {
      if (controller.signal.aborted) return;
      releaseUrl();
      setState({ status: 'failed', message });
    };
    void (async () => {
      try {
        const response = await fetch(src, { credentials: 'include', cache: 'no-store', signal: controller.signal });
        const mimeType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
        if (!response.ok || !mimeType || !/^image\/(jpeg|png|webp|avif|gif)$/.test(mimeType)) {
          let sourceMessage: string | undefined;
          if (!response.ok && mimeType === 'application/json') {
            const payload = await response.json().catch(() => null);
            const messages: Record<string, string> = {
              PRODUCT_MAIN_IMAGE_UNAVAILABLE: '商品没有有效主图，请上传商品参考图',
              PRODUCT_MAIN_IMAGE_FETCH_FAILED: '商品主图源暂时无法读取，请重新加载；仍失败时可上传商品参考图',
              PRODUCT_MAIN_IMAGE_CACHE_UNAVAILABLE: '商品主图存储暂时不可用，请稍后重新加载',
              PRODUCT_MAIN_IMAGE_CHANGED: '商品主图已更新，请重新加载',
            };
            if (typeof payload?.error?.code === 'string') sourceMessage = messages[payload.error.code];
          }
          void response.body?.cancel().catch(() => {});
          fail(response.status === 401 ? '登录已失效，请重新登录后再试'
            : response.status === 403 ? '当前账号没有权限查看此图片'
              : sourceMessage ?? (response.status === 404 || response.status === 410 ? missingMessage
                : response.ok ? '预览接口未返回有效图片，请重试' : readFailed));
          return;
        }
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        if (!blob.size) { fail(invalidImage); return; }
        url = URL.createObjectURL(blob);
        const image = new Image();
        image.src = url;
        try { await image.decode(); } catch { fail(invalidImage); return; }
        const warning = response.headers.get('x-reference-cache') === 'source-only'
          ? response.headers.get('x-reference-cache-warning') === 'STORAGE_CAPACITY_EXCEEDED'
            ? '图片已加载，但存储空间不足，尚未持久保存；请联系管理员处理'
            : '图片已加载，但暂未持久保存；存储恢复后重新加载即可保存'
          : undefined;
        if (!controller.signal.aborted && url) setState({ status: 'ready', url, warning });
      } catch {
        fail(readFailed);
      } finally {
        window.clearTimeout(timeout);
      }
    })();
    return () => {
      controller.abort();
      window.clearTimeout(timeout);
      releaseUrl();
    };
  }, [src, attempt, missingMessage]);

  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previousOverflow = document.body.style.overflow;
    dialog.showModal();
    closeRef.current?.focus();
    document.body.style.overflow = 'hidden';
    return () => {
      dialog.close();
      document.body.style.overflow = previousOverflow;
      triggerRef.current?.focus();
    };
  }, [open]);

  const loading = state.status === 'loading';
  const statusText = loading ? '图片加载中…' : state.status === 'failed' ? state.message : null;
  const warning = state.status === 'ready' ? state.warning : undefined;
  const reload = () => {
    if (loading) return;
    setState({ status: 'loading' });
    setAttempt(value => value + 1);
  };
  const onImageError = (url: string) => setState(current => current.status === 'ready' && current.url === url
    ? { status: 'failed', message: invalidImage } : current);

  return <>
    <div className={statusText || warning ? 'fission-image-preview-state' : undefined}>
      <button ref={triggerRef} type="button" className={statusText ? 'fission-image-preview-trigger fission-image-preview-trigger--placeholder' : 'fission-image-preview-trigger'}
        aria-label={`查看大图：${alt}`} title="查看大图" onClick={() => setOpen(true)}>
        {state.status === 'ready' ? <img src={state.url} alt={alt} onError={() => onImageError(state.url)} />
          : <>{loading ? <LoaderCircle size={18} aria-hidden="true" /> : <ImageOff size={18} aria-hidden="true" />} 查看大图</>}
      </button>
      {(statusText || warning) && <span role="status">{statusText || warning}</span>}
      {(state.status === 'failed' || warning) && <button type="button" className="btn outline small" aria-label={`重新加载：${alt}`} onClick={() => { triggerRef.current?.focus(); reload(); }}>
        <RotateCw size={14} aria-hidden="true" /> 重新加载
      </button>}
    </div>
    {open && createPortal(<dialog ref={dialogRef} className="fission-image-preview-dialog" aria-labelledby={titleId}
      onCancel={() => setOpen(false)} onClose={() => setOpen(false)}
      onClick={event => { if (event.target === event.currentTarget) setOpen(false); }}>
      <section className="fission-image-preview-content">
        <header>
          <h3 id={titleId}>{alt}</h3>
          <div className="fission-image-preview-actions">
            <button type="button" className="fission-image-preview-action" aria-label="重新加载图片" title="重新加载图片" aria-disabled={loading} onClick={reload}>
              <RotateCw size={18} aria-hidden="true" />
            </button>
            <button ref={closeRef} type="button" className="fission-image-preview-action" aria-label="关闭大图" title="关闭大图" onClick={() => setOpen(false)}>
              <X size={20} aria-hidden="true" />
            </button>
          </div>
        </header>
        {warning && <p role="status">{warning}</p>}
        {state.status === 'ready' ? <img className="fission-image-preview-full" src={state.url} alt={`${alt}大图`} onError={() => onImageError(state.url)} />
          : <div className="fission-image-preview-state">
            {loading ? <LoaderCircle size={18} aria-hidden="true" /> : <ImageOff size={18} aria-hidden="true" />}
            <span role="status">{statusText}</span>
          </div>}
      </section>
    </dialog>, document.body)}
  </>;
}
