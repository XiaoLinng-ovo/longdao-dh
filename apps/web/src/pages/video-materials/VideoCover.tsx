import { useEffect, useState } from 'react';

function RetryingCover({ src }: { src: string }) {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!failed) return;
    const retry = () => { setFailed(false); setAttempt(value => value + 1); };
    const visible = () => { if (document.visibilityState === 'visible') retry(); };
    const timer = attempt < 2 ? window.setTimeout(retry, 1000 * (attempt + 1)) : undefined;
    window.addEventListener('online', retry);
    window.addEventListener('focus', retry);
    document.addEventListener('visibilitychange', visible);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('online', retry);
      window.removeEventListener('focus', retry);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [failed, attempt]);
  const url = attempt && src.includes('/api/v1/video-materials/') && src.includes('/cover')
    ? src + (src.includes('?') ? '&' : '?') + 'retry=' + attempt : src;
  return <>{!loaded && <span className="video-cover-status" role="status">{failed ? '封面暂不可用' : '封面加载中'}</span>}
    {!failed && <img key={attempt} src={url} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer"
    style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }}
    onLoad={() => setLoaded(true)} onError={() => { setLoaded(false); setFailed(true); }} />}</>;
}

export function VideoCover({ src }: { src?: string }) {
  return src ? <RetryingCover key={src} src={src} /> : <span className="video-cover-status">暂无封面</span>;
}
