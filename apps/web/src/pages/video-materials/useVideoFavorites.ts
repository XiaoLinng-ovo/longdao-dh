import { useEffect, useRef, useState } from 'react';
import { useOptionalAuthSession } from '../../features/auth/auth-session';
import { videoFavoritesApi } from '../../services/video-favorites-api';

export function useVideoFavorites(localFavorites: string[], updateLocal: (favorites: string[]) => void) {
  const auth = useOptionalAuthSession();
  const scope = auth?.mode === 'server' && auth.session?.workspaceId ? auth.session.workspaceId + ':' + auth.session.id : '';
  const [saved, setSaved] = useState<{ scope: string; ids: string[] }>({ scope: '', ids: [] });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [revision, setRevision] = useState(0);
  const pending = useRef(false);
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const ids = scope ? saved.scope === scope ? saved.ids : [] : auth?.mode === 'server' ? [] : localFavorites;
  useEffect(() => {
    setError('');
    setSaving(false);
    pending.current = false;
    if (!scope) { setLoading(false); return; }
    const controller = new AbortController();
    setLoading(true);
    void videoFavoritesApi.list(controller.signal).then((items) => {
      if (!controller.signal.aborted) setSaved({ scope, ids: items });
    }).catch(() => {
      if (!controller.signal.aborted) setError('收藏加载失败，请重试');
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [scope, revision]);
  const toggle = async (id: string) => {
    if (!scope) {
      if (auth?.mode !== 'server') updateLocal(ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id]);
      return;
    }
    if (pending.current || loading) return;
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      const result = await videoFavoritesApi.set(id, !ids.includes(id));
      if (currentScope.current === scope) setSaved((current) => ({ scope, ids: result.favorite
        ? [...new Set([...(current.scope === scope ? current.ids : []), id])]
        : current.ids.filter((item) => item !== id) }));
    } catch {
      if (currentScope.current === scope) setError('收藏同步失败，未更改收藏，请重试');
    } finally { if (currentScope.current === scope) { pending.current = false; setSaving(false); } }
  };
  return { favorites: ids, error, loading, saving, toggle, retry: () => setRevision((value) => value + 1) };
}
