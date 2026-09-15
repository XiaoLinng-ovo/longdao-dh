import { describe, expect, it } from 'vitest';
import { createMockApi } from './mock-api';
import type { ProductFilters } from '../features/workspace/types';

const allProducts: ProductFilters = {
  categoryPath: [],
  leaderboard: 'rank',
  period: 'all',
  keyword: '',
};

const campaignDraft = (accountId: string, productId: string, videoId: string) => ({
  accountId,
  productId,
  videoId,
  dailyBudget: 1000,
  start: '2026-06-01',
  end: '2026-06-30',
  targetRoi: 3,
});

describe('mock api tenant isolation', () => {
  it('keeps products data independent from workspace-scoped mutable repositories', async () => {
    const workspaceA = createMockApi();
    const workspaceB = createMockApi();

    await workspaceA.campaigns.save(campaignDraft('acct-a', 'workspace-a-product', 'video-a'));

    const productsA = await workspaceA.products.list(allProducts);
    const productsB = await workspaceB.products.list(allProducts);

    expect(productsA.some((product) => product.id === 'workspace-a-product')).toBe(false);
    expect(productsB.some((product) => product.id === 'workspace-a-product')).toBe(false);
  });

  it('does not leak campaign keys or identity between separate mock API instances', async () => {
    const workspaceA = createMockApi();
    const workspaceB = createMockApi();

    const campaignA = await workspaceA.campaigns.save(campaignDraft('acct-a', 'product-a', 'video-a'));
    await workspaceA.campaigns.launch(campaignA.id);

    const campaignB = await workspaceB.campaigns.save(campaignDraft('acct-b', 'product-b', 'video-b'));

    expect(campaignA.id).toBe('campaign-1');
    expect(campaignB.id).toBe('campaign-1');

    const listA = await workspaceA.campaigns.list();
    const listB = await workspaceB.campaigns.list();

    expect(listA).toHaveLength(1);
    expect(listA[0]).toMatchObject({ id: 'campaign-1', productId: 'product-a', videoId: 'video-a' });
    expect(listB).toHaveLength(1);
    expect(listB[0]).toMatchObject({ id: 'campaign-1', productId: 'product-b', videoId: 'video-b' });

    const financeA = await workspaceA.finance.get();
    const financeB = await workspaceB.finance.get();

    expect(financeA.items).toHaveLength(1);
    expect(financeA.items[0].name).toBe('product-a');
    expect(financeB.items).toHaveLength(1);
    expect(financeB.items[0].name).toBe('product-b');

    const secondCampaignA = await workspaceA.campaigns.save(campaignDraft('acct-a-2', 'product-a-2', 'video-a-2'));
    const secondCampaignB = await workspaceB.campaigns.save(campaignDraft('acct-b-2', 'product-b-2', 'video-b-2'));

    expect(secondCampaignA.id).toBe('campaign-2');
    expect(secondCampaignB.id).toBe('campaign-2');

    const widenedListA = await workspaceA.campaigns.list();
    const widenedListB = await workspaceB.campaigns.list();

    expect(widenedListA.map((campaign) => campaign.productId)).toEqual(['product-a', 'product-a-2']);
    expect(widenedListB.map((campaign) => campaign.productId)).toEqual(['product-b', 'product-b-2']);
  });

  it('returns product lists from fresh array containers instead of sharing mutable list state', async () => {
    const first = await createMockApi().products.list(allProducts);
    const second = await createMockApi().products.list(allProducts);

    expect(first).not.toBe(second);
    expect(first.map((product) => product.id)).toEqual(second.map((product) => product.id));
  });
});

