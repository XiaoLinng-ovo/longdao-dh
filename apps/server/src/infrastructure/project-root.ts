import { resolve } from 'node:path';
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
