import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { dataQueryKeys } from '../../services/data/query-hooks';
import { usePlatformDataContext } from '../../services/data/platform-data-provider';

const generationTasksKey = ['platform-data', 'generation-tasks'] as const;

export function GenerationTasksPage() {
  const { client } = usePlatformDataContext();
  const queryClient = useQueryClient();

  const listQuery = useQuery({
    queryKey: dataQueryKeys.generationTasks({ page: 1, pageSize: 20 }),
    queryFn: () => client.generationTasks.list({ page: 1, pageSize: 20 }),
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: generationTasksKey });
  };

  const cancelMutation = useMutation({
    mutationFn: (id: string) => client.generationTasks.cancel(id),
    onSuccess: invalidate,
  });

  const retryMutation = useMutation({
    mutationFn: (id: string) => client.generationTasks.retry(id),
    onSuccess: invalidate,
  });

  const tasks = listQuery.data ?? [];

  return (
    <div className="page-card">
      <div className="page-header">
        <div>
          <span className="eyebrow">07 · 生成任务</span>
          <h2>追踪并恢复 AI 生成任务</h2>
          <p>查看异步生成进度，快速撤销排队任务或重新投递失败任务。</p>
        </div>
      </div>

      {listQuery.isLoading && <div className="state-page" role="status">正在加载生成任务...</div>}
      {listQuery.isError && !listQuery.isLoading && <div className="state-page error" role="alert">生成任务暂时无法加载，请稍后重试。</div>}
      {!listQuery.isLoading && !listQuery.isError && tasks.length === 0 && <div className="state-page">暂无生成任务。</div>}

      {tasks.length > 0 && (
        <div className="table-panel">
          <table>
            <thead>
              <tr>
                <th>任务 ID</th>
                <th>类型</th>
                <th>状态</th>
                <th>进度</th>
                <th>更新时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {tasks.map((task) => (
                <tr key={task.id}>
                  <td>{task.id}</td>
                  <td>{task.type}</td>
                  <td>{task.status}</td>
                  <td>{task.progress}%</td>
                  <td>{new Date(task.updatedAt).toLocaleString('zh-CN')}</td>
                  <td>
                    <button type="button" onClick={() => cancelMutation.mutate(task.id)} disabled={!['queued', 'running'].includes(task.status)}>撤销</button>
                    <button type="button" onClick={() => retryMutation.mutate(task.id)} disabled={task.status !== 'failed'}>重试</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(cancelMutation.isError || retryMutation.isError) && <div className="toast error" role="status">操作失败，请稍后重试</div>}
    </div>
  );
}