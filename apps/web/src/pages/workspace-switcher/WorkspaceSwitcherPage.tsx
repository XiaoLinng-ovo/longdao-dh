import { useFailureState } from '../../app/useFailureFeedback';
import { OperationProgress } from '../../components/OperationProgress';
import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { PageHeader } from '../../components/PageHeader';
import { useGlobalStore } from '../../app/providers/global-store';
import { dataQueryKeys, useWorkspacesQuery } from '../../services/data/query-hooks';
import { usePlatformDataContext } from '../../services/data/platform-data-provider';
import type { WorkspaceSummary } from '../../features/workspace/types';

export function WorkspaceSwitcherPage() {
  const { client } = usePlatformDataContext();
  const queryClient = useQueryClient();
  const workspacesQuery = useWorkspacesQuery();
  const currentWorkspace = useGlobalStore((state) => state.currentWorkspace);
  const setCurrentWorkspace = useGlobalStore((state) => state.setCurrentWorkspace);
  const setWorkspaceDataRefreshing = useGlobalStore((state) => state.setWorkspaceDataRefreshing);
  const [selectedWorkspace, setSelectedWorkspace] = useState<WorkspaceSummary | null>(null);
  const [actionError, setActionError] = useFailureState('切换工作空间', true);

  useEffect(() => {
    if (!selectedWorkspace && workspacesQuery.data?.length) {
      const initialWorkspace = workspacesQuery.data.find((item) => item.id === currentWorkspace?.id) ?? workspacesQuery.data[0];
      setSelectedWorkspace(initialWorkspace);
      setCurrentWorkspace({ id: initialWorkspace.id, name: initialWorkspace.name });
    }
  }, [currentWorkspace?.id, selectedWorkspace, setCurrentWorkspace, workspacesQuery.data]);

  const switchMutation = useMutation({
    mutationFn: (id: string) => client.workspaces.select(id),
    onSuccess: async (workspace) => {
      setSelectedWorkspace(workspace);
      setCurrentWorkspace({ id: workspace.id, name: workspace.name });
      setWorkspaceDataRefreshing(true);
      try {
        await queryClient.invalidateQueries({ queryKey: dataQueryKeys.workspaces('all') });
        await queryClient.invalidateQueries({ queryKey: ['platform-data'] });
      } finally {
        setWorkspaceDataRefreshing(false);
      }
    },
  });

  const switchWorkspace = async (id: string) => {
    setActionError('');
    try {
      await switchMutation.mutateAsync(id);
    } catch {
      setActionError('工作空间切换失败，请稍后重试。');
    }
  };

  return (
    <div className="page-card">
      <OperationProgress active={switchMutation.isPending} title="正在切换工作空间" />
      <PageHeader
        eyebrow="工作空间"
        title="工作空间切换"
        
      />
      {actionError && <div className="state-page error" role="alert">{actionError}</div>}
      {selectedWorkspace && <div className="metric-card"><span>当前工作空间</span><strong>{selectedWorkspace.name}</strong></div>}

      <section className="table-panel">
        <div className="table-heading"><strong>可选工作空间</strong></div>
        {workspacesQuery.isLoading && <OperationProgress title="正在加载工作空间..." />}
        {workspacesQuery.isError && !workspacesQuery.isLoading && <div className="state-page error" role="alert">工作空间暂时无法加载，请稍后重试。</div>}
        {!workspacesQuery.isLoading && !workspacesQuery.isError && workspacesQuery.data?.length === 0 && <div className="empty" role="status">暂无可用工作空间</div>}
        {!workspacesQuery.isLoading && !workspacesQuery.isError && workspacesQuery.data && workspacesQuery.data.length > 0 && (
          <table>
            <thead><tr><th>名称</th><th>时区</th><th>角色</th><th>操作</th></tr></thead>
            <tbody>
              {workspacesQuery.data.map((workspace) => (
                <tr key={workspace.id}>
                  <td>{workspace.name}</td>
                  <td>{workspace.timezone}</td>
                  <td>{workspace.role}</td>
                  <td>
                    <button
                      className="btn outline"
                      onClick={() => void switchWorkspace(workspace.id)}
                      disabled={switchMutation.isPending || selectedWorkspace?.id === workspace.id}
                    >
                      {selectedWorkspace?.id === workspace.id ? '当前空间' : '切换工作空间'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
