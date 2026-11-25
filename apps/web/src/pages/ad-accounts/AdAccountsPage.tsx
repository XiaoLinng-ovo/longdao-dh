import { useFailureState } from '../../app/useFailureFeedback';
import { OperationProgress } from '../../components/OperationProgress';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { PageHeader } from '../../components/PageHeader';
import { dataQueryKeys, useAdAccountsQuery } from '../../services/data/query-hooks';
import { usePlatformDataContext } from '../../services/data/platform-data-provider';
import type { AdAccountCreateInput, AdAccountStatus } from '../../features/workspace/types';

const STATUS_LABELS: Record<AdAccountStatus, string> = {
  active: '投放中',
  paused: '已暂停',
  revoked: '已撤销',
};

function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  return new Date(value).toLocaleString('zh-CN', { hour12: false });
}

export function AdAccountsPage() {
  const { client } = usePlatformDataContext();
  const queryClient = useQueryClient();

  const [draft, setDraft] = useState({ platform: 'douyin', externalAccountId: '', displayName: '' });
  const [filters, setFilters] = useState({ platform: '', status: '' });
  const [applied, setApplied] = useState<{ platform?: string; status?: string }>({});
  const [actionError, setActionError] = useFailureState('广告账户操作', true);
  const [success, setSuccess] = useState('');

  const listQuery = useAdAccountsQuery({ input: applied });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: dataQueryKeys.adAccounts({}) });
  };

  const createMutation = useMutation({
    mutationFn: (input: AdAccountCreateInput) => client.adAccounts.create(input),
    onSuccess: () => {
      setDraft({ platform: 'douyin', externalAccountId: '', displayName: '' });
      setActionError('');
      setSuccess('广告账户已创建，可用于投流计划。');
      invalidate();
    },
    onError: () => {
      setSuccess('');
      setActionError('广告账户创建失败，请检查平台编码、外部账户 ID 是否冲突。');
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: AdAccountStatus }) => client.adAccounts.update(id, { status }),
    onSuccess: () => {
      setActionError('');
      setSuccess('广告账户状态已更新。');
      invalidate();
    },
    onError: () => {
      setSuccess('');
      setActionError('广告账户状态更新失败，活跃计划可能仍引用该账户。');
    },
  });

  const handleCreate = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const externalAccountId = draft.externalAccountId.trim();
    const displayName = draft.displayName.trim();
    if (!externalAccountId || !displayName) return;
    setActionError('');
    setSuccess('');
    createMutation.mutate({ platform: draft.platform, externalAccountId, displayName });
  };

  const applyFilters = () => {
    setApplied({ platform: filters.platform || undefined, status: filters.status || undefined });
  };

  const items = listQuery.data?.items ?? [];

  return (
    <div className="page-card">
      <OperationProgress active={createMutation.isPending || updateMutation.isPending} title="正在保存账户" />
      <PageHeader
        eyebrow="广告账户"
        title="广告账户管理"
        
      />

      <section className="card">
        <div className="card-header"><div><h3>新增广告账户</h3></div></div>
        <div className="card-body">
          <form className="toolbar" onSubmit={handleCreate}>
            <label>
              平台
              <input aria-label="平台编码" value={draft.platform} onChange={(event) => setDraft((current) => ({ ...current, platform: event.target.value }))} />
            </label>
            <label>
              外部账户 ID
              <input aria-label="外部账户ID" required value={draft.externalAccountId} onChange={(event) => setDraft((current) => ({ ...current, externalAccountId: event.target.value }))} />
            </label>
            <label>
              展示名
              <input aria-label="账户展示名" required value={draft.displayName} onChange={(event) => setDraft((current) => ({ ...current, displayName: event.target.value }))} />
            </label>
            <button className="btn primary" type="submit" disabled={createMutation.isPending}>
              {createMutation.isPending ? '创建中...' : '创建账户'}
            </button>
          </form>
        </div>
      </section>

      <section className="toolbar">
        <label>
          平台筛选
          <input aria-label="平台筛选" value={filters.platform} onChange={(event) => setFilters((current) => ({ ...current, platform: event.target.value }))} />
        </label>
        <label>
          状态筛选
          <input aria-label="状态筛选" value={filters.status} onChange={(event) => setFilters((current) => ({ ...current, status: event.target.value }))} />
        </label>
        <button className="btn primary" type="button" onClick={applyFilters}>应用筛选</button>
        <button className="btn" type="button" onClick={() => { setFilters({ platform: '', status: '' }); setApplied({}); }}>重置</button>
      </section>

      {actionError && <div className="state-page error" role="alert">{actionError}</div>}
      {success && <div className="state-page" role="status">{success}</div>}

      {listQuery.isLoading && <OperationProgress title="正在加载广告账户..." />}
      {listQuery.isError && !listQuery.isLoading && <div className="empty" role="alert">广告账户暂时无法加载，请稍后重试。</div>}
      {!listQuery.isLoading && !listQuery.isError && items.length === 0 && <div className="empty">当前工作空间暂无广告账户。</div>}
      {!listQuery.isLoading && !listQuery.isError && items.length > 0 && (
        <div className="table-panel">
          <table>
            <thead><tr><th>展示名</th><th>平台</th><th>外部账户 ID</th><th>状态</th><th>更新时间</th><th>操作</th></tr></thead>
            <tbody>
              {items.map((account) => (
                <tr key={account.id}>
                  <td>{account.displayName}</td>
                  <td>{account.platform}</td>
                  <td>{account.externalAccountId}</td>
                  <td>{STATUS_LABELS[account.status] ?? account.status}</td>
                  <td>{formatDate(account.updatedAt)}</td>
                  <td>
                    <button type="button" onClick={() => updateMutation.mutate({ id: account.id, status: 'active' })} disabled={account.status === 'active'}>启用</button>
                    <button type="button" onClick={() => updateMutation.mutate({ id: account.id, status: 'paused' })} disabled={account.status === 'paused'}>暂停</button>
                    <button type="button" onClick={() => updateMutation.mutate({ id: account.id, status: 'revoked' })} disabled={account.status === 'revoked'}>撤销</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
