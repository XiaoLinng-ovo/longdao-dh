import React from 'react';
import { setRequestIdentity } from '../../apps/web/src/services/request-identity';
import { createRoot } from 'react-dom/client';
import { OriginalCreativePanel } from '../../apps/web/src/pages/content-fission/OriginalCreativePanel';
import '../../apps/web/src/styles.css';
import '../../apps/web/src/styles/app-theme.css';

const params=new URLSearchParams(location.search);
if(params.get('userId'))setRequestIdentity({userId:params.get('userId')!,workspaceId:params.get('workspaceId')});
createRoot(document.getElementById('root')!).render(<main style={{ maxWidth: 1320, margin: '24px auto' }}>
  <OriginalCreativePanel productId={params.get('productId')!} productBriefPath={params.get('briefPath')??undefined}
    busy={false} method={null} onReady={() => undefined} onProductSaved={() => undefined} />
</main>);
