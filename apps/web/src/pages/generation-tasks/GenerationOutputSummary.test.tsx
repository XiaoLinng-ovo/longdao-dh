import {render,screen} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {beforeEach,describe,it,expect,vi} from 'vitest';
import {resourceCenterApi} from '../../services/resource-center-api';
import {GenerationOutputSummary} from './GenerationOutputSummary';
vi.mock('../../services/resource-center-api',()=>({resourceCenterKey:['resource-center'],resourceCenterApi:{generation:vi.fn()}}));
vi.mock('../resource-center/useSavedResourceAssets',()=>({useResourceScope:()=> 'session-one:space-one'}));
function setup(){const cache=new QueryClient({defaultOptions:{queries:{retry:false}}});return render(<MemoryRouter><QueryClientProvider client={cache}><GenerationOutputSummary taskId="task-one"/></QueryClientProvider></MemoryRouter>);}
beforeEach(()=>vi.resetAllMocks());
describe('generation output summary',()=>{
  it('keeps partial results accessible after a task fails',async()=>{
    vi.mocked(resourceCenterApi.generation).mockResolvedValue({id:'task-one',status:'failed',items:[],savedCount:2,outputState:'saved'});
    setup();await screen.findByText('部分成片已保存 · 2 条');
    expect(screen.getByRole('link',{name:'查看关联成片'})).toHaveAttribute('href','/resource-center?taskId=task-one');
  });
  it('distinguishes success with missing outputs from an actual saved result',async()=>{
    vi.mocked(resourceCenterApi.generation).mockResolvedValue({id:'task-one',status:'succeeded',items:[],savedCount:0,outputState:'missing'});
    setup();await screen.findByText('任务已完成，但没有有效成片，待核查');
    expect(screen.queryByRole('link',{name:'查看关联成片'})).not.toBeInTheDocument();
    expect(screen.getByRole('link',{name:'查看资源归档检查'})).toBeInTheDocument();
  });
  it('reports read errors without claiming no output exists',async()=>{
    vi.mocked(resourceCenterApi.generation).mockRejectedValue(new Error('network'));
    setup();expect(await screen.findByRole('alert')).toHaveTextContent('成片归档状态暂不可用');
  });
});
