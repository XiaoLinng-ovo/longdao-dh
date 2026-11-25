import { render,screen } from '@testing-library/react';
import { describe,it,expect } from 'vitest';
import { ShotRetrySummary } from './ShotRetrySummary';

describe('ShotRetrySummary',()=>{
  it('only promises no new model fees when the backend confirms local processing',()=>{
    const plan={reusableShots:1,regenerateShots:0,resumeShots:0,downloadShots:0,newShots:0,legacySnapshot:false,localProcessingOnly:true,shots:[]};
    const {rerender}=render(<ShotRetrySummary plans={[plan]}/>);
    expect(screen.getByRole('note')).toHaveTextContent('不新增模型生成费用');
    rerender(<ShotRetrySummary plans={[{...plan,localProcessingOnly:undefined}]}/>);
    expect(screen.queryByText(/不新增模型生成费用/)).not.toBeInTheDocument();
  });
  it('separates retained outputs, new generation and old charge disputes',()=>{
    render(<ShotRetrySummary plans={[{reusableShots:1,regenerateShots:1,resumeShots:0,downloadShots:0,newShots:0,legacySnapshot:false,shots:[
      {variantIndex:1,shotIndex:1,providerJobId:'first',action:'reuse'},
      {variantIndex:1,shotIndex:2,providerJobId:'failed',action:'regenerate',reason:'上游执行凭证未激活'},
    ]}]}/>);
    expect(screen.getByText(/保留 1 段，重新生成 1 段/)).toBeVisible();
    expect(screen.getByText(/片段 2：创建新任务重新生成/)).toHaveTextContent('上游执行凭证未激活');
    expect(screen.getByRole('note')).toHaveTextContent('可能再次产生算力费用');
    expect(screen.getByRole('note')).toHaveTextContent('原失败请求的退款单独核对');
  });
  it('download recovery does not imply another generation or display technical snapshot details',()=>{
    render(<ShotRetrySummary plans={[{reusableShots:1,regenerateShots:0,resumeShots:0,downloadShots:1,newShots:0,legacySnapshot:true,shots:[{variantIndex:1,shotIndex:2,providerJobId:'done',action:'download'}]}]}/>);
    expect(screen.getByText(/本次不重新生成已有片段/)).toBeVisible();
    expect(screen.queryByText(/无法保证与旧请求逐字节一致/)).not.toBeInTheDocument();
  });
});
