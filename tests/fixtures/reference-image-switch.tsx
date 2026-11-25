import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ReferenceImageOptimizer } from '../../apps/web/src/components/ReferenceImageOptimizer';
import '../../apps/web/src/styles.css';
import '../../apps/web/src/styles/app-theme.css';

function ReferenceSwitchFixture() {
  const [ids, setIds] = useState<string[]>([]);
  return <>
    <output data-testid="active-references">{ids.join(',')}</output>
    <ReferenceImageOptimizer imageAssetIds={ids} mainImage={{ productId: 'product', version: 'a'.repeat(64) }} onApply={(id, source) => {
      setIds(current => current.includes(source!) ? current.map(value => value === source ? id : value) : [...current, id]);
    }} />
  </>;
}

createRoot(document.getElementById('root')!).render(<ReferenceSwitchFixture />);
