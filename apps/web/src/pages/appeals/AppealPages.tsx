import {useRef,useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {Link,useParams} from 'react-router-dom';
import {RefreshCw,Send} from 'lucide-react';
import {appealsApi,appealStatuses,appealCategories,type AppealDetail} from '../../services/appeals-api';
import {useAuthSession} from '../../features/auth/auth-session';
import {apiBaseUrl} from '../../services/api-config';
import './appeals.css';
import {AppealScreenshot} from './AppealScreenshot';
const time=(value:string)=>new Date(value).toLocaleString('zh-CN');
export function AppealsPage({admin=false}:{admin?:boolean}){
  const {session}=useAuthSession(),[status,setStatus]=useState(''),[category,setCategory]=useState(''),[page,setPage]=useState(1),[errorCode,setErrorCode]=useState(''),[assigneeId,setAssigneeId]=useState(''),[from,setFrom]=useState('');
  const query=useQuery({queryKey:['appeals',session?.id,admin,status,category,page,errorCode,assigneeId,from],queryFn:()=>appealsApi.list(admin,{status,category,page,...(admin?{errorCode,assigneeId,from:from?new Date(from).toISOString():''}:{})}),refetchInterval:15000});
  return <div className="appeal-page appeal-list-page">
    <div className="appeal-filters"><label>状态<select value={status} onChange={e=>{setStatus(e.target.value);setPage(1);}}><option value="">全部状态</option>{Object.entries(appealStatuses).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
      <label>问题类型<select value={category} onChange={e=>{setCategory(e.target.value);setPage(1);}}><option value="">全部类型</option>{Object.entries(appealCategories).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
      {admin&&<><label>错误码<input value={errorCode} onChange={e=>{setErrorCode(e.target.value);setPage(1);}}/></label><label>负责人<select value={assigneeId} onChange={e=>{setAssigneeId(e.target.value);setPage(1);}}><option value="">全部负责人</option><option value={session?.id}>我负责的</option></select></label><label>起始日期<input type="date" value={from} onChange={e=>{setFrom(e.target.value);setPage(1);}}/></label></>}
      <button type="button" className="btn outline icon" aria-label="刷新申诉" onClick={()=>void query.refetch()}><RefreshCw size={16}/></button>
      <Link className="btn outline small appeal-list-messages-link" to="/messages">消息中心</Link>
    </div>
    {admin&&<GenerationAnomalies/>}
    {query.isPending&&<p role="status">正在读取申诉…</p>}{query.isError&&<p role="alert">{query.error.message}</p>}
    {query.data&&<><div className="table-panel"><table><thead><tr><th>任务</th><th>问题</th><th>状态</th><th>更新时间</th><th>操作</th></tr></thead><tbody>{query.data.items.map(item=><tr key={item.id}><td className="appeal-id">{item.taskId}</td><td>{appealCategories[item.category]}</td><td>{appealStatuses[item.status]}</td><td>{time(item.updatedAt)}</td><td><Link to={(admin?'/admin/appeals/':'/appeals/')+item.id}>查看详情</Link></td></tr>)}
      {!query.data.items.length&&<tr><td className="appeal-list-empty" colSpan={5}>暂无申诉</td></tr>}
      </tbody></table></div><footer><button className="btn outline small" disabled={page===1} onClick={()=>setPage(p=>p-1)}>上一页</button><span>第 {page} 页 · 共 {query.data.total} 条</span><button className="btn outline small" disabled={page*20>=query.data.total} onClick={()=>setPage(p=>p+1)}>下一页</button></footer></>}
  </div>;
}
function GenerationAnomalies(){
  const {session}=useAuthSession();
  const query=useQuery({queryKey:['generation-anomalies',session?.id],queryFn:appealsApi.anomalies,refetchInterval:30000});
  const labels:Record<string,string>={'failed-with-charge':'失败任务存在已核实消费','partial-stalled':'部分镜头已保存，长期无成片','possible-duplicate-charge':'同一上游任务疑似多笔消费'};
  return <details><summary>自动发现的异常记录（{query.data?.items.length??0}）</summary>{query.isError&&<p role="alert">异常队列读取失败</p>}{query.data?.items.map(item=><p key={item.id}>{labels[item.reason]} · <span className="appeal-id">{item.taskId}</span> · {time(item.detectedAt)} {item.appealId?<Link to={'/admin/appeals/'+item.appealId}>查看关联申诉</Link>:<span>尚无用户申诉</span>}</p>)}</details>;
}
export function AppealDetailPage({admin=false}:{admin?:boolean}){
  const {id=''}=useParams(),{session}=useAuthSession(),client=useQueryClient();
  const key=['appeal',session?.id,session?.workspaceId,admin,id];
  const query=useQuery({queryKey:key,queryFn:()=>appealsApi.get(id,admin),refetchInterval:15000});
  const [action,setAction]=useState(admin?'reply':'supplement'),[message,setMessage]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const requestKey=useRef(crypto.randomUUID()),lock=useRef(false);
  const data=query.data;
  const refresh=async()=>{await client.invalidateQueries({queryKey:['appeal']});await client.invalidateQueries({queryKey:['appeals']});await client.invalidateQueries({queryKey:['notifications']});};
  async function send(){if(!data||lock.current)return;lock.current=true;setBusy(true);setError('');
    try{const next=await appealsApi.event(id,admin,{action:actions.includes(action)?action:actions[0],message:message.trim(),version:data.version,requestKey:requestKey.current});client.setQueryData(key,next);setMessage('');requestKey.current=crypto.randomUUID();await refresh();}
    catch(cause){setError(cause instanceof Error?cause.message:'操作失败');await query.refetch();}
    finally{lock.current=false;setBusy(false);}
  }
  const closed=data&&['resolved','rejected','withdrawn'].includes(data.status);
  const actions=admin?(closed?['internal']:['reply','processing','needs-info','awaiting-confirmation','rejected','internal','assign','refresh-evidence']):closed?(data?.status==='withdrawn'?[]:['reopen']):['supplement',...(data?.status==='awaiting-confirmation'?['confirm','reopen']:[]),'withdraw'];
  const labels:Record<string,string>={reply:'公开回复',processing:'受理 / 转处理中','needs-info':'要求补充材料','awaiting-confirmation':'提交结论待用户确认',rejected:'驳回',internal:'内部排查备注',assign:'分配给我','refresh-evidence':'刷新执行证据',supplement:'补充说明',confirm:'确认解决',reopen:'申请复核',withdraw:'撤回申诉'};
  return <div className="appeal-page"><header><h1>申诉详情</h1><Link to={admin?'/admin/appeals':'/appeals'}>返回列表</Link></header>
    {query.isPending&&<p role="status">正在读取工单…</p>}{query.isError&&<p role="alert">{query.error.message}</p>}
    {data&&<><section><dl className="appeal-facts"><dt>任务</dt><dd className="appeal-id">{data.taskId}</dd><dt>类型</dt><dd>{appealCategories[data.category]}</dd><dt>进度</dt><dd>{appealStatuses[data.status]}</dd><dt>费用核对</dt><dd>{data.usage.length?'已有人工核对记录':'待核对，不能据此判断是否扣费'}</dd><dt>问题说明</dt><dd>{data.description}</dd></dl>
      {data.taskLink&&<Link className="btn outline small" to={data.taskLink}>查看任务与继续生成</Link>}
      {!data.canAccessTask&&<p className="muted">当前没有原企业素材访问权限，工单记录与处理结论仍可查看。</p>}
    </section>
    <section><h2>处理时间线</h2><ol className="appeal-timeline">{data.events.map(item=><li key={item.id}><header><strong>{item.public?'公开记录':'内部备注'}</strong><time>{time(item.createdAt)}</time></header><p>{item.message}</p>{data.attachments.filter(a=>a.eventId===item.id).map(a=><a key={a.assetId} href={apiBaseUrl+'/api/v1/'+(admin?'platform/generation-appeals':'my/appeals')+'/'+data.id+'/attachments/'+a.assetId} target="_blank" rel="noreferrer">查看截图</a>)}</li>)}</ol></section>
    <section><h2>费用与处理记录</h2><p className="muted">当前为人工核对模式，登记不执行扣款或退款。退款处理中不代表已经到账。</p>{data.usage.map(u=><p key={u.id}>{({pending:'待核对','not-charged':'确认未扣费',charged:'确认已扣费'} as Record<string,string>)[u.status]} · {u.amount} {u.unit} · 核对时间 {time(u.verifiedAt)}</p>)}{data.adjustments.map(a=><p key={a.id}>{a.status==='completed'?'已核对退款成功':a.status==='pending'?'退款处理中':'费用处理异常'} · {a.amount} · {a.note}</p>)}</section>
    {admin&&data.evidence&&<section><h2>执行证据</h2><p>采集时间：{time(data.evidence.capturedAt)}</p><pre className="appeal-evidence">{JSON.stringify(data.evidence,null,2)}</pre>{data.evidenceHistory&&data.evidenceHistory.length>1&&<details><summary>历史证据快照（{data.evidenceHistory.length}）</summary>{data.evidenceHistory.map(snapshot=><details key={snapshot.id}><summary>{time(snapshot.createdAt)}</summary><pre className="appeal-evidence">{JSON.stringify(snapshot.evidence,null,2)}</pre></details>)}</details>}</section>}
    {actions.length>0&&<section><h2>{admin?'处理操作':'补充与确认'}</h2><form onSubmit={e=>{e.preventDefault();void send();}}><label>操作<select value={actions.includes(action)?action:actions[0]} onChange={e=>{setAction(e.target.value);requestKey.current=crypto.randomUUID();}}>{actions.map(a=><option key={a} value={a}>{labels[a]}</option>)}</select></label><label>{admin&&action==='internal'?'内部备注':'处理说明'}<textarea required minLength={2} maxLength={3000} rows={4} value={message} disabled={busy} onChange={e=>{setMessage(e.target.value);requestKey.current=crypto.randomUUID();}}/></label>{error&&<p role="alert">{error}</p>}<button className="btn primary" disabled={busy||message.trim().length<2}><Send size={16}/>{busy?'提交中…':'提交'}</button></form></section>}
    {!admin&&!closed&&data.canAccessTask&&<AppealScreenshot id={data.id} onSaved={refresh}/>}
    {admin&&data.canManageFinance&&!closed&&<AppealFinance data={data} onSaved={refresh}/>}
    </>}
  </div>;
}
function AppealFinance({data,onSaved}:{data:AppealDetail;onSaved:()=>Promise<void>}){
  const [kind,setKind]=useState('usage'),[busy,setBusy]=useState(false),[error,setError]=useState(''),[usageId,setUsageId]=useState(''),[status,setStatus]=useState('pending'),[existingId,setExistingId]=useState(''),[usageRecord,setUsageRecord]=useState('');
  const form=useRef<HTMLFormElement>(null),key=useRef(crypto.randomUUID()),lock=useRef(false);
  async function submit(){if(lock.current)return;lock.current=true;setBusy(true);setError('');const fields=Object.fromEntries(new FormData(form.current!).entries());
    try{const existing=data.adjustments.find(a=>a.id===existingId);const body={...fields,...(kind==='usage'&&usageRecord?{usageId:usageRecord}:{}),requestKey:existing?.requestKey??key.current,version:data.version,status,...(existing?{amount:existing.amount}:{})};if(kind==='usage')await appealsApi.usage(data.id,body);else await appealsApi.adjustment(data.id,{...body,usageId:existing?.usageId??usageId});form.current?.reset();setExistingId('');setUsageRecord('');key.current=crypto.randomUUID();await onSaved();}
    catch(cause){setError(cause instanceof Error?cause.message:'费用登记失败');}finally{lock.current=false;setBusy(false);}
  }
  return <section><h2>人工费用登记</h2><form ref={form} onSubmit={e=>{e.preventDefault();void submit();}} onChange={()=>{if(!busy)key.current=crypto.randomUUID();}}><fieldset disabled={busy}><legend>仅独立计费管理员可提交</legend><label>记录类型<select value={kind} onChange={e=>{setKind(e.target.value);setStatus('pending');setExistingId('');setUsageRecord('');}}><option value="usage">算力账本核对</option><option value="adjustment">退款处理凭据</option></select></label>
    {kind==='usage'&&<label>核对记录<select value={usageRecord} onChange={e=>{setUsageRecord(e.target.value);setStatus('charged');}}><option value="">新建账本核对</option>{data.usage.filter(u=>u.status==='pending').map(u=><option key={u.id} value={u.id}>更新待核对记录 · {u.amount} {u.unit}</option>)}</select></label>}
    {kind==='adjustment'&&<label>处理记录<select value={existingId} onChange={e=>{setExistingId(e.target.value);setStatus('completed');}}><option value="">新建退款记录</option>{data.adjustments.filter(a=>a.status==='pending').map(a=><option key={a.id} value={a.id}>更新待处理退款 · {a.amount}</option>)}</select></label>}
    {kind==='usage'?<><label>执行尝试标识<input key={usageRecord+'attemptKey'} defaultValue={data.usage.find(u=>u.id===usageRecord)?.attempt_key} name="attemptKey" required maxLength={200}/></label><label>算力账户标识<input key={usageRecord+'computeAccount'} defaultValue={data.usage.find(u=>u.id===usageRecord)?.compute_account} name="computeAccount" required maxLength={200}/></label><label>服务商任务号<input key={usageRecord+'providerJobId'} defaultValue={data.usage.find(u=>u.id===usageRecord)?.provider_job_id} name="providerJobId" required maxLength={200}/></label><label>算力流水号<input key={usageRecord+'ledgerId'} defaultValue={data.usage.find(u=>u.id===usageRecord)?.ledger_id} name="ledgerId" required maxLength={200}/></label><label>单位 / 币种<input key={usageRecord+'unit'} defaultValue={data.usage.find(u=>u.id===usageRecord)?.unit} name="unit" required maxLength={30}/></label><label>核对凭据编号<input key={usageRecord+'evidenceReference'} defaultValue={data.usage.find(u=>u.id===usageRecord)?.evidence_reference} name="evidenceReference" required maxLength={200}/></label></>:<><label>原消费<select required={!existingId} disabled={Boolean(existingId)} value={usageId} onChange={e=>setUsageId(e.target.value)}><option value="">选择已确认扣费</option>{data.usage.filter(u=>u.status==='charged').map(u=><option key={u.id} value={u.id}>{u.amount} {u.unit} · {u.id.slice(0,8)}</option>)}</select></label><label>退款成功回执编号<input name="externalReference" required={status==='completed'} maxLength={200}/></label><label>处理备注<textarea name="note" required minLength={5} maxLength={1000}/></label></>}
    <label>金额<input key={existingId+usageRecord} defaultValue={kind==='usage'?data.usage.find(u=>u.id===usageRecord)?.amount:data.adjustments.find(a=>a.id===existingId)?.amount} readOnly={Boolean(existingId)} name="amount" type="number" min={kind==='usage'?'0':'0.000001'} step="0.000001" required/></label><label>状态<select value={status} onChange={e=>setStatus(e.target.value)}>{(kind==='usage'?[['pending','待核对'],['not-charged','确认未扣费'],['charged','确认已扣费']]:[['pending','退款处理中'],['completed','已核对成功回执'],['failed','处理异常']]).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>{error&&<p role="alert">{error}</p>}<button className="btn outline">{busy?'登记中…':'登记人工凭据'}</button></fieldset></form></section>;
}

