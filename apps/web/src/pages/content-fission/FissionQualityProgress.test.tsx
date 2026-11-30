import { render,screen } from '@testing-library/react';
import { describe,it,expect } from 'vitest';
import { FissionQualityProgress } from './FissionQualityProgress';
describe('解析与交付质量',()=>{
  it('旧任务没有质量状态时不冒充已通过',()=>{
    const {container}=render(<FissionQualityProgress tasks={[{id:'old',stage:'generate',variant:1,status:'succeeded',progress:100}]}/>);
    expect(container).toBeEmptyDOMElement();
  });
  it('区分音频、窗口、融合与候选复核结果，不把未知请求显示成失败重做',()=>{
    render(<FissionQualityProgress tasks={[
      {id:'ref',stage:'transcript',variant:0,status:'running',progress:60,audioChunks:{completed:4,total:4,completedSeconds:95.3,runId:'run'},visualWindows:{completed:2,total:4,runId:'run'},narrativeFusion:{completed:1,total:2,runId:'run'},referenceQuality:{policyVersion:1,status:'blocked',issues:['missing']}},
      {id:'output',stage:'generate',variant:1,status:'failed',progress:90,outputQuality:{policyVersion:1,candidates:2,qualified:1,insufficient:1,reviewCompleted:3,reviewMaxCalls:4,reviewUnknown:1}},
    ]}/>);
    expect(screen.getByText('4/4 段 · 已覆盖 95 秒')).toBeInTheDocument();
    expect(screen.getByText('历史参考不足，可重试继续创作')).toBeInTheDocument();
    expect(screen.getByText('2 条 · 质量通过 1 条')).toBeInTheDocument();
    expect(screen.getByText('1 条，候选已保留')).toBeInTheDocument();
    expect(screen.getByText('1 组，未重复请求')).toBeInTheDocument();
    expect(screen.getByText('3/4 组')).toBeInTheDocument();
  });
  it('参考有限时提示继续创作而不是停止生成',()=>{
    render(<FissionQualityProgress tasks={[{id:'partial',stage:'transcript',variant:0,status:'succeeded',progress:100,
      referenceQuality:{policyVersion:1,status:'warning',issues:['REFERENCE_AUDIO_INCOMPLETE'],generationAllowed:true}}]}/>);
    expect(screen.getByText('参考有限，结合商品资料继续创作')).toBeInTheDocument();
    expect(screen.queryByText(/已停止后续生成/)).not.toBeInTheDocument();
  });
});
