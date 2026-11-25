import React from 'react';
import { createRoot } from 'react-dom/client';
import { ReferenceImageOptimizer } from '../../apps/web/src/components/ReferenceImageOptimizer';
import '../../apps/web/src/styles.css';
import '../../apps/web/src/styles/app-theme.css';

createRoot(document.getElementById('root')!).render(
  <ReferenceImageOptimizer imageAssetIds={['original']} onApply={() => undefined} />,
);
