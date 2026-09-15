import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  CampaignSummary,
  DashboardSnapshot,
  Product,
} from '../../features/workspace/types';
import {
  defaultProductFilters,
} from './platform-data-client';
import { usePlatformDataContext } from './platform-data-provider';

export interface PlatformDataState {
  dashboard: DashboardSnapshot | null;
  catalog: Product[];
  campaigns: CampaignSummary[];
  loading: boolean;
  error: string;
  refresh(): void;
}

const noProducts: Product[] = [];
const noCampaigns: CampaignSummary[] = [];

export function usePlatformData(): PlatformDataState {
  const { client } = usePlatformDataContext();
  const [dashboard, setDashboard] = useState<DashboardSnapshot | null>(null);
  const [catalog, setCatalog] = useState<Product[]>(noProducts);
  const [campaigns, setCampaigns] = useState<CampaignSummary[]>(noCampaigns);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refreshToken, setRefreshToken] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');

    Promise.all([
      client.dashboard.get(),
      client.products.list(defaultProductFilters),
      client.campaigns.list(),
    ])
      .then(([nextDashboard, nextCatalog, nextCampaigns]) => {
        if (!active) return;
        setDashboard(nextDashboard);
        setCatalog(nextCatalog);
        setCampaigns(nextCampaigns);
      })
      .catch((cause: unknown) => {
        if (!active) return;
        const message = cause instanceof Error ? cause.message : '经营数据加载失败';
        setError(message);
        setDashboard(null);
        setCatalog(noProducts);
        setCampaigns(noCampaigns);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [client, refreshToken]);

  const refresh = useCallback(() => setRefreshToken((current) => current + 1), []);

  return useMemo<PlatformDataState>(() => ({
    dashboard,
    catalog,
    campaigns,
    loading,
    error,
    refresh,
  }), [campaigns, catalog, dashboard, error, loading, refresh]);
}
