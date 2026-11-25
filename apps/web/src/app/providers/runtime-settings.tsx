import { createContext, useContext, useEffect, useMemo, useState, type PropsWithChildren } from 'react';
import { useAuthSession } from '../../features/auth/auth-session';
import type { BackendPublicSettings } from '../../features/workspace/types';
import { settingsClient } from '../../services/settings-client';
import { queryClient } from './query-provider';

const fallbackSettings: BackendPublicSettings = {
  general: {
    platformName: '龙道智能带货',
    timezone: 'Asia/Shanghai',
    currency: 'CNY',
    refreshIntervalMinutes: 30,
  },
  dataSources: {
    productSelectionSource: 'doubao_search',
    thirdPartyEnabled: false,
  },
  generatedAt: new Date(0).toISOString(),
};

const RuntimeSettingsContext = createContext<BackendPublicSettings>(fallbackSettings);

export function RuntimeSettingsProvider({ children }: PropsWithChildren) {
  const { status, session } = useAuthSession();
  const [settings, setSettings] = useState<BackendPublicSettings>(fallbackSettings);

  useEffect(() => {
    if (import.meta.env.MODE === 'test') return;
    if (status !== 'authenticated' || !session?.workspaceId) {
      setSettings(fallbackSettings);
      return;
    }
    let active = true;
    void settingsClient.getPublic()
      .then((next) => {
        if (!active) return;
        setSettings((current) => JSON.stringify(current) === JSON.stringify(next) ? current : next);
      })
      .catch(() => {
        if (active) setSettings(fallbackSettings);
      });
    return () => { active = false; };
  }, [status, session?.workspaceId]);

  useEffect(() => {
    queryClient.setDefaultOptions({
      queries: {
        retry: 1,
        refetchOnWindowFocus: false,
        staleTime: 30_000,
        refetchInterval: settings.general.refreshIntervalMinutes * 60_000,
      },
    });
    document.title = settings.general.platformName;
  }, [settings.general.platformName, settings.general.refreshIntervalMinutes]);

  const value = useMemo(() => settings, [settings]);
  return <RuntimeSettingsContext.Provider value={value}>{children}</RuntimeSettingsContext.Provider>;
}

export function useRuntimeSettings(): BackendPublicSettings {
  return useContext(RuntimeSettingsContext);
}
