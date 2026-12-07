import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { FissionTasks } from './FissionTasks';
import { FissionConfig } from './FissionConfig';
import type { StoryboardValidation } from '../../services/storyboard-validation';
import { BillingRequestError } from '../../services/billing-api';

const base = { aiOriginal: true, storyboard: true, targetCount: 2, storyboardDetail: { title: '已保存的脚本', shots: [] }, onCountChange: vi.fn(), onStoryboard: vi.fn() };

describe('分镜区裂变数量', () => {
  it('草稿优先模式的文本预算提示不禁用人工确认，也不触发审核或自动改写',async()=>{
    const confirm=vi.fn(),save=vi.fn();
    const validation:StoryboardValidation={issues:[{variantIndex:0,shotIndex:0,field:'voiceover',code:'SHOT_TEXT_OVER_BUDGET',message:'口播过长'}],constraints:[]};
    render(<FissionTasks {...base} targetCount={1} operatorMode validation={validation} onStoryboardConfirm={confirm} onStoryboardSave={save}
      storyboardDetail={{draftFirstVersion:1,title:'可编辑草稿',shots:[{durationSeconds:5,voiceover:'这是很长的口播'.repeat(20),visual:'静止展示'}]}}/>);
    fireEvent.click(screen.getByRole('button',{name:'确认分镜'}));expect(confirm).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button',{name:'编辑脚本'}));
    fireEvent.click(screen.getByRole('button',{name:'保存草稿'}));
    await waitFor(()=>expect(save).toHaveBeenCalledOnce());
    expect(confirm).toHaveBeenCalledOnce();
  });
  it('不完整导演数据可以打开编辑和保存，不会因表单渲染异常丢失草稿',async()=>{
    const save=vi.fn();
    render(<FissionTasks {...base} targetCount={1} onStoryboardSave={save}
      storyboardDetail={{draftFirstVersion:1,title:'待完善草稿',shots:[{visual:'杯子',voiceover:'杯子',shotPlan:{version:1} as any}]}}/>);
    fireEvent.click(screen.getByRole('button',{name:'编辑脚本'}));
    expect(screen.getByText('待完善的执行计划')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'保存草稿'}));
    await waitFor(()=>expect(save).toHaveBeenCalledWith(expect.objectContaining({shots:[expect.objectContaining({shotPlan:{version:1}})]})));
  });
  it('参考适配展示取舍与部分证据状态，编辑后保留完整适配数据', async () => {
    const save = vi.fn();
    const referenceAdaptation = { version: 1, evidence: { status: 'partial', limitations: ['只取得部分画面'] }, mechanisms: [{ id: 'm1', function: '局部揭示' }],
      selected: { angle: '杯盖悬念', whyItFitsProduct: '用结构展示承接悬念', mappings: [{ mechanismId: 'm1', decision: 'replace', reason: '替换成当前商品', expression: '先杯盖后杯身' }] },
      timelineTrace: [{ beatId: 'b1', mechanismIds: ['m1'] }], review: { checks: [{ dimension: 'progression', passed: false, reason: '整体揭示还可加强' }] } };
    render(<FissionTasks {...base} storyboardDetail={{ title: '杯子', shots: [], referenceAdaptation }} onStoryboardSave={save} />);
    const result = screen.getByLabelText('参考适配结果');
    expect(result).toHaveTextContent('部分证据');
    expect(result).toHaveTextContent('局部揭示 · 替换');
    expect(result).toHaveTextContent('先杯盖后杯身');
    expect(result).toHaveTextContent('整体揭示还可加强');
    fireEvent.click(screen.getByRole('button', { name: '编辑脚本' }));
    expect(screen.queryByLabelText('参考适配结果')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ referenceAdaptation })));
  });
  it('缺失的非关键衔接字段可以留空编辑，不丢失已有字段',async()=>{
    const save=vi.fn();const contract={id:'boundary',incomingState:{product:{usageState:'已打开'}}};
    render(<FissionTasks {...base} onStoryboardSave={save} storyboardDetail={{title:'杯盖',shots:[],continuityContracts:[contract]}}/>);
    fireEvent.click(screen.getByRole('button',{name:'编辑脚本'}));
    expect(screen.getByLabelText('前段结束动作状态')).toHaveValue('');
    fireEvent.change(screen.getByLabelText('前段结束动作状态'),{target:{value:'已合上'}});
    fireEvent.click(screen.getByRole('button',{name:'保存草稿'}));
    await waitFor(()=>expect(save).toHaveBeenCalledWith(expect.objectContaining({continuityContracts:[expect.objectContaining({id:'boundary',outgoingState:{actionPhase:'已合上'},incomingState:contract.incomingState})]})));
  });
  it('旧版脚本可以编辑具体节拍并连同原始时间线字段一起保存',async()=>{
    const save=vi.fn();
    const timeline={id:'timeline',beats:[{id:'b1',range:{startSeconds:0,endSeconds:3},visual:'打开杯盖',action:'打开杯盖',openingState:'闭合',endingState:'打开',camera:{framing:'medium',movement:'track',speed:'fast',target:'杯盖'}}]};
    render(<FissionTasks {...base} onStoryboardSave={save} storyboardDetail={{title:'杯盖',storyTimeline:timeline,shots:[{durationSeconds:3,visual:'打开杯盖',voiceover:'看看杯盖'}]}}/>);
    fireEvent.click(screen.getByRole('button',{name:'编辑脚本'}));
    fireEvent.change(screen.getByLabelText('节拍动作'),{target:{value:'合上杯盖'}});
    fireEvent.change(screen.getByLabelText('节拍结束状态'),{target:{value:'闭合'}});
    fireEvent.change(screen.getByLabelText('节拍景别'),{target:{value:'close-up'}});
    fireEvent.click(screen.getByRole('button',{name:'保存草稿'}));
    await waitFor(()=>expect(save).toHaveBeenCalledWith(expect.objectContaining({storyTimeline:expect.objectContaining({id:'timeline',beats:[expect.objectContaining({action:'合上杯盖',endingState:'闭合',camera:expect.objectContaining({framing:'close-up'})})]})})));
  });
  it('一般卖点只展示非阻断提醒，不禁用确认，不触发失败提示，编辑时隐藏旧审核',()=>{
    const notify=vi.fn(),confirm=vi.fn();
    const props={...base,targetCount:2,operatorMode:true,onNotify:notify,onStoryboardConfirm:confirm,onStoryboardSave:vi.fn(),
      storyboardDetail:{variants:[{title:'保暖穿搭',shots:[],claimWarnings:['不可信的旧提醒']},{title:'日常穿搭',shots:[]}]},
      storyboardWarnings:[{variantIndex:0,message:'第1镜头口播“保暖”缺少资料，可补充商品说明核实'},{variantIndex:1,message:'第1镜头口播“透气”待核实'}]};
    const view=render(<FissionTasks {...props}/>);
    expect(screen.getByLabelText('营销表达提醒')).toHaveTextContent('不影响确认');
    expect(screen.getByLabelText('营销表达提醒')).toHaveTextContent('“保暖”');
    expect(screen.getByLabelText('营销表达提醒')).not.toHaveTextContent('“透气”');
    expect(screen.queryByText('不可信的旧提醒')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button',{name:'确认分镜'})).toBeEnabled();
    fireEvent.click(screen.getByRole('button',{name:'确认分镜'}));expect(confirm).toHaveBeenCalledOnce();
    expect(notify).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('tab',{name:'脚本 2'}));
    expect(screen.getByLabelText('营销表达提醒')).toHaveTextContent('“透气”');
    fireEvent.click(screen.getByRole('button',{name:'编辑脚本'}));
    expect(screen.queryByLabelText('营销表达提醒')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'取消编辑'}));
    expect(screen.getByLabelText('营销表达提醒')).toBeInTheDocument();
    view.rerender(<FissionTasks {...props} storyboardWarnings={[]}/>);
    expect(screen.queryByLabelText('营销表达提醒')).not.toBeInTheDocument();
  });
  it('审核等待、拒绝和重试在确认按钮旁展示，不再停留在待确认状态',()=>{
    const props={...base,operatorMode:true,targetCount:1,onStoryboardConfirm:vi.fn(),onStoryboardSave:vi.fn()};
    const view=render(<FissionTasks {...props} storyboardConfirming/>);
    const button=screen.getByRole('button',{name:'审核确认中…'});
    expect(button).toBeDisabled();expect(button).toHaveAttribute('aria-busy','true');
    expect(button.querySelector('.storyboard-saving-icon')).not.toBeNull();
    expect(screen.getByLabelText('分镜确认状态')).toHaveTextContent('正在审核并确认分镜');
    expect(screen.getByRole('button',{name:'编辑脚本'})).toBeDisabled();
    view.rerender(<FissionTasks {...props} confirmationError="成稿事实检查未通过：缺少防寒效果依据"/>);
    expect(screen.getByRole('alert',{name:'分镜确认失败原因'})).toHaveTextContent('缺少防寒效果依据');
    expect(screen.getByRole('button',{name:'重试确认分镜'})).toBeEnabled();
    fireEvent.click(screen.getByRole('button',{name:'重试确认分镜'}));
    expect(props.onStoryboardConfirm).toHaveBeenCalledOnce();
  });
  it('确认成功后将已保存待确认同步为已保存已确认',async()=>{
    const props={...base,operatorMode:true,targetCount:1,onStoryboardConfirm:vi.fn(),onStoryboardSave:vi.fn()};
    const view=render(<FissionTasks {...props}/>);
    fireEvent.click(screen.getByRole('button',{name:'编辑脚本'}));fireEvent.click(screen.getByRole('button',{name:'保存草稿'}));
    await screen.findByText('已保存 · 待确认');
    view.rerender(<FissionTasks {...props} storyboardConfirmed/>);
    expect(screen.queryByText('已保存 · 待确认')).not.toBeInTheDocument();
    expect(screen.getByText('已保存 · 已确认')).toBeInTheDocument();
    expect(screen.getByRole('button',{name:'该条分镜已确认'})).toBeDisabled();
  });
  it('提供分镜编辑、保存和确认入口，保存后回传修改内容', async () => {
    const onSave = vi.fn();
    const onConfirm = vi.fn();
    render(<FissionTasks {...base} storyboardDetail={{ title: '待确认脚本', shots: [{ durationSeconds: 5, visual: '原画面', videoPrompt: '旧提示词禁止模特', voiceover: '原口播' }] }} onStoryboardSave={onSave} onStoryboardConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole('button', { name: '编辑脚本' }));
    fireEvent.change(screen.getByLabelText('画面'), { target: { value: '修改后的画面' } });
    fireEvent.change(screen.getByLabelText('口播'), { target: { value: '修改后的口播' } });
    fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ shots: [expect.objectContaining({ visual: '修改后的画面', videoPrompt: '修改后的画面', voiceover: '修改后的口播' })] }));
    await waitFor(()=>expect(screen.queryByTestId('content.storyboard.edit-panel')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '确认分镜' }));
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it('各版本统一表展示分析、画面、口播、字幕和对应 Tips', () => {
    const variant = (i: number) => ({ title: `标题${i}`, logicSteps: [{ title: '钩子', description: '问题引入' }], productionTips: [{ category: '剪辑', title: `建议${i}`, detail: '动作结束后切镜' }], shots: [{ durationSeconds: 5, visual: `画面${i}`, voiceover: `口播${i}`, analysis: `分析${i}`, subtitle: '500ml', camera: '近景推近' }, { durationSeconds: 5, visual: '第二镜头', voiceover: '第二段' }] });
    render(<FissionTasks {...base} storyboardDetail={{ variants: [variant(1), variant(2)] }} />);
    const table = screen.getByRole('region', { name: '仿写脚本统一分镜表' });
    for (const text of ['分析1', '画面1', '口播1', '500ml', '近景推近', '00:05.0 - 00:10.0']) expect(table).toHaveTextContent(text);
    expect(screen.getByText('建议1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: '脚本 2' }));
    expect(table).toHaveTextContent('分析2');
    expect(screen.queryByText('建议1')).not.toBeInTheDocument();
    expect(screen.getByText('建议2')).toBeInTheDocument();
  });
  it('自定义七版及超过二十版，保留分镜并与裂变配置双向同步', () => {
    function Harness() {
      const [count, setCount] = useState(2);
      return <>
        <FissionTasks {...base} targetCount={count} onCountChange={setCount} />
        <FissionConfig aiOriginal count={count} advanced={false} onCount={setCount} onAdvanced={vi.fn()} onStart={vi.fn()} running={false} disabled={false} onRetry={vi.fn()} />
      </>;
    }
    render(<Harness />);
    const input = screen.getByRole('spinbutton', { name: '裂变数量' });
    expect(input).toHaveValue(2);
    fireEvent.change(input, { target: { value: '7' } });
    expect(screen.getByTestId('content.storyboard.generate')).toHaveTextContent('还差 6 版');
    expect(screen.getByLabelText('增加裂变数量')).toBeEnabled();
    expect(screen.getByRole('spinbutton', { name: '裂变配置数量' })).toHaveValue(7);
    expect(screen.getByTestId('content.storyboard.detail')).toHaveTextContent('已保存的脚本');
    fireEvent.click(screen.getByLabelText('减少裂变数量'));
    expect(input).toHaveValue(6);
    fireEvent.change(screen.getByRole('spinbutton', { name: '裂变配置数量' }), { target: { value: '21' } });
    expect(input).toHaveValue(21);
    fireEvent.click(screen.getByLabelText('增加裂变数量'));
    expect(input).toHaveValue(22);
    expect(screen.getByTestId('content.storyboard.generate')).toHaveTextContent('还差 21 版');
  });

  it.each([{ disabled: true }, { storyboardLoading: true }])('处理中锁定数量 %j', busy => {
    render(<FissionTasks {...base} {...busy} />);
    expect(screen.getByRole('spinbutton', { name: '裂变数量' })).toBeDisabled();
  });

  it('尚未生成分镜时也能选择数量', () => {
    const onCountChange = vi.fn();
    render(<FissionTasks {...base} storyboard={false} storyboardDetail={null} onCountChange={onCountChange} />);
    fireEvent.change(screen.getByRole('spinbutton', { name: '裂变数量' }), { target: { value: '3' } });
    expect(onCountChange).toHaveBeenCalledWith(3);
  });

  it('只保留分镜阶段，错误信息仍在分镜区展示', () => {
    render(<FissionTasks {...base} error="分镜生成失败，请重试" />);
    expect(screen.queryByTestId('content.video.generate')).not.toBeInTheDocument();
    expect(screen.queryByText('生成新视频')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('分镜生成失败，请重试');
  });

  it.each(['', '0', '-1', '1.5', '9007199254740992'])('编辑无效数量 %s 时不提交，失焦恢复已保存数量', value => {
    const onCountChange = vi.fn();
    render(<FissionTasks {...base} onCountChange={onCountChange} />);
    const input = screen.getByRole('spinbutton', { name: '裂变数量' });
    fireEvent.change(input, { target: { value } });
    expect(onCountChange).not.toHaveBeenCalled();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    fireEvent.blur(input);
    expect(input).toHaveValue(2);
  });
});

const readingValidation = (count=1):StoryboardValidation => ({constraints:Array.from({length:count},(_,variantIndex)=>({variantIndex,shotIndex:0,durationSeconds:5,policyVersion:'adaptation-v1',fields:([
  {field:'voiceover',unit:'characters',counting:'codepoints-no-whitespace',limit:25,recommended:20},
  {field:'subtitle',unit:'characters',counting:'codepoints-no-whitespace',limit:25,recommended:20},
] as const).map(field=>({...field}))})),issues:[]});

describe('分镜草稿即时反馈',()=>{
  const detail={title:'测试脚本',shots:[{durationSeconds:5,voiceover:'字'.repeat(30),subtitle:'字'.repeat(30)}]};
  it('输入即显示口播与字幕各自的预算，不截断文字；保存超限草稿后保留编辑并说明待调整',async()=>{
    const save=vi.fn().mockResolvedValue(undefined),notify=vi.fn(),dirty=vi.fn();
    render(<FissionTasks storyboard operatorMode storyboardDetail={detail} validation={readingValidation()} onStoryboard={vi.fn()} onStoryboardSave={save} onStoryboardConfirm={vi.fn()} onNotify={notify} onDirtyChange={dirty}/>);
    fireEvent.click(screen.getByRole('button',{name:'编辑脚本'}));
    const panel=screen.getByTestId('content.storyboard.edit-panel');
    expect(within(panel).getAllByText('30 / 25 字')).toHaveLength(2);
    expect(screen.getByLabelText('口播')).toHaveAttribute('aria-invalid','true');
    expect(screen.getByLabelText('字幕/花字')).toHaveAttribute('aria-invalid','true');
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'保存草稿'}));
    await waitFor(()=>expect(notify).toHaveBeenCalledWith('草稿已保存，2 处内容待调整'));
    expect(panel).toBeInTheDocument();expect(dirty).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole('button',{name:'结束编辑'})).toBeEnabled();
    expect(screen.getByText('已保存 · 待调整')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('口播'),{target:{value:'较短口播'}});
    expect(screen.getByLabelText('口播')).toHaveAttribute('aria-invalid','false');
    expect(screen.getByLabelText('字幕/花字')).toHaveValue('字'.repeat(30));
    expect(screen.getByRole('button',{name:'确认分镜'})).toBeDisabled();
    fireEvent.change(screen.getByLabelText('字幕/花字'),{target:{value:'较短字幕'}});
    expect(screen.queryByLabelText('分镜待调整内容')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'保存草稿'}));
    await waitFor(()=>expect(screen.queryByTestId('content.storyboard.edit-panel')).not.toBeInTheDocument());
    expect(notify).toHaveBeenLastCalledWith('草稿已保存');
  });
  it('等待持久化完成才关闭编辑，保存时锁定输入并防止重复提交',async()=>{
    let resolve!:()=>void;
    const save=vi.fn(()=>new Promise<void>(done=>{resolve=done;}));
    render(<FissionTasks {...base} onStoryboardSave={save}/>);
    fireEvent.click(screen.getByRole('button',{name:'编辑脚本'}));
    fireEvent.change(screen.getByLabelText('脚本标题'),{target:{value:'尚在保存的标题'}});
    fireEvent.click(screen.getByRole('button',{name:'保存草稿'}));
    expect(screen.getByRole('button',{name:'保存中…'})).toBeDisabled();
    expect(screen.getByLabelText('脚本标题')).toBeDisabled();
    expect(screen.getByTestId('content.storyboard.edit-panel')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'保存中…'}));expect(save).toHaveBeenCalledOnce();
    await act(async()=>resolve());
    expect(screen.queryByTestId('content.storyboard.edit-panel')).not.toBeInTheDocument();
  });
  it.each([
    [new BillingRequestError('UNAUTHENTICATED',401),'登录已过期'],
    [new BillingRequestError('FORBIDDEN',403),'没有执行此操作的权限'],
    [new BillingRequestError('冲突',409,'FISSION_DRAFT_CONFLICT'),'该脚本已被其他页面更新'],
    [new BillingRequestError('请求超时，请重试',undefined,'REQUEST_TIMEOUT'),'请求超时'],
    [new BillingRequestError('数据库私密堆栈',500,'INTERNAL_ERROR','request-123'),'问题编号：request-123'],
    [new Error('第 1 个镜头的时长无效'),'第 1 个镜头的时长无效'],
  ])('失败保留编辑内容并展示原因，支持重试：%s',async(cause,expected)=>{
    const save=vi.fn().mockRejectedValueOnce(cause).mockResolvedValue(undefined),notify=vi.fn();
    render(<FissionTasks {...base} onStoryboardSave={save} onNotify={notify}/>);
    fireEvent.click(screen.getByRole('button',{name:'编辑脚本'}));
    fireEvent.change(screen.getByLabelText('脚本标题'),{target:{value:'不能丢失的编辑'}});
    fireEvent.click(screen.getByRole('button',{name:'保存草稿'}));
    expect(await screen.findByRole('alert')).toHaveTextContent(expected);
    expect(screen.getByLabelText('脚本标题')).toHaveValue('不能丢失的编辑');
    expect(screen.queryByText('已保存 · 待确认')).not.toBeInTheDocument();
    expect(notify).toHaveBeenCalledWith(expect.stringContaining(expected));
    expect(screen.getByRole('alert')).not.toHaveTextContent('数据库私密堆栈');
    fireEvent.click(screen.getByRole('button',{name:'重试保存'}));
    await waitFor(()=>expect(screen.queryByTestId('content.storyboard.edit-panel')).not.toBeInTheDocument());
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({title:'不能丢失的编辑'}));
  });
  it('检查所有版本，点击问题定位到对应版本的输入框',()=>{
    const valid={...detail,shots:[{durationSeconds:5,voiceover:'短口播',subtitle:'短字幕'}]};
    render(<FissionTasks storyboard operatorMode targetCount={2} storyboardDetail={{variants:[valid,detail]}} validation={readingValidation(2)} onStoryboard={vi.fn()} onStoryboardSave={vi.fn()} onStoryboardConfirm={vi.fn()}/>);
    expect(screen.getByRole('tab',{name:'脚本 2 2 处待调整'})).toBeInTheDocument();
    const list=screen.getByLabelText('分镜待调整内容');
    fireEvent.click(within(list).getAllByRole('button',{name:'查看问题'})[1]);
    expect(screen.getByRole('tab',{name:'脚本 2 2 处待调整'})).toHaveAttribute('aria-selected','true');
    expect(screen.getByLabelText('字幕/花字')).toHaveFocus();
    expect(screen.getByLabelText('字幕/花字')).toHaveValue('字'.repeat(30));
  });
  it('后端返回其他校验问题时不把已落库草稿误报为保存失败',async()=>{
    const save=vi.fn().mockResolvedValue({readiness:'商品资料已变化，请重新创作脚本'}),notify=vi.fn();
    render(<FissionTasks {...base} onStoryboardSave={save} onNotify={notify}/>);
    fireEvent.click(screen.getByRole('button',{name:'编辑脚本'}));fireEvent.click(screen.getByRole('button',{name:'保存草稿'}));
    await waitFor(()=>expect(notify).toHaveBeenCalledWith('草稿已保存，待调整：商品资料已变化，请重新创作脚本'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByTestId('content.storyboard.edit-panel')).toBeInTheDocument();
  });
});
