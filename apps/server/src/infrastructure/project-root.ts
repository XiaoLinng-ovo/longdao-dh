import { resolve } from 'node:path';
import { stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// Immutable releases live deeper than the development build directory.
export function projectPath(...segments: string[]): string {
  const root = process.env.APP_PROJECT_ROOT?.trim()
    || fileURLToPath(new URL('../../../../', import.meta.url));
  return resolve(root, ...segments);
}

export function buyinRuntimePath(...segments: string[]): string {
  return resolve(process.env.BUYIN_RUNTIME_ROOT?.trim() || projectPath(), ...segments);
}

export async function buyinCollectorRoot(configured = process.env.BUYIN_COLLECTOR_ROOT): Promise<string> {
  if (!configured?.trim()) throw new Error('BUYIN_COLLECTOR_ROOT_MISSING');
  const runtimeRoot = buyinRuntimePath();
  const root = resolve(runtimeRoot, configured.trim());
  const directory = '\u722c\u53d6\u6296\u97f3\u767e\u5e94';
  // Older local installs placed the collector beside the application checkout.
  if (root !== resolve(runtimeRoot, '..', directory)) return root;
  try {
    await stat(resolve(root, 'buyin_hot_video.py'));
    return root;
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  }
  const bundled = resolve(runtimeRoot, directory);
  try {
    if ((await stat(resolve(bundled, 'buyin_hot_video.py'))).isFile()) return bundled;
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  }
  return root;
}
