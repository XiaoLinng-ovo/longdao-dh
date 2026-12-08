import { loadBootstrap, loadRuntimeConfig } from '@longdao/runtime-config';
import { projectPath } from './project-root.js';

// Kept as an import-compatible name; this function never reads an env file.
export async function loadRootEnv() {
  await loadRuntimeConfig(projectPath());
}

export async function loadDatabaseBootstrap() {
  await loadBootstrap(projectPath());
}
