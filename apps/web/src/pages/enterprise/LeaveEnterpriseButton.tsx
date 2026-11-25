import { useState } from 'react';
import { LogOut } from 'lucide-react';
import { enterpriseRequest } from '../../services/enterprise-api';
import { WORKFLOW_STORAGE_KEY } from '../../app/types';

export function LeaveEnterpriseButton({ disabled = false, onBusyChange }: { disabled?: boolean; onBusyChange?(busy: boolean): void } = {}) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function leave() {
    if (busy || disabled || !window.confirm('确认退出当前企业？请先保存正在编辑的内容。企业历史数据和订阅将保留在原企业，退出后将无法访问。')) return;
    setBusy(true); onBusyChange?.(true); setError('');
    try {
      await enterpriseRequest('enterprise/leave', {});
      try { window.localStorage.removeItem(WORKFLOW_STORAGE_KEY); } catch { /* Storage may be disabled. */ }
      window.location.replace('/');
    } catch (cause) { setError(cause instanceof Error ? cause.message : '退出企业失败'); setBusy(false); onBusyChange?.(false); }
  }
  return <><button type="button" className="btn outline" disabled={busy || disabled} onClick={() => void leave()}><LogOut size={16}/>{busy ? '正在退出' : '退出企业'}</button>{error && <p className="enterprise-message" role="alert">{error}</p>}</>;
}
