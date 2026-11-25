import { useEffect, useId, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Pencil, Save, X } from 'lucide-react';
import { useFailureState } from '../../app/useFailureFeedback';
import { useOptionalPlatformState } from '../../app/usePlatformState';
import { resourceCenterApi, resourceCenterKey, type ResourceItem } from '../../services/resource-center-api';

export function ResourceName({ item, canRename, variant = 'card', disabled = false }: {
  item: ResourceItem; canRename: boolean; variant?: 'card' | 'action'; disabled?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(item.title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useFailureState('资源重命名');
  const cache = useQueryClient();
  const platform = useOptionalPlatformState();
  const input = useRef<HTMLInputElement>(null);
  const pencil = useRef<HTMLButtonElement>(null);
  const controller = useRef<AbortController | null>(null);
  const wasEditing = useRef(false);
  const errorId = useId();

  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    if (editing) {
      input.current?.focus();
      input.current?.select();
    } else if (wasEditing.current) pencil.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  const start = () => {
    if (!canRename || disabled || controller.current) return;
    setTitle(item.title);
    setError('');
    setEditing(true);
  };
  const cancel = () => {
    if (controller.current) return;
    setTitle(item.title);
    setError('');
    setEditing(false);
  };
  const save = async () => {
    if (!canRename || disabled || controller.current) return;
    const nextTitle = title.trim();
    if (!nextTitle || nextTitle.length > 200) {
      setError(nextTitle ? '资源名称不能超过200个字符' : '资源名称不能为空');
      return;
    }
    if (nextTitle === item.title) { cancel(); return; }
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    setError('');
    try {
      await resourceCenterApi.rename(item.id, nextTitle, abort.signal);
      abort.signal.throwIfAborted();
      setEditing(false);
      void cache.invalidateQueries({ queryKey: resourceCenterKey });
      platform?.notify('资源名称已更新', { duration: 3500 });
    } catch (cause) {
      if (!abort.signal.aborted) setError(cause);
    } finally {
      if (!abort.signal.aborted) { controller.current = null; setBusy(false); }
    }
  };

  return <div className="rc-name">
    {editing && canRename ? <form className={variant === 'card' ? 'rc-name-editor' : 'rc-rename'} aria-label="重命名资源" aria-busy={busy}
      onSubmit={event => { event.preventDefault(); void save(); }}
      onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancel(); }
      }}>
      <input ref={input} aria-label="资源名称" aria-invalid={Boolean(error)} aria-describedby={error ? errorId : undefined}
        maxLength={200} required value={title} disabled={busy} onChange={event => setTitle(event.target.value)}/>
      <button type="submit" className="icon-btn" title="保存名称" aria-label="保存名称" disabled={busy || !title.trim()}><Save size={16}/></button>
      <button type="button" className="icon-btn" title="取消重命名" aria-label="取消重命名" disabled={busy} onClick={cancel}><X size={16}/></button>
    </form> : variant === 'action' ? canRename && <button ref={pencil} type="button" className="btn outline small" disabled={disabled} onClick={start}><Pencil size={16}/>重命名</button> : <div className="rc-name-row">
      <h3 className={canRename ? 'rc-name-editable' : undefined} title={item.title} onDoubleClick={canRename ? start : undefined}>{item.title}</h3>
      {canRename && <button ref={pencil} type="button" className="rc-name-pencil" title="重命名" aria-label={'重命名 ' + item.title} disabled={disabled} onClick={start}><Pencil size={14}/></button>}
    </div>}
    {error && <p id={errorId} role="alert" className="rc-error">{error}</p>}
  </div>;
}
