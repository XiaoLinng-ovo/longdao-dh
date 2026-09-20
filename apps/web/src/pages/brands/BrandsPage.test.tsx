import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PlatformDataProvider } from '../../services/data/platform-data-provider';
import type { PlatformDataClient } from '../../services/data/platform-data-client';
import type { BrandSummary } from '../../features/workspace/types';
import { BrandsPage } from './BrandsPage';

const seedBrands: BrandSummary[] = [
  { id: 'brand-1', workspaceId: 'ws-1', name: '龙道示范品牌', metadata: { industry: '美妆' }, createdAt: '2026-09-16T00:00:00.000Z' },
];

function createClient() {
  const brands = [...seedBrands];
  return {
    brands: {
      list: vi.fn().mockResolvedValue(brands),
      create: vi.fn().mockImplementation(async (input: { name: string; metadata?: Record<string, unknown> }) => {
        const brand: BrandSummary = {
          id: 'brand-' + Date.now(),
          workspaceId: 'ws-1',
          name: input.name,
          metadata: input.metadata ?? {},
          createdAt: new Date().toISOString(),
        };
        brands.unshift(brand);
        return brand;
      }),
    },
  } as unknown as PlatformDataClient;
}

function renderPage(client = createClient()) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <PlatformDataProvider client={client}>
        <BrandsPage />
      </PlatformDataProvider>
    </QueryClientProvider>,
  );
}

describe('BrandsPage', () => {
  it('renders the current workspace brands', async () => {
    renderPage();
    expect(await screen.findByText('龙道示范品牌')).toBeInTheDocument();
    expect(screen.getByText('品牌资产')).toBeInTheDocument();
  });

  it('creates a brand and notifies the operator', async () => {
    const client = createClient();
    renderPage(client);
    fireEvent.change(screen.getByLabelText('品牌名称'), { target: { value: '龙道洗护旗舰店' } });
    fireEvent.change(screen.getByLabelText('元数据JSON'), { target: { value: '{"industry":"个护"}' } });
    fireEvent.click(screen.getByRole('button', { name: '创建品牌' }));

    await waitFor(() => expect((client.brands as any).create).toHaveBeenCalledWith({ name: '龙道洗护旗舰店', metadata: { industry: '个护' } }));
    expect(await screen.findByText('品牌已创建，并关联到当前工作空间。')).toBeInTheDocument();
  });

  it('rejects invalid JSON metadata without calling create', async () => {
    const client = createClient();
    renderPage(client);
    fireEvent.change(screen.getByLabelText('品牌名称'), { target: { value: '新品牌' } });
    fireEvent.change(screen.getByLabelText('元数据JSON'), { target: { value: '{bad json}' } });
    fireEvent.click(screen.getByRole('button', { name: '创建品牌' }));

    expect(await screen.findByText('元数据必须是合法的 JSON 对象。')).toBeInTheDocument();
    expect((client.brands as any).create).not.toHaveBeenCalled();
  });
});
