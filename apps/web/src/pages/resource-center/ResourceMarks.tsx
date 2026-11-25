import { useFailureState } from '../../app/useFailureFeedback';
import { useEffect, useRef, useState } from 'react';
import { Heart, Star } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useOptionalPlatformState } from '../../app/usePlatformState';
import { resourceCenterApi, resourceCenterKey, type ResourceItem } from '../../services/resource-center-api';
import { videoFavoritesApi, videoLikesApi } from '../../services/video-favorites-api';

export function ResourceMarks({item}:{item:ResourceItem}) {
  const platform=useOptionalPlatformState(),cache=useQueryClient();
  const [busy,setBusy]=useState(false),[error,setError]=useFailureState('更新收藏或喜欢');
  const controller=useRef<AbortController|null>(null);
  useEffect(()=>()=>controller.current?.abort(),[]);
  if (item.category!=='video' || !item.materialId) return null;
  const toggle=async(kind:'favorite'|'like')=>{
    if (controller.current && !controller.current.signal.aborted) return;
    const active=new AbortController();controller.current=active;
    setBusy(true);setError('');
    try {
      const fresh=await resourceCenterApi.detail(item.id,active.signal);
      const enabled=kind==='like'?fresh.liked:fresh.favorite;
      const ids=enabled?[...new Set(fresh.sources.filter(source=>source.type===kind).map(source=>source.id))]:[fresh.materialId!];
      let archived=false;
      for (const id of ids) {
        const result=await (kind==='like'?videoLikesApi:videoFavoritesApi).set(id,!enabled,active.signal);
        archived=archived||Boolean(result.resourceCenter?.saved && result.resourceCenter.itemId);
      }
      if (!active.signal.aborted && archived) platform?.notify('已保存到资源中心'+(fresh.status==='pending'?' · 原视频待入库':''),{duration:3500});
    } catch (cause) {
      if (!active.signal.aborted) setError(cause);
    } finally {
      if (!active.signal.aborted) {
        controller.current=null;setBusy(false);
        void cache.invalidateQueries({queryKey:resourceCenterKey});
      }
    }
  };
  return <span className="rc-mark-controls">
    <button className="icon-btn" disabled={busy} aria-pressed={item.liked} aria-label={'喜欢 '+item.title} title={item.liked?'取消喜欢':'喜欢素材'} onClick={()=>void toggle('like')}><Heart size={17} fill={item.liked?'currentColor':'none'}/></button>
    <button className="icon-btn" disabled={busy} aria-pressed={item.favorite} aria-label={'收藏 '+item.title} title={item.favorite?'取消收藏':'收藏素材'} onClick={()=>void toggle('favorite')}><Star size={17} fill={item.favorite?'currentColor':'none'}/></button>
    {error && <span className="rc-error" role="alert">{error}</span>}
  </span>;
}
