import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const defaultOriginFile = fileURLToPath(new URL('../../../../.local/runtime/public-web-origin.json', import.meta.url));

export function isQuickTunnelOrigin(value: unknown): value is string {
  if (typeof value !== 'string' || !/^https:\/\/[a-z0-9]+(?:-[a-z0-9]+)*\.trycloudflare\.com$/.test(value)) return false;
  try { return new URL(value).origin === value; } catch { return false; }
}

export function createWebOriginPolicy(configured: string[], runtimeFile = process.env.PUBLIC_WEB_ORIGIN_FILE ?? defaultOriginFile) {
  const fixed = new Set(configured);
  return (origin: string): boolean => {
    if (fixed.has(origin)) return true;
    try {
      // A small local file is updated atomically by the managed tunnel launcher.
      // Read on demand so replacing or removing it takes effect without restart.
      if (statSync(runtimeFile).size > 4096) return false;
      const current = JSON.parse(readFileSync(runtimeFile, 'utf8')) as { origin?: unknown };
      return isQuickTunnelOrigin(current.origin) && current.origin === origin;
    } catch { return false; }
  };
}
