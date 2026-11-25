import {act,render,screen} from '@testing-library/react';
import {beforeEach,expect,it,vi} from 'vitest';
import {PlatformStateProvider,usePlatformState,type PlatformStateStore} from './usePlatformState';
import {defaultPersistedWorkflow,WORKFLOW_STORAGE_KEY} from './types';
const auth=vi.hoisted(()=>({mode:'server',status:'authenticated',session:{id:'user-a',workspaceId:'company-a'}}));
vi.mock('../features/auth/auth-session',()=>({useOptionalAuthSession:()=>auth}));
let state:PlatformStateStore;
function Probe(){state=usePlatformState();return <output data-testid="selection">{JSON.stringify(state.state.selectedVideoIds)}</output>;}
const view=()=> <PlatformStateProvider><Probe/></PlatformStateProvider>;
beforeEach(()=>{localStorage.clear();auth.session={id:'user-a',workspaceId:'company-a'};});
it('does not import legacy drafts and partitions state by account and company before rendering children',()=>{
  localStorage.setItem(WORKFLOW_STORAGE_KEY,JSON.stringify({...defaultPersistedWorkflow,selectedVideoIds:['unowned-source']}));
  const rendered=render(view());
  expect(screen.getByTestId('selection')).toHaveTextContent('[]');
  expect(localStorage.getItem(WORKFLOW_STORAGE_KEY)).toBeNull();
  act(()=>state.patch({selectedVideoIds:['a-private-source']}));
  const oldPatch=state.patch;
  auth.session={id:'user-b',workspaceId:'company-a'};rendered.rerender(view());
  expect(screen.getByTestId('selection')).toHaveTextContent('[]');
  act(()=>oldPatch({selectedVideoIds:['late-old-result']}));
  expect(screen.getByTestId('selection')).toHaveTextContent('[]');
  act(()=>state.patch({selectedVideoIds:['b-private-source']}));
  auth.session={id:'user-a',workspaceId:'company-a'};rendered.rerender(view());
  expect(screen.getByTestId('selection')).toHaveTextContent('a-private-source');
  expect(screen.getByTestId('selection')).not.toHaveTextContent('b-private-source');
  auth.session={id:'user-a',workspaceId:'company-b'};rendered.rerender(view());
  expect(screen.getByTestId('selection')).toHaveTextContent('[]');
});
