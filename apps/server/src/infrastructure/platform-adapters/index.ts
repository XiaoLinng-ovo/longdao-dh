import { HttpError } from '../http.js';
import { douyinMarketingAdapter } from './douyin-marketing-adapter.js';
import { mockPlatformAdapters } from './mock-adapters.js';
import type { PlatformAdapter, PlatformAdapterRegistry } from './types.js';

function adapterMode(): 'real' | 'mock' {
  return process.env.PLATFORM_ADAPTER_MODE?.trim().toLowerCase() === 'mock' ? 'mock' : 'real';
}

export class PlatformAdapterRegistryImpl implements PlatformAdapterRegistry {
  getPlatformAdapter(platformCode: string): PlatformAdapter {
    const code = platformCode?.trim().toLowerCase();
    if (!code || code === 'unknown') throw new HttpError(400, 'UNSUPPORTED_PLATFORM');

    // Read the environment at lookup time. Tests and local demo can opt into
    // mock explicitly, but production/default mode is always a real adapter.
    if (adapterMode() === 'mock') {
      const mockAdapter = mockPlatformAdapters[code];
      if (!mockAdapter) throw new HttpError(400, 'UNSUPPORTED_PLATFORM');
      return mockAdapter;
    }

    if (code === 'douyin') return douyinMarketingAdapter;
    throw new HttpError(400, 'UNSUPPORTED_PLATFORM', `No real adapter configured for platform ${code}`);
  }
}

export const platformAdapterRegistry = new PlatformAdapterRegistryImpl();

export function getPlatformAdapter(platformCode: string): PlatformAdapter {
  return platformAdapterRegistry.getPlatformAdapter(platformCode);
}
