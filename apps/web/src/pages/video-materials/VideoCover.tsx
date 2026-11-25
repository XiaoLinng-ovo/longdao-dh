import { useEffect, useState } from 'react';

function RetryingCover({ src }: { src: string }) {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [diagnosed, setDiagnosed] = useState(false);
  const [permanentFailure, setPermanentFailure] = useState('');
  const retryable = src.includes('/api/v1/video-materials/') && src.includes('/cover');
  useEffect(() => {
    if (!failed || !retryable || diagnosed) return;
    let active = true;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => { controller.abort(); if (active) setDiagnosed(true); }, 5000);
    void (async () => {
      try {
        const response = await fetch(src, { credentials: 'include', signal: controller.signal });
        if (!response.ok && response.headers.get('content-type')?.includes('application/json')) {
          const body = await response.json();
          const code = body.error?.code;
          if (active && ['COVER_SOURCE_EXPIRED', 'COVER_SOURCE_REJECTED'].includes(code)) {
            setPermanentFailure(code === 'COVER_SOURCE_EXPIRED' ? '封面链接已过期，请重新采集素材' : '源平台封面不可用，请重新采集素材');
          }
        } else {
          await response.body?.cancel();
        }
      } catch {
        // An unavailable diagnostic endpoint must not disable transient image retries.
      } finally {
        window.clearTimeout(timeout);
        if (active) setDiagnosed(true);
      }
    })();
    return () => { active = false; controller.abort(); window.clearTimeout(timeout); };
  }, [failed, retryable, diagnosed, src]);
  useEffect(() => {
    if (!failed || !retryable || !diagnosed || permanentFailure) return;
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
  }, [failed, attempt, retryable, diagnosed, permanentFailure]);
  const url = attempt && retryable
    ? src + (src.includes('?') ? '&' : '?') + 'retry=' + attempt : src;
  return <>{!loaded && <span className="video-cover-status" role="status">{permanentFailure || (failed ? '封面暂不可用' : '封面加载中')}</span>}
    {!failed && !permanentFailure && <img key={attempt} src={url} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer"
    style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }}
    onLoad={() => setLoaded(true)} onError={() => { setLoaded(false); setFailed(true); }} />}</>;
}

export function VideoCover({ src, revision }: { src?: string; revision?: string }) {
  return src ? <RetryingCover key={JSON.stringify([src, revision])} src={src} /> : <span className="video-cover-status">暂无封面</span>;
}
