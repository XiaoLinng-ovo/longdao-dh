import { useWorkflowsQuery } from '../../services/data/query-hooks';

const statusLabel: Record<string, string> = {
  draft: '草稿',
  running: '运行中',
  succeeded: '成功',
  failed: '失败',
  cancelled: '已取消',
};

function formatDate(value: string): string {
  return new Date(value).toLocaleString('zh-CN', { hour12: false });
}

export function WorkflowCenterPage() {
  const workflowsQuery = useWorkflowsQuery();
  const workflows = workflowsQuery.data ?? [];

  return (
    <div className="page-card">
      <div className="page-header">
        <div>
          <span className="eyebrow">09 · 工作流中心</span>
          <h2>编排任务状态与步骤进度</h2>
          <p>查看创建者建联、内容生成、审批和投流编排的最新执行状态。</p>
        </div>
      </div>

      {workflowsQuery.isLoading && <div className="state-page" role="status">正在加载工作流...</div>}
      {workflowsQuery.isError && !workflowsQuery.isLoading && <div className="state-page error" role="alert">工作流暂时无法加载，请稍后重试。</div>}
      {!workflowsQuery.isLoading && !workflowsQuery.isError && workflows.length === 0 && <div className="state-page">暂无工作流任务。</div>}

      {workflows.length > 0 && (
        <div className="table-panel">
          <table>
            <thead>
              <tr>
                <th>ID</th>
                <th>类型</th>
                <th>状态</th>
                <th>当前步骤</th>
                <th>商品</th>
                <th>视频素材</th>
                <th>更新时间</th>
              </tr>
            </thead>
            <tbody>
              {workflows.map((workflow) => (
                <tr key={workflow.id}>
                  <td>{workflow.id}</td>
                  <td>{workflow.type}</td>
                  <td>{statusLabel[workflow.status] ?? workflow.status}</td>
                  <td>{workflow.currentStepId ?? '—'}</td>
                  <td>{workflow.productId ?? '—'}</td>
                  <td>{workflow.videoId ?? '—'}</td>
                  <td>{formatDate(workflow.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
