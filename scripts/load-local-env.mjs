import { loadRuntimeConfig } from '@longdao/runtime-config';

// Compatibility export for existing maintenance tools. No env files are read.
export async function loadLocalEnv(root = process.cwd()) {
  await loadRuntimeConfig(root);
}
