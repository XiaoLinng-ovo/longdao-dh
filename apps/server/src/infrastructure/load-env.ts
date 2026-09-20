import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const rootEnvPath = fileURLToPath(new URL('../../../../.env', import.meta.url));

export function loadRootEnv() {
  if (typeof process.loadEnvFile !== 'function') return;
  if (!existsSync(rootEnvPath)) return;
  process.loadEnvFile(rootEnvPath);
}
