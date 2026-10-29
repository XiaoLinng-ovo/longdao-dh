import React from 'react';
import { createRoot } from 'react-dom/client';
import { OriginalCreativePanel } from '../../apps/web/src/pages/content-fission/OriginalCreativePanel';
import '../../apps/web/src/styles.css';
import '../../apps/web/src/styles/app-theme.css';

createRoot(document.getElementById('root')!).render(<main style={{ maxWidth: 1320, margin: '24px auto' }}>
  <OriginalCreativePanel productId={new URLSearchParams(location.search).get('productId')!}
    busy={false} method={null} onReady={() => undefined} onProductSaved={() => undefined} />
</main>);
