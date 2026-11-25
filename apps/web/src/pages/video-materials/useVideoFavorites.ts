import { useEffect, useRef, useState } from 'react';
import { useOptionalAuthSession } from '../../features/auth/auth-session';
import { videoFavoritesApi, videoLikesApi, videoMarksChanged, type VideoMarkResult } from '../../services/video-favorites-api';

export function useVideoFavorites(localFavorites: string[], updateLocal: (favorites: string[]) => void,
  onSaved?: (result:VideoMarkResult)=>void, kind: 'favorite' | 'like' = 'favorite') {
  const api=kind==='like'?videoLikesApi:videoFavoritesApi;
  const label=kind==='like'?'喜欢':'收藏';
  const auth = useOptionalAuthSession();
  const scope = auth?.mode === 'server' && auth.session?.workspaceId ? auth.session.workspaceId + ':' + auth.session.id : '';
  const [saved, setSaved] = useState<{ scope: string; ids: string[] }>({ scope: '', ids: [] });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [revision, setRevision] = useState(0);
  const pending = useRef(false);
  const mutation = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;mutation.current?.abort();};},[]);
  useEffect(()=>{
    const sync=()=>setRevision(value=>value+1);
    window.addEventListener(videoMarksChanged,sync);
    return()=>window.removeEventListener(videoMarksChanged,sync);
  },[]);
  const currentScope = useRef(scope);
  currentScope.current = scope;
  useEffect(()=>{
    mutation.current?.abort();
    pending.current=false;
    setSaving(false);
  },[scope]);
  const ids = scope ? saved.scope === scope ? saved.ids : [] : auth?.mode === 'server' ? [] : localFavorites;
  useEffect(() => {
    setError('');
    if (!scope) { setLoading(false); return; }
    const controller = new AbortController();
    setLoading(true);
    void api.list(controller.signal).then((items) => {
      if (!controller.signal.aborted) setSaved({ scope, ids: items });
    }).catch(() => {
      if (!controller.signal.aborted) setError(label+'加载失败，请重试');
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [scope, revision, api, label]);
  const toggle = async (id: string) => {
    if (!scope) {
      if (auth?.mode !== 'server') updateLocal(ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id]);
      return;
    }
    if (pending.current || loading) return;
    pending.current = true;
    setSaving(true);
    setError('');
    const controller=new AbortController();
    mutation.current=controller;
    try {
      const result = await api.set(id, !ids.includes(id), controller.signal);
      if (mounted.current && !controller.signal.aborted && currentScope.current === scope) {
        const enabled=kind==='like'?result.liked:result.favorite;
        setSaved((current) => ({ scope, ids: enabled
        ? [...new Set([...(current.scope === scope ? current.ids : []), id])]
        : current.ids.filter((item) => item !== id) }));
        if (enabled && result.resourceCenter?.saved && result.resourceCenter.itemId) onSaved?.(result);
      }
    } catch {
      if (mounted.current && !controller.signal.aborted && currentScope.current === scope) setError(label+'同步失败，未更改'+label+'，请重试');
    } finally { if (mounted.current && currentScope.current === scope) { pending.current = false; setSaving(false); } }
  };
  return { favorites: ids, error, loading, saving, toggle, retry: () => setRevision((value) => value + 1) };
}
