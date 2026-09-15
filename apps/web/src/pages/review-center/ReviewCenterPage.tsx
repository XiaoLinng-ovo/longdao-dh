import { useAiCostQuery, useReviewsSummaryQuery } from '../../services/data/query-hooks';

const categoryLabel: Record<string, string> = {
  video: '视频素材审核',
  campaign: '投流计划审核',
  generation: '生成任务审核',
};

export function ReviewCenterPage() {
  const summaryQuery = useReviewsSummaryQuery();
  const costQuery = useAiCostQuery();
  const summary = summaryQuery.data;

  return (
    <div className="page-card">
      <div className="page-header">
        <div>
          <span className="eyebrow">10 · 审核与成本中心</span>
          <h2>待审核队列与 AI 成本分析</h2>
          <p>统一掌握视频、投流和生成任务的待审核数量，并查看 AI 成本、成功率和失败任务。</p>
        </div>
      </div>

      {summaryQuery.isLoading && <div className="state-page" role="status">正在加载审核汇总...</div>}
      {summaryQuery.isError && !summaryQuery.isLoading && <div className="state-page error" role="alert">审核汇总暂时无法加载，请稍后重试。</div>}
      {!summaryQuery.isLoading && !summaryQuery.isError && summary && (
        <div className="metric-grid">
          {summary.categories.map((item) => (
            <div className="metric-card" key={item.type}><span>{categoryLabel[item.type] ?? item.type}</span><strong>{item.count}</strong></div>
          ))}
          <div className="metric-card"><span>待处理总数</span><strong>{summary.total}</strong></div>
        </div>
      )}

      {costQuery.isLoading && <div className="state-page" role="status">正在加载 AI 成本...</div>}
      {costQuery.isError && !costQuery.isLoading && <div className="state-page error" role="alert">AI 成本暂时无法加载。</div>}
      {!costQuery.isLoading && !costQuery.isError && costQuery.data && (
        <>
          <div className="metric-grid">
            <div className="metric-card"><span>总任务</span><strong>{costQuery.data.summary.totalTasks}</strong></div>
            <div className="metric-card"><span>成功任务</span><strong>{costQuery.data.summary.totalSucceeded}</strong></div>
            <div className="metric-card"><span>失败任务</span><strong>{costQuery.data.summary.totalFailed}</strong></div>
            <div className="metric-card"><span>总成本</span><strong>¥{costQuery.data.summary.totalCostAmount.toFixed(2)}</strong></div>
          </div>

          {costQuery.data.items.length > 0 ? (
            <div className="table-panel">
              <table>
                <thead><tr><th>供应商</th><th>模型</th><th>Prompt 版本</th><th>任务</th><th>成功</th><th>失败</th><th>成本</th></tr></thead>
                <tbody>
                  {costQuery.data.items.map((item, index) => (
                    <tr key={index}><td>{item.provider}</td><td>{item.model}</td><td>{item.promptVersion || '—'}</td><td>{item.tasks}</td><td>{item.succeeded}</td><td>{item.failed}</td><td>¥{item.costAmount.toFixed(2)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="empty" role="status">暂无 AI 成本数据</div>
          )}
        </>
      )}
    </div>
  );
}
