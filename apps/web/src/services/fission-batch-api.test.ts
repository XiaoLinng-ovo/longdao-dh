import { beforeEach, describe, expect, it, vi } from 'vitest';
import { billingRequest } from './billing-api';
import { fissionBatchApi, type FissionBatchItem } from './fission-batch-api';
import { failureMessage } from '../app/failure-message';
import { defaultPersistedWorkflow } from '../app/types';

vi.mock('./billing-api',()=>({billingRequest:vi.fn()}));

const item:FissionBatchItem={id:'item',sourceVideoId:'source',productId:'product',position:0,count:1,revision:5,
  draft:{...defaultPersistedWorkflow.fission,storyboard:true},state:'storyboard',completed:0,readiness:'',storyboardToken:null,storyboardConfirmed:false,tasks:[]};

describe('分镜确认请求',()=>{
  beforeEach(()=>vi.resetAllMocks());
  it('新建仅提交本次输入，不携带旧任务、脚本或恢复标记',async()=>{
    await fissionBatchApi.create(['source'],'entry');
    expect(billingRequest).toHaveBeenCalledWith('fission-batches',{sourceIds:['source'],requestKey:'entry',recreationSessionId:undefined});
  });
  it('缺少确认凭据时透出实际校验原因，不发送会返回 400 的空值请求',async()=>{
    const reason='第 1 个镜头的口播有 30 字，超出阅读预算；5 秒最多 25 字，请精简口播或延长时长';
    await expect(fissionBatchApi.confirmStoryboard('batch',{...item,readiness:reason})).rejects.toThrow(reason);
    expect(billingRequest).not.toHaveBeenCalled();
    expect(failureMessage(new Error(reason),'批量裂变操作')).toBe('批量裂变操作失败：'+reason);
  });
  it('缺少具体原因时也不发送空值确认请求',async()=>{
    await expect(fissionBatchApi.confirmStoryboard('batch',item)).rejects.toThrow('分镜暂不可确认，请刷新后重试');
    expect(billingRequest).not.toHaveBeenCalled();
  });
  it('草稿仍可保存，由服务端返回校验状态，不把确认限制套用在草稿保存上',async()=>{
    const draft={storyboardOutput:{shots:[{voiceover:'待继续编辑的草稿'}]}};
    await fissionBatchApi.save('batch',item,draft);
    expect(billingRequest).toHaveBeenCalledWith('fission-batches/batch/items/item',{revision:5,draft,count:undefined},'PATCH',{timeoutMs:30000});
  });
  it('有效确认凭据按原流程提交',async()=>{
    const token='a'.repeat(64),result={id:'batch'};
    vi.mocked(billingRequest).mockResolvedValue(result);
    await expect(fissionBatchApi.confirmStoryboard('batch',{...item,storyboardToken:token})).resolves.toEqual(result);
    expect(billingRequest).toHaveBeenCalledWith('fission-batches/batch/confirm-storyboard',{itemId:item.id,token});
  });
});
