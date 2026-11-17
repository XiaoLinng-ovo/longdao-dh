import { describe, expect, it, vi } from 'vitest';
import { prepareWorkflowLeave, registerWorkflowLeaveGuard } from './workflow-leave-guard';

describe('workflow leave guard',()=>{
  it('awaits saves and unregisters unmounted workspaces',async()=>{
    const save=vi.fn(async()=>{}),remove=registerWorkflowLeaveGuard(save);
    try{await prepareWorkflowLeave();expect(save).toHaveBeenCalledOnce();}
    finally{remove();}
    await prepareWorkflowLeave();expect(save).toHaveBeenCalledOnce();
  });
  it('blocks navigation when saving fails',async()=>{
    const remove=registerWorkflowLeaveGuard(async()=>{throw new Error('save failed');});
    try{await expect(prepareWorkflowLeave()).rejects.toThrow('save failed');}
    finally{remove();}
  });
});
