import { OperationProgress } from '../../components/OperationProgress';
import { useState } from 'react';
import type { RbacAuditLogListInput } from '../../features/workspace/types';
import { useAuditLogsQuery } from '../../services/data/query-hooks';

function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  return new Date(value).toLocaleString('zh-CN');
}

export function AuditLogsPage() {
  const [filters, setFilters] = useState({ action: '', resourceType: '' });
  const [appliedFilters, setAppliedFilters] = useState<RbacAuditLogListInput>({});

  const query = useAuditLogsQuery({ input: appliedFilters });
  const result = query.data;
  const logs = result?.items ?? [];

  const handleFilter = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setAppliedFilters({
      page: 1,
      pageSize: 20,
      action: filters.action.trim() || undefined,
      resourceType: filters.resourceType.trim() || undefined,
    });
  };

  return (
    <div className="page-card">
      <div className="page-header">
        <div>
          <span className="eyebrow">审计日志</span>
          <h2>关键操作追踪</h2>
          
        </div>
      </div>

      <form className="toolbar" onSubmit={handleFilter}>
        <label>
          操作
          <input aria-label="操作" value={filters.action} onChange={(event) => setFilters((current) => ({ ...current, action: event.target.value }))} />
        </label>
        <label>
          资源类型
          <input aria-label="资源类型" value={filters.resourceType} onChange={(event) => setFilters((current) => ({ ...current, resourceType: event.target.value }))} />
        </label>
        <button className="btn.primary" type="submit">筛选日志</button>
      </form>

      {query.isLoading && <OperationProgress title="正在加载审计日志..." />}
      {query.isError && !query.isLoading && <div className="state-page error" role="alert">审计日志暂时无法加载，请稍后重试。</div>}
      {!query.isLoading && !query.isError && logs.length === 0 && <div className="state-page">暂无审计日志。</div>}

      {logs.length > 0 && (
        <div className="table-panel">
          <table>
            <thead>
              <tr><th>时间</th><th>操作</th><th>资源类型</th><th>资源 ID</th><th>结果</th><th>请求 ID</th></tr>
            </thead>
            <tbody>
              {logs.map((log) => (
                <tr key={log.id}>
                  <td>{formatDate(log.createdAt)}</td>
                  <td>{log.action}</td>
                  <td>{log.resourceType}</td>
                  <td>{log.resourceId || '—'}</td>
                  <td>{log.result}</td>
                  <td>{log.requestId || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {result && result.total > 0 && (
        <div className="toolbar" role="status">
          共 {result.total} 条记录，第 {result.pageInfo.page} / {result.pageInfo.totalPages} 页
        </div>
      )}
    </div>
  );
}
