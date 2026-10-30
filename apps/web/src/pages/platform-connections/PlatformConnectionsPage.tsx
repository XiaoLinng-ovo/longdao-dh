import { OperationProgress } from '../../components/OperationProgress';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PlatformConnectionCreateInput, PlatformConnectionSyncStatus } from '../../features/workspace/types';
import { dataQueryKeys } from '../../services/data/query-hooks';
import { usePlatformDataContext } from '../../services/data/platform-data-provider';

const platformConnectionsKey = ['platform-data', 'platform-connections'] as const;

function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  return new Date(value).toLocaleString('zh-CN');
}

export function PlatformConnectionsPage() {
  const { client } = usePlatformDataContext();
  const queryClient = useQueryClient();
  const [filters, setFilters] = useState({ status: '', platformCode: '' });
  const [appliedFilters, setAppliedFilters] = useState({ status: '', platformCode: '' });
  const [draft, setDraft] = useState({ platformCode: '', displayName: '' });
  const [syncStatus, setSyncStatus] = useState<PlatformConnectionSyncStatus | null>(null);
  const [materialSyncMessage, setMaterialSyncMessage] = useState<string | null>(null);
  const [orderSyncMessage, setOrderSyncMessage] = useState<string | null>(null);

  const listQuery = useQuery({
    queryKey: dataQueryKeys.platformConnections({
      page: 1,
      pageSize: 20,
      status: appliedFilters.status,
      platformCode: appliedFilters.platformCode,
    }),
    queryFn: () => client.platformConnections.list({
      page: 1,
      pageSize: 20,
      status: appliedFilters.status,
      platformCode: appliedFilters.platformCode,
    }),
  });

  const invalidateConnections = () => {
    void queryClient.invalidateQueries({ queryKey: platformConnectionsKey });
  };

  const createMutation = useMutation({
    mutationFn: (input: PlatformConnectionCreateInput) => client.platformConnections.create(input),
    onSuccess: () => {
      invalidateConnections();
      setDraft({ platformCode: '', displayName: '' });
    },
  });

  const authorizeMutation = useMutation({
    mutationFn: (id: string) => client.platformConnections.authorize(id),
    onSuccess: invalidateConnections,
  });

  const refreshMutation = useMutation({
    mutationFn: (id: string) => client.platformConnections.refreshAuthorized(id),
    onSuccess: invalidateConnections,
  });

  const revokeMutation = useMutation({
    mutationFn: (id: string) => client.platformConnections.revoke(id),
    onSuccess: invalidateConnections,
  });

  const syncMutation = useMutation({
    mutationFn: (id: string) => client.platformConnections.sync(id),
    onSuccess: (status) => {
      setSyncStatus(status);
      invalidateConnections();
    },
  });

  const syncMaterialsMutation = useMutation({
    mutationFn: (id: string) => client.platformConnections.syncMaterials(id),
    onSuccess: (result) => {
      setMaterialSyncMessage(`素材同步任务已提交：${result.jobId}`);
      invalidateConnections();
    },
  });

  const orderSyncMutation = useMutation({
    mutationFn: (id: string) => client.platformConnections.syncOrders(id),
    onSuccess: (outcome) => {
      const { result } = outcome;
      setOrderSyncMessage(
        `订单同步完成：接收 ${result.received} 单，新增 ${result.imported}，更新 ${result.updated}，归因 ${result.attributed}，未归因 ${result.unAttributed}，退款变动 ${result.refunds}`,
      );
      invalidateConnections();
    },
  });

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft.platformCode.trim() || !draft.displayName.trim()) return;
    createMutation.mutate({
      platformCode: draft.platformCode.trim(),
      displayName: draft.displayName.trim(),
    });
  };

  const showStatus = async (id: string) => {
    try {
      const next = await client.platformConnections.syncStatus(id);
      setSyncStatus(next);
    } catch (error) {
      setSyncStatus({ status: 'unavailable', lastSyncAt: null, lastError: error instanceof Error ? error.message : '状态查询失败' });
    }
  };

  const connections = listQuery.data ?? [];

  return (
    <div className="page-card">
      <OperationProgress active={createMutation.isPending || authorizeMutation.isPending || refreshMutation.isPending || revokeMutation.isPending || syncMutation.isPending || syncMaterialsMutation.isPending || orderSyncMutation.isPending} title="正在同步平台连接与数据" />
      <div className="toolbar">
        <label>
          平台编码
          <input
            aria-label="平台编码"
            value={filters.platformCode}
            onChange={(event) => setFilters((current) => ({ ...current, platformCode: event.target.value }))}
          />
        </label>
        <label>
          状态
          <input
            aria-label="状态"
            value={filters.status}
            onChange={(event) => setFilters((current) => ({ ...current, status: event.target.value }))}
          />
        </label>
        <button className="btn.primary" type="button" onClick={() => setAppliedFilters(filters)}>筛选连接</button>
      </div>

      <form className="toolbar" onSubmit={handleSubmit}>
        <label>
          新平台编码
          <input
            aria-label="新平台编码"
            value={draft.platformCode}
            onChange={(event) => setDraft((current) => ({ ...current, platformCode: event.target.value }))}
          />
        </label>
        <label>
          展示名
          <input
            aria-label="新展示名"
            value={draft.displayName}
            onChange={(event) => setDraft((current) => ({ ...current, displayName: event.target.value }))}
          />
        </label>
        <button className="btn.primary" type="submit" disabled={createMutation.isPending}>
          {createMutation.isPending ? '创建中...' : '创建连接'}
        </button>
      </form>

      {listQuery.isLoading && <OperationProgress title="正在加载平台连接..." />}
      {listQuery.isError && !listQuery.isLoading && <div className="state-page error" role="alert">平台连接暂时无法加载，请稍后重试。</div>}
      {!listQuery.isLoading && !listQuery.isError && connections.length === 0 && (
        <div className="state-page">暂无平台连接</div>
      )}

      {connections.length > 0 && (
        <div className="table-panel">
          <table>
            <thead>
              <tr>
                <th>平台编码</th>
                <th>展示名</th>
                <th>状态</th>
                <th>授权状态</th>
                <th>最近同步时间</th>
                <th>最近错误</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {connections.map((connection) => (
                <tr key={connection.id}>
                  <td>{connection.platformCode}</td>
                  <td>{connection.displayName}</td>
                  <td>{connection.status}</td>
                  <td>{connection.authState}</td>
                  <td>{formatDate(connection.lastSyncAt)}</td>
                  <td>{connection.lastError || '—'}</td>
                  <td>
                    <button type="button" onClick={() => authorizeMutation.mutate(connection.id)}>授权</button>
                    <button type="button" onClick={() => refreshMutation.mutate(connection.id)}>刷新授权</button>
                    <button type="button" onClick={() => revokeMutation.mutate(connection.id)}>撤销</button>
                    <button type="button" onClick={() => syncMutation.mutate(connection.id)}>同步</button>
                    <button type="button" onClick={() => syncMaterialsMutation.mutate(connection.id)}>同步素材</button>
                    <button type="button" onClick={() => orderSyncMutation.mutate(connection.id)} disabled={orderSyncMutation.isPending}>同步订单</button>
                    <button type="button" onClick={() => void showStatus(connection.id)}>查看状态</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(createMutation.isError || authorizeMutation.isError || refreshMutation.isError || revokeMutation.isError || syncMutation.isError || syncMaterialsMutation.isError || orderSyncMutation.isError) && (
        <div className="toast error" role="status">操作失败，请稍后重试</div>
      )}
      {materialSyncMessage && (
        <div className="toast" role="status">
          {materialSyncMessage}
        </div>
      )}
      {orderSyncMessage && (
        <div className="toast" role="status">
          {orderSyncMessage}
        </div>
      )}
      {syncStatus && (
        <div className="toast" role="status">
          同步状态：{syncStatus.status}{syncStatus.lastError ? ` · ${syncStatus.lastError}` : ''}
        </div>
      )}
    </div>
  );
}
