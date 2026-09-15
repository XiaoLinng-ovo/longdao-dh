import { createContext, useContext, useMemo, type PropsWithChildren } from 'react';
import { apiClient as defaultApiClient, apiMode as resolvedApiMode, type ApiMode } from '../api-client';
import { createPlatformDataClient, type PlatformDataClient } from './platform-data-client';

export interface PlatformDataProviderProps extends PropsWithChildren {
  client?: PlatformDataClient;
}

export interface PlatformDataContextValue {
  client: PlatformDataClient;
  mode: ApiMode;
  baseUrl: string;
}

const PlatformDataContext = createContext<PlatformDataContextValue | null>(null);

const defaultBaseUrl = import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:4000';

export function PlatformDataProvider({ children, client }: PlatformDataProviderProps) {
  const value = useMemo<PlatformDataContextValue>(() => ({
    client: client ?? createPlatformDataClient({
      apiMode: resolvedApiMode,
      baseUrl: defaultBaseUrl,
      apiClient: defaultApiClient,
    }),
    mode: resolvedApiMode,
    baseUrl: defaultBaseUrl,
  }), [client]);

  return <PlatformDataContext.Provider value={value}>{children}</PlatformDataContext.Provider>;
}

export function usePlatformDataContext(): PlatformDataContextValue {
  const value = useContext(PlatformDataContext);
  if (!value) throw new Error('usePlatformDataContext must be used within a PlatformDataProvider');
  return value;
}
