import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { defaultPersistedWorkflow, loadPersistedWorkflow, savePersistedWorkflow, WORKFLOW_STORAGE_KEY } from './types';
import { defaultProductSelectionDraft, defaultVideoMaterialsDraft } from './workflow-drafts';
import { PlatformStateProvider, usePlatformState } from './usePlatformState';
import { useWorkflowDraft } from './useWorkflowDraft';

describe('workflow draft persistence', () => {
  it('round-trips drafts and keeps existing fission task references', () => {
    const state = { ...defaultPersistedWorkflow, selectedProductIds: ['p1'], selectedVideoIds: ['v1'],
      productSelection: { ...defaultProductSelectionDraft, selectionMode: 'merchant' as const, keyword: '品牌', page: 3 },
      videoMaterials: { ...defaultVideoMaterialsDraft, view: 'selected' as const, favorites: ['v1'], safeOnly: true },
      fission: { ...defaultPersistedWorkflow.fission, transcriptTaskId: 'task-1' } };
    savePersistedWorkflow(state);
    expect(loadPersistedWorkflow()).toMatchObject(state);
  });

  it('restores old workflows without requiring the new draft fields', () => {
    window.localStorage.setItem(WORKFLOW_STORAGE_KEY, JSON.stringify({ ...defaultPersistedWorkflow, selectedProductIds: ['p1'] }));
    expect(loadPersistedWorkflow()).toMatchObject({ selectedProductIds: ['p1'], productSelection: undefined, videoMaterials: undefined });
  });

  it('sanitizes malformed draft fields and excludes transient or unknown payloads', () => {
    window.localStorage.setItem(WORKFLOW_STORAGE_KEY, JSON.stringify({ ...defaultPersistedWorkflow,
      productSelection: { page: -3, selectionMode: 'invalid', keyword: 123, products: ['large-result'] },
      videoMaterials: { view: 'invalid', sort: 'invalid', safeOnly: 'true', favorites: ['v1', 123], preview: 'blob:temporary' },
    }));
    const state = loadPersistedWorkflow();
    expect(state.productSelection).toEqual(defaultProductSelectionDraft);
    expect(state.videoMaterials).toEqual({ ...defaultVideoMaterialsDraft, favorites: ['v1'] });
    savePersistedWorkflow(state);
    expect(window.localStorage.getItem(WORKFLOW_STORAGE_KEY)).not.toMatch(/large-result|blob:temporary/);
  });

  it('keeps in-memory drafts usable when browser storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('blocked'); });
    try {
      expect(loadPersistedWorkflow()).toEqual(defaultPersistedWorkflow);
      expect(() => savePersistedWorkflow(defaultPersistedWorkflow)).not.toThrow();
      render(<PlatformStateProvider><DraftHarness /></PlatformStateProvider>);
      fireEvent.click(screen.getByRole('button', { name: 'edit' }));
      expect(screen.getByTestId('draft')).toHaveTextContent('品牌');
      fireEvent.click(screen.getByRole('button', { name: 'reset' }));
      expect(screen.getByTestId('draft')).not.toHaveTextContent('品牌');
    } finally { vi.restoreAllMocks(); }
  });

  it('merges consecutive updates and clears both page drafts on reset', () => {
    render(<PlatformStateProvider><DraftHarness /></PlatformStateProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'edit' }));
    expect(JSON.parse(screen.getByTestId('draft').textContent!)).toMatchObject({
      productSelection: { keyword: '品牌', industry: '美妆', page: 1 }, videoMaterials: { favorites: ['v1'] },
    });
    fireEvent.click(screen.getByRole('button', { name: 'reset' }));
    expect(JSON.parse(screen.getByTestId('draft').textContent!)).not.toHaveProperty('productSelection');
    expect(JSON.parse(screen.getByTestId('draft').textContent!)).not.toHaveProperty('videoMaterials');
  });
});

function DraftHarness() {
  const platform = usePlatformState();
  const [, editProducts] = useWorkflowDraft('productSelection', defaultProductSelectionDraft);
  const [, editVideos] = useWorkflowDraft('videoMaterials', defaultVideoMaterialsDraft);
  return <>
    <output data-testid="draft">{JSON.stringify(platform.state)}</output>
    <button onClick={() => { editProducts({ keyword: '品牌' }); editProducts({ industry: '美妆', page: 1 }); editVideos({ favorites: ['v1'] }); }}>edit</button>
    <button onClick={platform.reset}>reset</button>
  </>;
}
