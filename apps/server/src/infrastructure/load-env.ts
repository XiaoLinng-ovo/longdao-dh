import { existsSync } from 'node:fs';
import { projectPath } from './project-root.js';

const rootEnvPath = projectPath('.env');

export function loadRootEnv() {
  if (typeof process.loadEnvFile !== 'function') return;
  if (!existsSync(rootEnvPath)) return;
  process.loadEnvFile(rootEnvPath);
}
