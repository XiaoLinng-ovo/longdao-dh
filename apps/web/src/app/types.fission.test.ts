import { describe, expect, it } from 'vitest';
import { defaultPersistedWorkflow, loadPersistedWorkflow, savePersistedWorkflow } from './types';

describe('fission workflow persistence', () => {
  it.each([7, 21, 100])('retains custom count %i after reload', count => {
    savePersistedWorkflow({ ...defaultPersistedWorkflow, count });
    expect(loadPersistedWorkflow().count).toBe(count);
  });
  it.each(['source-remix', 'ai-original'] as const)('retains trusted references and %s mode through reload', (mode) => {
    const fission = { ...defaultPersistedWorkflow.fission, renderMode: mode,
      analysisTaskId: 'analysis', transcriptTaskId: 'transcript', transcriptPending: true, storyboardTaskId: 'script', productVideoTaskId: 'single', batchTaskId: 'batch' };
    savePersistedWorkflow({ ...defaultPersistedWorkflow, fission });
    expect(loadPersistedWorkflow().fission).toMatchObject(fission);
  });
});
