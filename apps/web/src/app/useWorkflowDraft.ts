import { useState } from 'react';
import { useOptionalPlatformState } from './usePlatformState';
import type { ProductSelectionDraft, VideoMaterialsDraft } from './workflow-drafts';

type Drafts = { productSelection: ProductSelectionDraft; videoMaterials: VideoMaterialsDraft; recreationVideoMaterials: VideoMaterialsDraft };

export function useWorkflowDraft<K extends keyof Drafts>(key: K, defaults: Drafts[K]) {
  const platform = useOptionalPlatformState();
  const [localDraft, setLocalDraft] = useState(defaults);
  const draft = platform ? platform.state[key] ?? defaults : localDraft;
  const updateDraft = (next: Partial<Drafts[K]>) => {
    if (platform) platform.patch(current => ({ [key]: { ...defaults, ...current[key], ...next } }));
    else setLocalDraft(current => ({ ...current, ...next }));
  };
  return [draft, updateDraft] as const;
}
