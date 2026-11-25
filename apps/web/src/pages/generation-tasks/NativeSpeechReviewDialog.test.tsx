import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {NativeSpeechReviewDialog} from './NativeSpeechReviewDialog';
const api=vi.hoisted(()=>({get:vi.fn(),save:vi.fn()}));
vi.mock('../../services/native-speech-review-api',()=>({nativeSpeechReviewApi:api}));
const shot={assetId:'a',variant:1,shot:1,url:'/mock.mp4',receiptKey:'a'.repeat(64),expected:'保存口播',actual:'识别差异',verdict:'ORIGINAL_NATIVE_SCRIPT_MISMATCH',canApprove:true,approval:null};
const data={taskId:'task',status:'failed',shots:[shot,{...shot,assetId:'b',shot:2}]};
beforeEach(()=>{
  vi.resetAllMocks();
  HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','');};
  HTMLDialogElement.prototype.close=function(){this.removeAttribute('open');};
  api.get.mockResolvedValue(data);api.save.mockResolvedValue({saved:true});
});
afterEach(cleanup);
async function setup(){const close=vi.fn(),resume=vi.fn();render(<NativeSpeechReviewDialog taskId="task" onClose={close} onResume={resume}/>);await screen.findByText('保存口播');return{close,resume};}
function hear(){fireEvent.ended(screen.getByLabelText('待核听原镜头'));fireEvent.click(screen.getByRole('checkbox'));fireEvent.change(screen.getByLabelText('核听结论'),{target:{value:'已核听一致'}});}
it('can explicitly resume a failed task without approving ASR text',async()=>{
  const {resume}=await setup();
  expect(screen.getByRole('button',{name:'确认原声'})).toBeDisabled();
  fireEvent.click(screen.getByRole('button',{name:'恢复任务'}));
  expect(resume).toHaveBeenCalledOnce();expect(api.save).not.toHaveBeenCalled();
});
it('requires ended playback, explicit confirmation and note before saving; resume remains explicit',async()=>{
  const {resume}=await setup();expect(screen.getByRole('checkbox')).toBeDisabled();
  expect(screen.getByRole('button',{name:'确认原声'})).toBeDisabled();hear();
  fireEvent.click(screen.getByRole('button',{name:'确认原声'}));await screen.findByText('复核操作已保存');
  expect(api.save).toHaveBeenCalledWith('task',{assetId:'a',receiptKey:shot.receiptKey,action:'approve',listened:true,note:'已核听一致'},expect.any(AbortSignal));
  expect(resume).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'恢复任务'}));expect(resume).toHaveBeenCalledOnce();
});
it('resets listening and note when switching shots',async()=>{await setup();hear();fireEvent.change(screen.getByLabelText('复核镜头'),{target:{value:'b'}});expect(screen.getByRole('checkbox')).not.toBeChecked();expect(screen.getByRole('checkbox')).toBeDisabled();expect(screen.getByLabelText('核听结论')).toHaveValue('');});
it('can resume an existing approval without submitting it again',async()=>{
  api.get.mockResolvedValue({...data,shots:[{...shot,approval:{id:'review',reviewedBy:'user',createdAt:'2026-11-21',note:'已核听'}}]});
  const{resume}=await setup();fireEvent.click(screen.getByRole('button',{name:'恢复任务'}));expect(resume).toHaveBeenCalledOnce();expect(api.save).not.toHaveBeenCalled();
});
it('does not retain a previous saved state after a later stale save fails',async()=>{
  await setup();fireEvent.click(screen.getByRole('button',{name:'重新识别此镜头'}));await screen.findByText('复核操作已保存');
  api.save.mockRejectedValueOnce(new Error('识别结果已变化'));fireEvent.click(screen.getByRole('button',{name:'重新识别此镜头'}));await screen.findByRole('alert');
  expect(screen.getByRole('button',{name:'恢复任务'})).toBeDisabled();
});
it('recheck never queues generation or resumes automatically',async()=>{const{resume}=await setup();fireEvent.click(screen.getByRole('button',{name:'重新识别此镜头'}));await screen.findByText('复核操作已保存');expect(api.save).toHaveBeenCalledWith('task',{assetId:'a',receiptKey:shot.receiptKey,action:'recheck'},expect.any(AbortSignal));expect(resume).not.toHaveBeenCalled();});
it('shows stale evidence errors without enabling resume',async()=>{api.save.mockRejectedValue(new Error('识别结果已变化'));await setup();hear();fireEvent.click(screen.getByRole('button',{name:'确认原声'}));expect(await screen.findByRole('alert')).toHaveTextContent('识别结果已变化');expect(screen.getByRole('button',{name:'恢复任务'})).toBeDisabled();});
it('blocks duplicate saves while pending',async()=>{let resolve!:(value:unknown)=>void;api.save.mockReturnValue(new Promise(r=>{resolve=r;}));await setup();hear();const button=screen.getByRole('button',{name:'确认原声'});fireEvent.click(button);fireEvent.click(button);expect(api.save).toHaveBeenCalledOnce();resolve({saved:true});await waitFor(()=>expect(button).not.toBeDisabled());});
it('reports a read failure and restores body scroll on close',async()=>{api.get.mockRejectedValue(new Error('加载失败'));const{unmount}=render(<NativeSpeechReviewDialog taskId="task" onClose={vi.fn()} onResume={vi.fn()}/>);expect(await screen.findByRole('alert')).toHaveTextContent('加载失败');expect(document.body.style.overflow).toBe('hidden');unmount();expect(document.body.style.overflow).toBe('');});
