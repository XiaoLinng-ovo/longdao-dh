import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ResourcePickerButton } from '../../apps/web/src/components/ResourcePickerButton';
import type { ResourcePurpose, ResourceSelection } from '../../apps/web/src/services/resource-center-api';
import '../../apps/web/src/styles.css';
import '../../apps/web/src/styles/app-theme.css';

function Preview() {
  const [purpose, setPurpose] = useState<ResourcePurpose>('reference-image');
  const [result, setResult] = useState<ResourceSelection[]>([]);
  const parent = useRef<HTMLDialogElement>(null);
  const open = (next: ResourcePurpose) => { setPurpose(next); parent.current?.showModal(); };
  return <main style={{ padding: 24 }}>
    <h1>资源复用验收</h1>
    <button className="btn outline" onClick={() => open('reference-image')}>打开图片选择</button>
    <button className="btn outline" onClick={() => open('reference-video')}>打开视频选择</button>
    <output data-testid="resource-result">{JSON.stringify(result)}</output>
    <dialog ref={parent} style={{ maxWidth: 'calc(100vw - 32px)' }}>
      <h2>素材准备</h2>
      <ResourcePickerButton purpose={purpose} maxItems={4} recreationSessionId={purpose === 'reference-video' ? new URLSearchParams(location.search).get('sessionId')! : undefined} onSelect={setResult} />
      <button className="btn outline" onClick={() => parent.current?.close()}>关闭上层弹窗</button>
    </dialog>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Preview />);
