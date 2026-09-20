import { createContext, useContext, useMemo, type PropsWithChildren } from 'react';
import { apiBaseUrl, apiMode as resolvedApiMode, assertServerConfig, type ApiMode } from '../api-config';
import { apiClient as defaultApiClient } from '../api-client';
import { createPlatformDataClient, type PlatformDataClient } from './platform-data-client';

export interface PlatformDataProviderProps extends PropsWithChildren {
  client?: PlatformDataClient;
}

export interface PlatformDataContextValue {
  client: PlatformDataClient;
  mode: ApiMode;
  baseUrl: string;
  /** 非空表示 server 模式启动配置本身就有问题，应立即阻断而不是降级到 mock。 */
  configError: string | null;
}

const PlatformDataContext = createContext<PlatformDataContextValue | null>(null);

export function PlatformDataProvider({ children, client }: PlatformDataProviderProps) {
  const value = useMemo<PlatformDataContextValue>(() => ({
    client: client ?? createPlatformDataClient({
      apiMode: resolvedApiMode,
      baseUrl: apiBaseUrl,
      apiClient: defaultApiClient,
    }),
    mode: resolvedApiMode,
    baseUrl: apiBaseUrl,
    configError: assertServerConfig(),
  }), [client]);

  return <PlatformDataContext.Provider value={value}>{children}</PlatformDataContext.Provider>;
}

export function usePlatformDataContext(): PlatformDataContextValue {
  const value = useContext(PlatformDataContext);
  if (!value) throw new Error('usePlatformDataContext must be used within a PlatformDataProvider');
  return value;
}
