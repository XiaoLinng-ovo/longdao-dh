import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { Copy, MailPlus, Pause, Play, RefreshCw, Trash2, UserCog, X } from 'lucide-react';
import { EnterpriseAiForm } from './EnterpriseAiForm';
import { NativeVideoDiagnosticsPanel } from '../model-config/NativeVideoDiagnosticsPanel';
import { EnterpriseSettings, type EnterpriseInfo } from './EnterpriseSettings';
import { useAuthSession } from '../../features/auth/auth-session';
import { OperationProgress } from '../../components/OperationProgress';
import { enterpriseRequest as request, inviteUrl, invitationStatus, invitationStatusLabel, type EnterpriseAi, type Invitation, type Member } from '../../services/enterprise-api';
import { dateTime } from '../../services/billing-api';
import './enterprise.css';

export function InvitationLink({invitation}:{invitation:Invitation}) {
  const [copied,setCopied]=useState(''),[error,setError]=useState('');
  const url=inviteUrl(invitation),local=['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname);
  async function copy(value:string,label:string) {
    setError('');
    try {await navigator.clipboard.writeText(value);setCopied(label);}
    catch {setError('复制失败，请选中内容后手动复制');}
  }
  return <section className="enterprise-section enterprise-invite" aria-label="新建企业邀请">
    <p role="status">邀请已创建 · {invitation.email??'不限邮箱'} · {roleName(invitation.role)}</p>
    <div className="enterprise-invite-row"><input aria-label="企业邀请链接" value={url} readOnly/><button className="btn outline" type="button" onClick={()=>void copy(url,'link')}><Copy size={16}/>{copied==='link'?'已复制链接':'复制链接'}</button></div>
    <div className="enterprise-invite-row"><input aria-label="企业邀请码" value={invitation.code??''} readOnly/><button className="btn outline" type="button" onClick={()=>void copy(invitation.code??'','code')}><Copy size={16}/>{copied==='code'?'已复制邀请码':'复制邀请码'}</button></div>
    <small>有效期至 {dateTime(invitation.expiresAt)}。{invitation.email?'仅限受邀邮箱使用。':'登录后可接受邀请，邀请码仅可使用一次。'}</small>
    {local&&<p className="enterprise-message" role="alert">当前链接仅能在本机打开。对外邀请请配置可访问的前端地址；也可让成员在平台“加入企业”中输入邀请码。</p>}
    {error&&<p role="alert">{error}</p>}
  </section>;
}

const roleName=(role:string)=>role==='tenant_admin'?'企业管理员':role==='platform_admin'?'平台管理员':'员工';
const statusName=(status:string)=>({active:'正常',disabled:'已停用',removed:'已移出',suspended:'账号禁用'}[status]??status);
const enterpriseTabs = [['members','成员管理'],['ai','AI 配置'],['settings','企业设置']] as const;

export function EnterprisePage() {
  const {session}=useAuthSession(),client=useQueryClient();
  const [searchParams,setSearchParams]=useSearchParams();
  const tab=enterpriseTabs.find(([id])=>id===searchParams.get('tab'))?.[0]??'members';
  const [email,setEmail]=useState(''),[inviteRole,setInviteRole]=useState('brand_operator');
  const [inviteFilter,setInviteFilter]=useState('all');
  const [selectedInvitation,setSelectedInvitation]=useState<{id:string;scope:string}|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[failed,setFailed]=useState(false);
  const scope=[session?.id,session?.workspaceId];
  const meta=useQuery({queryKey:['enterprise',...scope],queryFn:()=>request<EnterpriseInfo>('enterprise')});
  const members=useQuery({queryKey:['enterprise-members',...scope],queryFn:()=>request<{items:Member[];invitations:Invitation[]}>('enterprise/members'),enabled:tab!=='ai',refetchInterval:60000});
  const invitation=members.data?.invitations.find(item=>item.code&&invitationStatus(item)==='pending'&&selectedInvitation?.scope===scope.join(':')&&item.id===selectedInvitation.id)??members.data?.invitations.find(item=>item.code&&invitationStatus(item)==='pending');
  const ai=useQuery({queryKey:['enterprise-ai',...scope],queryFn:()=>request<EnterpriseAi>('enterprise/ai'),enabled:tab==='ai'});
  async function run(operation:()=>Promise<unknown>,success='已保存') {
    if(busy)return;setBusy(true);setMessage('');setFailed(false);
    try{await operation();await client.invalidateQueries({queryKey:['enterprise-members',...scope]});setMessage(success);}
    catch(error){setFailed(true);setMessage(error instanceof Error?error.message:'操作失败');}finally{setBusy(false);}
  }
  const query=tab==='ai'?ai:members;
  return <div className="enterprise-page"><header><h2>{meta.data?.name??'我的企业'}</h2><button className="enterprise-icon" title="刷新" aria-label="刷新" disabled={busy||query.isFetching||meta.isFetching} onClick={()=>{void query.refetch();void meta.refetch();}}><RefreshCw/></button></header>
    <div className="enterprise-tabs" role="tablist" aria-label="企业管理">{enterpriseTabs.map(([id,label])=><button key={id} role="tab" aria-selected={tab===id} onClick={()=>{
      if(tab!==id){
        const next=new URLSearchParams(searchParams);
        if(id==='members')next.delete('tab');else next.set('tab',id);
        setSearchParams(next);
      }
      setMessage('');
    }}>{label}</button>)}</div>
    {message&&<p className="enterprise-message" role={failed?'alert':'status'}>{message}</p>}
    {(query.isPending||busy)&&<OperationProgress title={busy?'正在保存企业信息':'正在加载企业信息'}/>}
    {query.error&&<p role="alert">{query.error.message}</p>}
    {meta.error&&<p role="alert">{meta.error.message}</p>}
    {tab==='members'&&members.data&&<>
      <section className="enterprise-section"><form className="enterprise-form" onSubmit={event=>{event.preventDefault();void run(async()=>{const value=await request<Invitation>('enterprise/invitations',{...(email.trim()?{email:email.trim()}:{}),role:inviteRole});setSelectedInvitation({id:value.id,scope:scope.join(':')});setEmail('');},'邀请已创建');}}><label>员工邮箱（选填）<input type="email" maxLength={254} value={email} onChange={e=>setEmail(e.target.value)}/></label>
        <div className="enterprise-actions">{<select aria-label="邀请角色" value={inviteRole} onChange={e=>setInviteRole(e.target.value)}><option value="brand_operator">员工</option><option value="tenant_admin">企业管理员</option></select>}<button className="btn primary" disabled={busy}><MailPlus/>创建邀请</button></div>
      </form></section>{invitation&&<InvitationLink key={invitation.id} invitation={invitation}/>}
      <div className="enterprise-table"><table><thead><tr><th>成员</th><th>邮箱</th><th>角色</th><th>状态</th><th>操作</th></tr></thead><tbody>{members.data.items.map(member=><tr key={member.id}><td>{member.displayName}</td><td>{member.email}</td><td>{roleName(member.role)}</td><td>{statusName(member.accountStatus==='active'?member.status:member.accountStatus)}</td><td><div className="enterprise-actions">{member.userId!==session?.id&&member.role!=='platform_admin'&&<>
        <button className="enterprise-icon" disabled={busy} title={member.status==='active'?'停用成员':'恢复成员'} aria-label={`${member.status==='active'?'停用':'恢复'} ${member.email}`} onClick={()=>void run(()=>request(`enterprise/members/${member.id}`,{status:member.status==='active'?'disabled':'active'},'PATCH'))}>{member.status==='active'?<Pause/>:<Play/>}</button>
        {member.status!=='removed'&&<button className="enterprise-icon" disabled={busy} title="移出企业" aria-label={`移出 ${member.email}`} onClick={()=>{if(window.confirm(`移出 ${member.email}？历史创作和费用记录将保留。`))void run(()=>request(`enterprise/members/${member.id}`,{status:'removed'},'PATCH'));}}><Trash2/></button>}
        {<button className="enterprise-icon" disabled={busy||member.status!=='active'} title={member.role==='tenant_admin'?'改为员工':'任命管理员'} aria-label={`调整 ${member.email} 角色`} onClick={()=>{if(window.confirm(`将 ${member.email} ${member.role==='tenant_admin'?'改为员工':'任命为企业管理员'}？`))void run(()=>request(`enterprise/members/${member.id}`,{role:member.role==='tenant_admin'?'brand_operator':'tenant_admin'},'PATCH'));}}><UserCog/></button>}
      </>}</div></td></tr>)}</tbody></table></div>
      <section className="enterprise-section"><div className="enterprise-toolbar"><h3>邀请记录</h3><select aria-label="筛选邀请状态" value={inviteFilter} onChange={event=>setInviteFilter(event.target.value)}><option value="all">全部状态</option>{Object.entries(invitationStatusLabel).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></div>
        <div className="enterprise-table"><table><thead><tr><th>邮箱</th><th>角色</th><th>有效期</th><th>状态</th><th>操作</th></tr></thead><tbody>{members.data.invitations.filter(item=>inviteFilter==='all'||invitationStatus(item)===inviteFilter).map(item=><tr key={item.id}><td>{item.email??'不限邮箱'}</td><td>{roleName(item.role)}</td><td>{dateTime(item.expiresAt)}</td><td>{invitationStatusLabel[invitationStatus(item)]}</td><td><div className="enterprise-actions">{item.code&&invitationStatus(item)==='pending'&&<button className="enterprise-icon" disabled={busy} title="查看邀请码" aria-label={'查看邀请码 '+(item.email??'不限邮箱')} onClick={()=>setSelectedInvitation({id:item.id,scope:scope.join(':')})}><Copy/></button>}{!item.usedAt&&<>
          <button className="enterprise-icon" disabled={busy} title="重新邀请" aria-label={'重新邀请 '+(item.email??'不限邮箱')} onClick={()=>{if(window.confirm('重新邀请后，原邀请码将失效，是否继续？'))void run(async()=>{const value=await request<Invitation>('enterprise/invitations',{...(item.email?{email:item.email}:{}),role:item.role,replaceInvitationId:item.id});setSelectedInvitation({id:value.id,scope:scope.join(':')});},'新邀请已创建，旧邀请码已失效');}}><RefreshCw/></button>
          {invitationStatus(item)==='pending'&&<button className="enterprise-icon" disabled={busy} title="撤销邀请" aria-label={'撤销 '+(item.email??'不限邮箱')+' 的邀请'} onClick={()=>{if(window.confirm('撤销后该邀请码将无法使用，是否继续？'))void run(()=>request('enterprise/invitations/'+item.id,{},'DELETE'),'邀请已撤销');}}><X/></button>}
        </>}</div></td></tr>)}</tbody></table></div>
        {!members.data.invitations.some(item=>inviteFilter==='all'||invitationStatus(item)===inviteFilter)&&<p className="enterprise-empty">暂无邀请记录</p>}
      </section>
    </>}
    {tab==='settings'&&meta.data&&members.data&&<EnterpriseSettings key={meta.data.id} enterprise={meta.data} members={members.data.items} userId={session?.id} onSaved={async()=>{await client.invalidateQueries({queryKey:['enterprise',...scope]});}}/>}
    {tab==='ai'&&ai.data&&<><EnterpriseAiForm key={scope.join(':')} data={ai.data} onSaved={value=>client.setQueryData(['enterprise-ai',...scope],value)}/><NativeVideoDiagnosticsPanel/></>}
  </div>;
}

