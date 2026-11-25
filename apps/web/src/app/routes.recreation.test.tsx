import { Suspense, useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { defaultPersistedWorkflow, type PersistedWorkflow } from './types';

vi.mock('../pages/product-selection/ProductRecreationPage', () => ({
  ProductRecreationPage: (props: React.ComponentProps<typeof import('../pages/product-selection/ProductRecreationPage').ProductRecreationPage>) => <>
    <output aria-label="已选来源">{props.selectedVideoIds?.join(',') ?? ''}</output>
    <button onClick={() => props.onSessionChange(props.recreationSessionId ?? 'session-new', ['saved-video'])}>恢复资料</button>
    <button onClick={() => props.onReferenceVideoUploaded?.('uploaded-video')}>上传完成</button>
    <button onClick={props.onContinue}>继续创作</button>
  </>,
}));
vi.mock('../pages/video-materials/VideoMaterialsPage', () => ({
  VideoMaterialsPage: (props: React.ComponentProps<typeof import('../pages/video-materials/VideoMaterialsPage').VideoMaterialsPage>) => <button onClick={() => props.onConfirm?.()}>{props.confirmLabel}</button>,
}));
import { ProductRecreationRoute, RecreationVideoRoute } from './routes';

function mount(initialState: PersistedWorkflow, initialPath: string) {
  const patched = vi.fn();
  function Harness() {
    const [state, setState] = useState(initialState);
    const location = useLocation();
    const props = { state, patch: (next: Partial<PersistedWorkflow>) => { patched(next); setState(current => ({ ...current, ...next })); }, notify: vi.fn(), startAction: vi.fn(), finishAction: vi.fn() };
    return <><output aria-label="当前路径">{location.pathname}</output><Suspense fallback="加载中"><Routes>
      <Route path="/recreation/sessions/:recreationSessionId" element={<ProductRecreationRoute {...props}/>} />
      <Route path="/recreation/video-materials" element={<RecreationVideoRoute {...props}/>} />
      <Route path="/recreation/content-fission" element={<h2>工作台</h2>} />
    </Routes></Suspense></>;
  }
  render(<MemoryRouter initialEntries={[initialPath]}><Harness/></MemoryRouter>);
  return patched;
}

describe('复刻准备路由', () => {
  it('上传仅保存来源，只有显式继续才进入工作台', async () => {
    const patched = mount({ ...defaultPersistedWorkflow, recreationSessionId: 'session-1', recreationSelectedVideoIds: ['existing-video'] }, '/recreation/sessions/session-1');
    fireEvent.click(await screen.findByRole('button', { name: '上传完成' }));
    expect(screen.getByLabelText('已选来源')).toHaveTextContent('existing-video,uploaded-video');
    expect(screen.getByLabelText('当前路径')).toHaveTextContent('/recreation/sessions/session-1');
    expect(patched).toHaveBeenLastCalledWith({ flowMode: 'recreation', recreationSelectedVideoIds: ['existing-video', 'uploaded-video'] });
    fireEvent.click(screen.getByRole('button', { name: '继续创作' }));
    await waitFor(() => expect(screen.getByLabelText('当前路径')).toHaveTextContent('/recreation/content-fission'));
  });
  it('打开其他会话时恢复它的来源，不混入旧会话素材', async () => {
    mount({ ...defaultPersistedWorkflow, recreationSessionId: 'old-session', recreationSelectedVideoIds: ['old-video'] }, '/recreation/sessions/new-session');
    fireEvent.click(await screen.findByRole('button', { name: '恢复资料' }));
    expect(screen.getByLabelText('已选来源')).toHaveTextContent('saved-video');
    expect(screen.getByLabelText('已选来源')).not.toHaveTextContent('old-video');
  });
  it('同会话的本地明确清空不被后台历史来源覆盖', async () => {
    mount({ ...defaultPersistedWorkflow, recreationSessionId: 'session-1', recreationSelectedVideoIds: [] }, '/recreation/sessions/session-1');
    fireEvent.click(await screen.findByRole('button', { name: '恢复资料' }));
    expect(screen.getByLabelText('已选来源')).toBeEmptyDOMElement();
  });
  it('素材库确认返回准备页，不直接开始创作或要求关联商品', async () => {
    const patched = mount({ ...defaultPersistedWorkflow, recreationSessionId: 'session-1', recreationSelectedVideoIds: ['library-video'], selectedProductIds: [] }, '/recreation/video-materials');
    fireEvent.click(await screen.findByRole('button', { name: '确认选择，返回复刻准备' }));
    await waitFor(() => expect(screen.getByLabelText('当前路径')).toHaveTextContent('/recreation/sessions/session-1'));
    expect(patched).toHaveBeenCalledExactlyOnceWith({ flowMode: 'recreation' });
  });
});
