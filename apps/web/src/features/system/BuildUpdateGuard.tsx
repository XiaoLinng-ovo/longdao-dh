import { useEffect } from 'react';

const buildId = import.meta.env.VITE_PUBLIC_WEB_BUILD_ID;
const checkIntervalMs = 60_000;

/** Reloads an open production tab after the local public build is replaced. */
export function BuildUpdateGuard() {
  useEffect(() => {
    if (!buildId) return;
    let active = true;
    let checking = false;

    const check = async () => {
      if (!active || checking || document.visibilityState !== 'visible') return;
      checking = true;
      try {
        const response = await fetch('/__runtime.json', { cache: 'no-store' });
        const runtime = await response.json() as { buildId?: unknown };
        if (active && runtime.buildId !== buildId) window.location.reload();
      } catch {
        // A restarting local server must not interrupt the current page.
      } finally {
        checking = false;
      }
    };

    void check();
    const timer = window.setInterval(() => void check(), checkIntervalMs);
    const onVisibilityChange = () => { if (document.visibilityState === 'visible') void check(); };
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  return null;
}
