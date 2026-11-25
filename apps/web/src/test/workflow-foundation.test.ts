import { describe, expect, it } from 'vitest';
import {
  loadWorkflowState,
  saveWorkflowState,
  sanitizeWorkflowState,
  WORKFLOW_STORAGE_KEY,
} from '../services/storage';
import { assertCan, can, PERMISSIONS } from '../features/auth/permissions';
import { mockApi } from '../services/mock-api';

const validState = {
  version: 1 as const,
  currentStep: 'video' as const,
  selectedProductIds: ['p1'],
  selectedVideoIds: ['v1'],
  fission: {
    activeProductId: 'p1',
    activeVideoId: 'v1',
    frameIndex: 0,
    storyboardStatus: 'idle' as const,
    generatedVideoStatus: 'idle' as const,
    generatedVideoVersion: 0,
    count: 5,
    advancedOpen: false,
    analysisByFrame: {},
    results: [],
    approved: false,
  },
  campaigns: {
    campaigns: [{ id: 'c1', productId: 'p1', videoId: 'v1', status: 'draft', budget: 100 }],
    activeId: 'c1',
  },
  analyticsProductId: 'p1',
  filters: { period: '7d' },
};

describe('workflow storage', () => {
  it.each([7, 21, 100])('round-trips custom fission count %i without clamping', count => {
    saveWorkflowState({ ...validState, fission: { ...validState.fission, count } });
    expect(loadWorkflowState()?.fission.count).toBe(count);
  });
  it('round-trips a valid whitelisted workflow state', () => {
    saveWorkflowState(validState);

    expect(loadWorkflowState()).toEqual(validState);
  });

  it('discards fields that are not part of the persisted workflow contract', () => {
    const input = {
      ...validState,
      taskProgress: 82,
      rawMedia: { bytes: 'not persisted' },
      fission: { ...validState.fission, previewUrl: 'blob:temporary-preview' },
      campaigns: { ...validState.campaigns, serverMetrics: { spend: 999 } },
    };

    expect(sanitizeWorkflowState(input)).toEqual(validState);
  });

  it('removes malformed stored JSON and returns null', () => {
    window.localStorage.setItem(WORKFLOW_STORAGE_KEY, '{bad-json');

    expect(loadWorkflowState()).toBeNull();
    expect(window.localStorage.getItem(WORKFLOW_STORAGE_KEY)).toBeNull();
  });

  it('rejects an incompatible storage version', () => {
    expect(sanitizeWorkflowState({ ...validState, version: 0 })).toBeNull();
  });
});

describe('role policy', () => {
  it.each([
    ['brand_operator', PERMISSIONS.productsWrite, true],
    ['brand_operator', PERMISSIONS.financeRead, false],
    ['brand_operator', PERMISSIONS.contentWrite, true],
    ['brand_operator', PERMISSIONS.campaignsWrite, true],
    ['agency_operator', PERMISSIONS.financeRead, true],
    ['agency_operator', PERMISSIONS.settingsManage, false],
    ['platform_admin', PERMISSIONS.settingsManage, true],
  ] as const)('%s %s is %s', (role, permission, allowed) => {
    expect(can(role, permission)).toBe(allowed);
  });

  it('returns a typed UI denial without claiming server authorization', () => {
    expect(assertCan('brand_operator', PERMISSIONS.financeRead)).toEqual({
      allowed: false,
      permission: PERMISSIONS.financeRead,
      reason: 'brand_operator cannot perform finance.read',
    });
  });
});

describe('mock api', () => {
  it('does not list or recreate the retired creator role', async () => {
    expect((await mockApi.rbac.roles.list()).some(role => role.code === 'creator')).toBe(false);
    await expect(mockApi.rbac.roles.create({ code: 'creator', name: 'Legacy' })).rejects.toThrow('ROLE_RETIRED');
  });
  it('filters products and supports empty and failure states without backend dependencies', async () => {
    await expect(mockApi.products.list({ categoryPath: [], leaderboard: 'rank', period: '7d', keyword: '腮红' }))
      .resolves.toHaveLength(1);
    await expect(mockApi.products.list({ categoryPath: [], leaderboard: 'rank', period: '7d', keyword: '', empty: true }))
      .resolves.toEqual([]);
    await expect(mockApi.products.list({ categoryPath: [], leaderboard: 'rank', period: '7d', keyword: '', fail: true }))
      .rejects.toThrow('Mock API request failed');
  });

  it('generates stable fission assets from typed input', async () => {
    const assets = await mockApi.content.generate({
      productId: 'p1',
      videoId: 'v1',
      count: 2,
      analysis: { hook: 'before and after', audience: 'beauty buyers', direction: 'comparison', reason: 'high conversion' },
    });

    expect(assets).toHaveLength(2);
    expect(assets.every((asset) => asset.productId === 'p1' && asset.videoId === 'v1')).toBe(true);
  });
});
