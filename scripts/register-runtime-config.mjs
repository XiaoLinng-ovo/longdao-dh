import { fileURLToPath } from 'node:url';
import { loadRuntimeConfig } from '@longdao/runtime-config';
await loadRuntimeConfig(fileURLToPath(new URL('../', import.meta.url)));
