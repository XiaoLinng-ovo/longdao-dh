import { HttpError } from '../http.js';
import { douyinMarketingAdapter } from './douyin-marketing-adapter.js';
import { mockPlatformAdapters } from './mock-adapters.js';
import type { PlatformAdapter, PlatformAdapterRegistry } from './types.js';
import { resolveDouyinMarketingRuntimeConfig } from '../../modules/settings/api-credentials.js';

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

/**
 * Development/demo mode auto-falls back to mock when no workspace API
 * credential is configured. Production remains fail-closed.
 */
export async function getPlatformAdapterForWorkspace(
  workspaceId: string,
  platformCode: string,
): Promise<PlatformAdapter> {
  const code = platformCode?.trim().toLowerCase();
  if (adapterMode() === 'mock') return getPlatformAdapter(code);
  if (code === 'douyin') {
    const config = await resolveDouyinMarketingRuntimeConfig(workspaceId);
    if (config.enabled) return getPlatformAdapter(code);
    if (process.env.NODE_ENV !== 'production') {
      const mock = mockPlatformAdapters[code];
      if (mock) return mock;
    }
  }
  return getPlatformAdapter(code);
}
