import { render,screen,fireEvent,waitFor } from '@testing-library/react';
import { describe,it,expect,vi } from 'vitest';
import { FissionTasks } from './FissionTasks';
import { projectEditedDirectorPlan,type EditableDirectorPlan } from './director-shot-editor';

const plan=():EditableDirectorPlan=>({version:1,purpose:'展示容量',durationSeconds:5,subject:'白色杯子',setting:'桌面',productEvidenceRefs:[1],openingState:'杯子居中',
  actionBeats:[{start:0,end:5,action:'转动杯子',endState:'刻度朝前'}],cameraPlan:{framing:'close-up',movement:'push-in',speed:'slow',target:'刻度'},endingState:'杯子静止',performance:'自然',voiceover:'五百毫升',
  delivery:{emotion:'平静',emphasis:['五百'],pauseAfter:[]},soundDesign:{music:'轻音乐',effects:[]},editPlan:{transition:'cut',caption:'容量展示'},continuityGroup:'杯子1'});
function fixture(){const save=vi.fn().mockResolvedValue({});render(<FissionTasks storyboard aiOriginal targetCount={1} onStoryboard={vi.fn()} onStoryboardSave={save} storyboardDetail={{title:'容量展示',shots:[{...projectEditedDirectorPlan(plan()),sellingPoint:'容量500ml'}]}}/>);fireEvent.click(screen.getByRole('button',{name:'编辑脚本'}));return save;}
describe('结构化导演编辑',()=>{
  it('编辑运镜、动作和口播时保存同一执行源，不保留旧展示字段',async()=>{
    const save=fixture();
    expect(screen.queryByLabelText('画面')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('主体与商品'),{target:{value:'白色杯子和手'}});
    fireEvent.change(screen.getByLabelText('动作1'),{target:{value:'手拿起杯子'}});
    fireEvent.change(screen.getByLabelText('运镜'),{target:{value:'static'}});
    expect(screen.getByLabelText('运镜速度')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('口播'),{target:{value:'  这里五百毫升  '}});
    fireEvent.change(screen.getByLabelText('字幕/花字'),{target:{value:'新字幕'}});
    fireEvent.click(screen.getByRole('button',{name:'保存草稿'}));
    await waitFor(()=>expect(save).toHaveBeenCalledOnce());
    const shot=save.mock.calls[0][0].shots[0];
    expect(shot.shotPlan.cameraPlan).toMatchObject({movement:'static',speed:'static'});
    expect(shot.voiceover).toBe('这里五百毫升');expect(shot.shotPlan.voiceover).toBe(shot.voiceover);
    expect(shot.subtitle).toBe('新字幕');expect(shot.shotPlan.editPlan.caption).toBe(shot.subtitle);
    expect(shot.visual).toContain('白色杯子和手');expect(shot.action).toContain('手拿起杯子');
    expect(JSON.parse(shot.videoPrompt)).toEqual(shot.shotPlan);expect(shot.sellingPoint).toBe('容量500ml');expect(shot.factIds).toEqual([1]);
  });
  it('新增删除动作保持全时段连续，支持能力外转场不提供可选项',async()=>{
    const save=fixture();expect(screen.getByLabelText('转场')).toBeDisabled();
    fireEvent.click(screen.getByRole('button',{name:'添加动作'}));
    expect(screen.getByLabelText('动作1结束秒数')).toHaveValue(2.5);expect(screen.getByLabelText('动作2开始秒数')).toHaveValue(2.5);
    fireEvent.click(screen.getByRole('button',{name:'删除动作1'}));
    expect(screen.getByLabelText('动作1开始秒数')).toHaveValue(0);expect(screen.getByLabelText('动作1结束秒数')).toHaveValue(5);
    fireEvent.change(screen.getByLabelText('动作1'),{target:{value:'展示刻度'}});
    fireEvent.change(screen.getByLabelText('动作1结束状态'),{target:{value:'刻度清楚'}});
    fireEvent.click(screen.getByRole('button',{name:'保存草稿'}));await waitFor(()=>expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0][0].shots[0].shotPlan.actionBeats).toEqual([{start:0,end:5,action:'展示刻度',endState:'刻度清楚'}]);
  });
});
