import {useEffect,useRef,useState} from 'react';
import {useNavigate} from 'react-router-dom';
import {MessageSquareWarning,X} from 'lucide-react';
import {appealsApi,appealCategories} from '../../services/appeals-api';
import {useOptionalAuthSession} from '../../features/auth/auth-session';
import {prepareWorkflowLeave} from '../../services/workflow-leave-guard';
import './appeals.css';
export function AppealEntry({taskId}:{taskId:string}){
  const auth=useOptionalAuthSession();
  return auth?.mode==='server'?<SessionAppealEntry taskId={taskId}/>:null;
}
function SessionAppealEntry({taskId}:{taskId:string}){
  const navigate=useNavigate(),dialog=useRef<HTMLDialogElement>(null);
  const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[category,setCategory]=useState('generation'),[description,setDescription]=useState('');
  const key=useRef(crypto.randomUUID()),lock=useRef(false);
  useEffect(()=>{if(!open)return;const previous=document.activeElement as HTMLElement|null;dialog.current?.showModal();return()=>{dialog.current?.close();previous?.focus();};},[open]);

  async function start(){
    if(lock.current)return;lock.current=true;setBusy(true);setError('');
    try{const existing=await appealsApi.list(false,{taskId});const active=existing.items.find(item=>!['resolved','rejected','withdrawn'].includes(item.status));
      if(active){await prepareWorkflowLeave();navigate('/appeals/'+active.id);}else setOpen(true);
    }catch(cause){setError(cause instanceof Error?cause.message:'申诉读取失败');}
    finally{lock.current=false;setBusy(false);}
  }
  async function submit(){
    if(lock.current)return;lock.current=true;setBusy(true);setError('');
    try{await prepareWorkflowLeave();const result=await appealsApi.create(taskId,category,description.trim(),key.current);setOpen(false);navigate('/appeals/'+result.id);}
    catch(cause){setError(cause instanceof Error?cause.message:'申诉提交失败');}finally{lock.current=false;setBusy(false);}
  }
  return <><button type="button" className="btn ghost small" disabled={busy} onClick={()=>void start()}><MessageSquareWarning size={15}/>申诉 / 查看进度</button>
    {!open&&error&&<span role="alert">{error}</span>}
    {open&&<dialog ref={dialog} className="appeal-dialog" aria-labelledby={'appeal-submit-'+taskId} onCancel={e=>{e.preventDefault();if(!busy)setOpen(false);}}>
      <header><h2 id={'appeal-submit-'+taskId}>任务异常申诉</h2><button type="button" className="btn outline icon" aria-label="关闭申诉" disabled={busy} onClick={()=>setOpen(false)}><X size={18}/></button></header>
      <form onSubmit={e=>{e.preventDefault();void submit();}}>
        <label>问题类型<select value={category} onChange={e=>{setCategory(e.target.value);key.current=crypto.randomUUID();}}>{Object.entries(appealCategories).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
        <label>问题说明<textarea required minLength={5} maxLength={3000} rows={5} value={description} onChange={e=>{setDescription(e.target.value);key.current=crypto.randomUUID();}}/></label>
        <p className="muted">提交不会停止或重试任务。费用以算力账本核对为准，申诉受理不代表退款批准。</p>
        {error&&<p role="alert">{error}</p>}
        <footer><button type="button" className="btn outline" disabled={busy} onClick={()=>setOpen(false)}>取消</button><button className="btn primary" disabled={busy||description.trim().length<5}>{busy?'提交中…':'提交申诉'}</button></footer>
      </form>
    </dialog>}
  </>;
}

