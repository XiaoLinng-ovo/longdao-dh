import { useFailureState } from '../../app/useFailureFeedback';
import { useEffect, useRef, useState } from 'react';
import { Copy } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { creationHistoryApi, creationPath } from '../../services/creation-history-api';
import type { ResourceItem } from '../../services/resource-center-api';
import { useRole } from '../../features/auth/useRole';
import { canManageResources } from './resource-permissions';
import { ResourceName } from './ResourceName';

export function ResourcePersonalTools({item}:{item:ResourceItem}) {
  const [busy,setBusy]=useState(false),[error,setError]=useFailureState('资源操作');
  const navigate=useNavigate(),{role}=useRole();
  const copyKey=useRef(crypto.randomUUID()),controller=useRef<AbortController|null>(null);
  useEffect(()=>()=>controller.current?.abort(),[]);
  const run=async(action:(signal:AbortSignal)=>Promise<void>)=>{
    if(controller.current)return;
    const abort=new AbortController();controller.current=abort;setBusy(true);setError('');
    try{await action(abort.signal);}catch(e){if(!abort.signal.aborted)setError(e);}
    finally{if(!abort.signal.aborted){controller.current=null;setBusy(false);}}
  };
  if(!canManageResources(role))return null;
  return <div className="rc-personal-tools">
    <ResourceName item={item} canRename variant="action" disabled={busy}/>
    {item.batchId&&<button className="btn outline small" disabled={busy} onClick={()=>void run(async signal=>{
      const batch=await creationHistoryApi.copy(item.batchId!,copyKey.current);signal.throwIfAborted();copyKey.current=crypto.randomUUID();
      navigate(creationPath(batch.id,batch.recreationSessionId?'recreation':'product'));
    })}><Copy size={16}/>复制参数新建</button>}
    {error&&<p role="alert" className="rc-error">{error}</p>}
  </div>;
}
