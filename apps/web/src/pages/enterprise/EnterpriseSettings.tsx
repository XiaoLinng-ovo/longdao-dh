import { useState } from 'react';
import { ArrowRightLeft, Save } from 'lucide-react';
import { enterpriseRequest, type Member } from '../../services/enterprise-api';
import { LeaveEnterpriseButton } from './LeaveEnterpriseButton';

export type EnterpriseInfo = { id: string; name: string; isBillingOwner: boolean };

export function EnterpriseSettings({ enterprise, members, userId, onSaved }: { enterprise: EnterpriseInfo; members: Member[]; userId?: string; onSaved(): Promise<void> }) {
  const [name, setName] = useState(enterprise.name), [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [failed, setFailed] = useState(false);
  const eligible = members.filter(member => member.userId !== userId && member.status === 'active' && member.accountStatus === 'active' && member.canUsePlatform !== false && ['brand_operator', 'tenant_admin'].includes(member.role));
  async function run(operation: () => Promise<void>, notice: string) {
    if (busy) return;
    setBusy(true); setMessage(''); setFailed(false);
    try { await operation(); setMessage(notice); }
    catch (cause) { setFailed(true); setMessage(cause instanceof Error ? cause.message : '操作失败'); }
    finally { setBusy(false); }
  }
  return <>
    <section className="enterprise-section"><h3>基本信息</h3>
      <form className="enterprise-form" onSubmit={event => { event.preventDefault(); void run(async () => { await enterpriseRequest('enterprise', { name: name.trim() }, 'PATCH'); await onSaved(); }, '企业名称已更新'); }}>
        <label>企业名称<input required maxLength={160} value={name} onChange={event => setName(event.target.value)} disabled={busy}/></label>
        <div className="enterprise-actions"><button className="btn primary" disabled={busy || !name.trim() || name.trim() === enterprise.name}><Save size={16}/>保存名称</button></div>
      </form>
    </section>
    <section className="enterprise-section"><h3>管理交接</h3>
      <p>交接后，你将成为普通员工，对方将成为企业管理员。{enterprise.isBillingOwner ? '订阅负责人及续费权限也将一并转交。' : '当前订阅负责人保持不变。'}</p>
      <form className="enterprise-form" onSubmit={event => { event.preventDefault(); const member = eligible.find(item => item.id === target); if (!member || !window.confirm(`确认将企业管理交接给 ${member.email}？${enterprise.isBillingOwner ? '订阅负责人及续费权限也将转交。' : ''}你将失去管理员权限。`)) return; void run(async () => { await enterpriseRequest('enterprise/handover', { memberId: target }); window.location.replace('/'); }, '交接完成'); }}>
        <label>接任成员<select aria-label="接任成员" required value={target} onChange={event => setTarget(event.target.value)} disabled={busy}><option value="">选择成员</option>{eligible.map(member => <option key={member.id} value={member.id}>{member.displayName} · {member.email}</option>)}</select></label>
        <div className="enterprise-actions"><button className="btn outline" disabled={busy || !target}><ArrowRightLeft size={16}/>确认交接</button></div>
      </form>
      {!eligible.length && <p className="enterprise-empty">暂无可接任成员</p>}
    </section>
    <section className="enterprise-section"><h3>退出企业</h3><p>企业历史数据和订阅保留在原企业。最后一名管理员或订阅负责人须先完成交接。</p><LeaveEnterpriseButton disabled={busy} onBusyChange={setBusy}/></section>
    {message && <p className="enterprise-message" role={failed ? 'alert' : 'status'}>{message}</p>}
  </>;
}
