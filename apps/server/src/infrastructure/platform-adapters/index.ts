import { HttpError } from '../http.js';
import type { PlatformAdapter, PlatformAdapterRegistry } from './types.js';
import { mockPlatformAdapters } from './mock-adapters.js';

export class PlatformAdapterRegistryImpl implements PlatformAdapterRegistry {
  getPlatformAdapter(platformCode: string): PlatformAdapter {
    const adapter = mockPlatformAdapters[platformCode];
    if (!adapter) throw new HttpError(400, 'UNSUPPORTED_PLATFORM');
    return adapter;
  }
}

export const platformAdapterRegistry = new PlatformAdapterRegistryImpl();

export function getPlatformAdapter(platformCode: string): PlatformAdapter {
  return platformAdapterRegistry.getPlatformAdapter(platformCode);
}
