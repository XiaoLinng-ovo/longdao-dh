import { act,fireEvent,render,screen,waitFor } from '@testing-library/react';
import { QueryClient,QueryClientProvider } from '@tanstack/react-query';
import { beforeEach,describe,expect,it,vi } from 'vitest';
import { resourceCenterApi } from '../../services/resource-center-api';
import { ResourceStorageHealth } from './ResourceStorageHealth';
const {notify,auth}=vi.hoisted(()=>({notify:vi.fn(),auth:{role:'brand_operator'}}));
vi.mock('../../features/auth/useRole',()=>({useRole:()=>auth}));
vi.mock('../../app/usePlatformState',()=>({useOptionalPlatformState:()=>({notify})}));
vi.mock('../../services/resource-center-api',async original=>({...await original<typeof import('../../services/resource-center-api')>(),resourceCenterApi:{storageHealth:vi.fn(),checkStorage:vi.fn()}}));
const ids=Array.from({length:6},(_,n)=>'asset-'+n);
const page={summary:[{status:'unchecked' as const,count:6}],items:ids.map(id=>({id,status:'unchecked' as const,byteSize:'100',observedBytes:null,checkedAt:null})),pageInfo:{hasMore:false,nextCursor:null}};
function setup(){const cache=new QueryClient({defaultOptions:{queries:{retry:false}}});return render(<QueryClientProvider client={cache}><ResourceStorageHealth scope="qa" onClose={vi.fn()}/></QueryClientProvider>);}
beforeEach(()=>{vi.resetAllMocks();auth.role='brand_operator';vi.mocked(resourceCenterApi.storageHealth).mockResolvedValue(page);vi.mocked(resourceCenterApi.checkStorage).mockResolvedValue({items:[{id:ids[0],status:'present',observedBytes:100,checkedAt:'2026-11-19T00:00:00Z'}],failed:[]});});
describe('resource file checks',()=>{
  it('reads without HEAD mutation and caps each explicit selection at five',async()=>{
    setup();await screen.findByLabelText('检查 '+ids[0]);expect(resourceCenterApi.checkStorage).not.toHaveBeenCalled();
    ids.slice(0,5).forEach(id=>fireEvent.click(screen.getByLabelText('检查 '+id)));expect(screen.getByLabelText('检查 '+ids[5])).toBeDisabled();
    fireEvent.click(screen.getByLabelText('检查 '+ids[0]));expect(screen.getByLabelText('检查 '+ids[5])).not.toBeDisabled();expect(notify).not.toHaveBeenCalled();
  });
  it('preserves selection on failure, shows an error toast and restores the action for retry',async()=>{
    vi.mocked(resourceCenterApi.checkStorage).mockRejectedValueOnce(Error('存储暂不可用'));setup();fireEvent.click(await screen.findByLabelText('检查 '+ids[0]));fireEvent.click(screen.getByRole('button',{name:/检查所选/}));
    expect(await screen.findByRole('alert')).toHaveTextContent('存储暂不可用');expect(screen.getByLabelText('检查 '+ids[0])).toBeChecked();expect(screen.getByRole('button',{name:/检查所选/})).not.toBeDisabled();
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('存储暂不可用'),expect.objectContaining({tone:'error',duration:3500}));
    fireEvent.click(screen.getByRole('button',{name:/检查所选/}));await waitFor(()=>expect(screen.getByLabelText('检查 '+ids[0])).not.toBeChecked());expect(notify).toHaveBeenCalledWith('1 项资源文件检查通过',{duration:3500});
  });
  it('reports broken files rather than a success message',async()=>{
    vi.mocked(resourceCenterApi.checkStorage).mockResolvedValue({items:[{id:ids[0],status:'missing',observedBytes:null,checkedAt:'2026-11-19T00:00:00Z'}],failed:[]});setup();fireEvent.click(await screen.findByLabelText('检查 '+ids[0]));fireEvent.click(screen.getByRole('button',{name:/检查所选/}));
    expect(await screen.findByRole('alert')).toHaveTextContent('1 项文件异常');expect(notify).toHaveBeenCalledWith(expect.stringContaining('1 项文件异常'),expect.objectContaining({tone:'error'}));
  });
  it('does not offer storage writes to a reviewer',async()=>{auth.role='reviewer';setup();await screen.findByText('资源 '+ids[0].slice(0,8));expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();expect(screen.queryByRole('button',{name:/检查所选/})).not.toBeInTheDocument();});
  it('aborts in-flight work and ignores late responses after closing',async()=>{
    let resolve!: (value:Awaited<ReturnType<typeof resourceCenterApi.checkStorage>>)=>void;vi.mocked(resourceCenterApi.checkStorage).mockReturnValue(new Promise(done=>{resolve=done;}));
    const {unmount}=setup();fireEvent.click(await screen.findByLabelText('检查 '+ids[0]));fireEvent.click(screen.getByRole('button',{name:/检查所选/}));const signal=vi.mocked(resourceCenterApi.checkStorage).mock.calls[0][1]!;unmount();expect(signal.aborted).toBe(true);await act(async()=>resolve({items:[],failed:[]}));expect(notify).not.toHaveBeenCalled();
  });
});
