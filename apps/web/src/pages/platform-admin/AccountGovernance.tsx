import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw, Check, UserRoundCog } from 'lucide-react';
import { enterpriseRequest } from '../../services/enterprise-api';
import { useAccountFeedback } from '../../components/useAccountFeedback';
import { AccountActionDialog } from '../../components/AccountActionDialog';
import { AccountClosureProgress, notificationLabels, type ClosureProgress } from '../../components/AccountClosureProgress';
import '../enterprise/account.css';

type Job={id:string;kind:string;last_error:string;revision:number;notificationState:string;messageId:string;canResend:boolean};
type Review={id:string;userId:string;scope:string;revision:number;status?:string;outcome?:string;evidenceRef?:string};
type Governance={cases:Array<{id:string;kind:string;displayName:string;enterpriseName:string|null;reason:string}>;jobs:Job[];reviews:Review[];closures:ClosureProgress[]};
const reviewLabels:Record<string,string>={historical_logs:'历史共享日志',external_records:'第三方及外部记录',backups:'备份保留范围',legacy_identity:'旧账号在线身份副本'};
export function AccountGovernance(){
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[selected,setSelected]=useState<string|null>(null),[resolution,setResolution]=useState('');
  const [handover,setHandover]=useState(false),[target,setTarget]=useState(''),[password,setPassword]=useState('');
  const [review,setReview]=useState<Review|null>(null),[notice,setNotice]=useState<Job|null>(null),[evidence,setEvidence]=useState(''),[outcome,setOutcome]=useState('retained'),[decision,setDecision]=useState('submitted');
  const {notify,toast}=useAccountFeedback();
  const data=useQuery({queryKey:['account-governance'],queryFn:()=>enterpriseRequest<Governance>('platform/account-governance'),refetchInterval:30000});
  useEffect(()=>{if(data.error)notify(data.error.message,true);},[data.error,notify]);
  async function execute(path:string,payload:unknown){
    setBusy(true);setError('');
    try{await enterpriseRequest(path,payload);notify('处理已保存');setSelected(null);setReview(null);setNotice(null);setResolution('');await data.refetch();}
    catch(cause){const text=cause instanceof Error?cause.message:'处理失败';setError(text);notify(text,true);}
    finally{setBusy(false);}
  }
  return <section className="platform-admin-section"><header className="platform-admin-section-heading"><h3>账号治理</h3><div className="account-lifecycle-actions"><button className="btn outline" onClick={()=>{setHandover(true);setError('');setPassword('');}}><UserRoundCog size={15}/>移交平台职责</button><button className="btn ghost" title="刷新账号治理" aria-label="刷新账号治理" disabled={data.isFetching} onClick={()=>void data.refetch().then(result=>{if(result.error)notify(result.error.message,true);})}><RefreshCw size={15}/></button></div></header>
    {data.isPending&&<p role="status">正在加载治理记录</p>}{data.error&&<p role="alert">{data.error.message}</p>}
    {data.data&&!data.data.cases.length&&!data.data.jobs.length&&!data.data.reviews?.length&&!data.data.closures?.length&&<p>暂无待处理记录</p>}
    {!!data.data?.closures?.length&&<h4>注销处理进度</h4>}
    {data.data?.closures?.map(item=><div key={item.id} className="account-closure-entry"><strong>申请 {item.id}</strong><AccountClosureProgress progress={item}/></div>)}
    {!!data.data?.reviews?.length&&<h4>人工资料核验</h4>}
    {data.data?.reviews?.map(item=><div key={item.id} className="account-governance-row"><div><strong>{reviewLabels[item.scope]??item.scope}</strong><p>账号 {item.userId}</p><span>{item.status==='resolved'?item.outcome==='retained'?'按独立策略保留':item.outcome==='cleaned'?'已核验并清理':'核验后无对应记录':'待核验'}</span>{item.evidenceRef&&<p>工单 {item.evidenceRef}</p>}</div>{item.status!=='resolved'&&<button className="btn outline" disabled={busy} onClick={()=>{setReview(item);setEvidence('');setOutcome('retained');setError('');}}><Check size={15}/>登记资料核验</button>}</div>)}
    {data.data?.cases.map(item=><div key={item.id} className="account-governance-row"><div><strong>{item.kind==='enterprise_takeover'?'企业待接管':item.kind==='leave_assistance'?'退出协助':'注销协助'} · {item.enterpriseName??item.displayName}</strong><p>{item.reason}</p></div><button className="btn outline" disabled={busy} onClick={()=>{setSelected(item.id);setResolution('');setError('');}}><Check size={15}/>记录处理结果</button></div>)}
    {data.data?.jobs.map(item=><div key={item.id} className="account-governance-row"><div><strong>{item.kind==='closure'?'注销清理失败':item.kind==='notification'?notificationLabels[item.notificationState]??'账号通知待处理':'任务清理失败'}</strong><p>{item.last_error}</p>{item.kind==='notification'&&<code>{item.messageId}</code>}</div>{item.kind==='notification'&&item.notificationState==='unknown'?<button className="btn outline" disabled={busy} onClick={()=>{setNotice(item);setEvidence('');setDecision('submitted');setError('');}}><Check size={15}/>核验通知结果</button>:item.kind==='notification'&&(item.notificationState==='submitting'||!item.canResend)?<span>{item.notificationState==='submitting'?'等待提交结果':'不可重发'}</span>:<button className="btn outline" disabled={busy} onClick={()=>void execute('platform/account-lifecycle-jobs/'+item.id+'/retry',{revision:item.revision})}><RefreshCw size={15}/>重试后台处理</button>}</div>)}
    {error&&<p role="alert">{error}</p>}{!selected&&!handover&&!review&&!notice&&toast}
    {(review||notice)&&<AccountActionDialog title={review?'登记资料核验':'核验通知结果'} busy={busy} onClose={()=>{setReview(null);setNotice(null);}}><form className="enterprise-form" onSubmit={event=>{event.preventDefault();if(review)void execute('platform/account-cleanup-reviews/'+review.id+'/resolve',{revision:review.revision,outcome,evidenceRef:evidence});else if(notice)void execute('platform/account-lifecycle-jobs/'+notice.id+'/reconcile',{revision:notice.revision,decision,evidenceRef:evidence});}}>
      {review?<label>核验结果<select value={outcome} onChange={event=>setOutcome(event.target.value)}><option value="retained">按独立策略保留</option><option value="cleaned">已核验并清理</option><option value="no_records">核验后无对应记录</option></select></label>:<><code>{notice?.messageId}</code><label>邮件服务核验结果<select value={decision} onChange={event=>setDecision(event.target.value)}><option value="submitted">已确认 SMTP 接受</option><option value="not_submitted">已确认未提交</option></select></label></>}
      <label>核验工单编号<input value={evidence} onChange={event=>setEvidence(event.target.value)} required pattern="[A-Za-z0-9][A-Za-z0-9_\x2F\x2D]{2,79}" maxLength={80}/></label>
      {error&&<p role="alert">{error}</p>}{toast}<button className="btn primary" disabled={busy||!/^[A-Za-z0-9][A-Za-z0-9_/-]{2,79}$/.test(evidence)}>保存核验结果</button>
    </form></AccountActionDialog>}
    {selected&&<AccountActionDialog title="记录处理结果" busy={busy} onClose={()=>setSelected(null)}><form className="enterprise-form" onSubmit={event=>{event.preventDefault();void execute('platform/account-governance/'+selected+'/resolve',{resolution});}}><label>处理说明<textarea value={resolution} onChange={event=>setResolution(event.target.value)} required maxLength={500}/></label>{error&&<p role="alert">{error}</p>}{error&&toast}<button className="btn primary" disabled={busy||!resolution.trim()}>保存结果</button></form></AccountActionDialog>}
    {handover&&<AccountActionDialog title="移交平台职责" busy={busy} onClose={()=>setHandover(false)}><p>接任者须为正常的无企业账号或已有平台管理员。确认后当前账号移除平台管理员身份并退出登录。企业及订阅职责需另行交接。</p><form className="enterprise-form" onSubmit={event=>{event.preventDefault();setBusy(true);setError('');void enterpriseRequest('platform/platform-role/handover',{email:target.trim(),currentPassword:password}).then(()=>window.location.replace('/')).catch(cause=>{setError(cause.message);notify(cause.message,true);}).finally(()=>setBusy(false));}}><label>接任账号邮箱<input type="email" value={target} onChange={event=>setTarget(event.target.value)} required/></label><label>当前密码<input type="password" value={password} onChange={event=>setPassword(event.target.value)} autoComplete="current-password" required maxLength={1024}/></label>{error&&<p role="alert">{error}</p>}{error&&toast}<button className="btn outline account-danger" disabled={busy}>确认移交并退出登录</button></form></AccountActionDialog>}
  </section>;
}
