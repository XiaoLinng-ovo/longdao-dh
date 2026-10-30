import { OperationProgress } from '../../components/OperationProgress';
import { Fragment, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { dataQueryKeys } from '../../services/data/query-hooks';
import { usePlatformDataContext } from '../../services/data/platform-data-provider';
import type { GenerationVersion } from '../../features/workspace/types';
import { GenerationProgress, GenerationStatus } from '../../components/GenerationStatus';

const generationTasksKey = ['platform-data', 'generation-tasks'] as const;

function upstreamHookOf(version: GenerationVersion): string {
  const upstream = version.parameters?.upstreamAnalysis;
  if (!upstream || typeof upstream !== 'object' || Array.isArray(upstream)) return '';
  const hook = (upstream as Record<string, unknown>).hook;
  return typeof hook === 'string' ? hook.trim() : '';
}

function versionSummary(version: GenerationVersion): string {
  const structured = version.parameters?.aiStructuredOutput;
  if (structured && typeof structured === 'object' && !Array.isArray(structured)) {
    const record = structured as Record<string, unknown>;
    const title = record.title ?? record.name;
    if (typeof title === 'string' && title.trim()) return title.trim();
  }
  const text = version.parameters?.aiText;
  if (typeof text === 'string' && text.trim()) return text.trim().slice(0, 120);
  return '—';
}

function GenerationVersionList({ taskId }: { taskId: string }) {
  const { client } = usePlatformDataContext();
  const versionsQuery = useQuery({
    queryKey: [...generationTasksKey, taskId, 'versions'],
    queryFn: () => client.generationTasks.versions(taskId),
  });
  const versions = versionsQuery.data ?? [];

  if (versionsQuery.isLoading) return <OperationProgress title="正在加载版本历史..." />;
  if (versionsQuery.isError) return <div className="state-page error" role="alert">版本历史加载失败。</div>;
  if (versions.length === 0) return <div className="state-page">该任务暂无版本记录。</div>;

  return (
    <div className="table-panel">
      <table>
        <thead>
          <tr>
            <th>版本</th>
            <th>来源</th>
            <th>上游分析钩子</th>
            <th>结果摘要</th>
            <th>创建时间</th>
          </tr>
        </thead>
        <tbody>
          {versions.map((version) => (
            <tr key={version.id}>
              <td>v{version.version}</td>
              <td>
                <span className={version.origin === 'manual-edit' ? 'tag warning' : 'tag'}>
                  {version.origin === 'manual-edit' ? '人工微调' : '模型生成'}
                </span>
              </td>
              <td>{upstreamHookOf(version) || '—'}</td>
              <td>{versionSummary(version)}</td>
              <td>{new Date(version.createdAt).toLocaleString('zh-CN')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type FilterCardOption = { value: string; label: string };

function FilterCardGroup({ label, value, options, testId, onChange }: { label: string; value: string; options: FilterCardOption[]; testId: string; onChange: (value: string) => void }) {
  return (
    <label className="selection-module" data-testid={`${testId}.group`}>
      <span className="selection-module-heading"><span>{label}</span></span>
      <select className="ui-select selection-module-select" aria-label={label} value={value} onChange={(event) => onChange(event.target.value)} data-testid={testId}>
        {options.map((option) => <option key={option.value || 'all'} value={option.value}>{option.label}</option>)}
      </select>

    </label>
  );
}

const TASK_TYPE_OPTIONS = [
  { value: '', label: '全部类型' },
  { value: 'frame-analysis', label: '镜头拆解' },
  { value: 'storyboard', label: '分镜脚本' },
  { value: 'product-video', label: '商品视频' },
  { value: 'batch-fission', label: '批量裂变' },
];

const TASK_STATUS_OPTIONS = [
  { value: '', label: '全部状态' },
  { value: 'queued', label: '排队中' },
  { value: 'running', label: '执行中' },
  { value: 'succeeded', label: '已完成' },
  { value: 'failed', label: '失败' },
  { value: 'cancelled', label: '已撤销' },
];

const PAGE_SIZE = 20;

export function GenerationTasksPage() {
  const { client } = usePlatformDataContext();
  const queryClient = useQueryClient();
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);

  const listInput = {
    page,
    pageSize: PAGE_SIZE,
    type: typeFilter || undefined,
    status: statusFilter || undefined,
  };

  const listQuery = useQuery({
    queryKey: dataQueryKeys.generationTasks(listInput),
    queryFn: () => client.generationTasks.list(listInput),
    placeholderData: (previous) => previous,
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
  const hasNextPage = tasks.length >= PAGE_SIZE;
  const hasPreviousPage = page > 1;
  const resetToFirstPage = () => setPage(1);

  return (
    <div className="page-card run-monitor generation-tasks-page">
      <OperationProgress active={cancelMutation.isPending || retryMutation.isPending} title="正在更新生成任务" />
      <div className="page-header">
        <div>
          <span className="eyebrow">生成任务</span>
          <h2>追踪并恢复 AI 生成任务</h2>

        </div>
      </div>

      <div className="filter-card">
        <div className="filter-row generation-filter-row">
          <FilterCardGroup
            label="任务类型"

            value={typeFilter}
            options={TASK_TYPE_OPTIONS}
            testId="generation.filter.type"
            onChange={(value) => { setTypeFilter(value); resetToFirstPage(); }}
          />
          <FilterCardGroup
            label="任务状态"

            value={statusFilter}
            options={TASK_STATUS_OPTIONS}
            testId="generation.filter.status"
            onChange={(value) => { setStatusFilter(value); resetToFirstPage(); }}
          />
          <span className="muted generation-filter-count">共 {tasks.length} 条本页记录</span>
        </div>
      </div>

      {listQuery.isLoading && <OperationProgress title="正在加载生成任务..." />}
      {listQuery.isError && !listQuery.isLoading && <div className="state-page error" role="alert">生成任务暂时无法加载，请稍后重试。</div>}
      {!listQuery.isLoading && !listQuery.isError && tasks.length === 0 && <div className="state-page">暂无生成任务。</div>}

      {tasks.length > 0 && (
        <div className="table-panel">
          <table className="generation-task-table">
            <colgroup>
              <col className="generation-col-id" />
              <col className="generation-col-type" />
              <col className="generation-col-status" />
              <col className="generation-col-progress" />
              <col className="generation-col-source" />
              <col className="generation-col-output" />
              <col className="generation-col-updated" />
              <col className="generation-col-actions" />
            </colgroup>
            <thead>
              <tr>
                <th>任务 ID</th>
                <th>类型</th>
                <th>状态</th>
                <th>进度</th>
                <th>商品 / 素材</th>
                <th>输出资产</th>
                <th>更新时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {tasks.map((task) => (
                <Fragment key={task.id}>
                  <tr data-run-state={task.status}>
                    <td><span className="generation-task-id" title={task.id}>{task.id}</span></td>
                    <td><span title={task.type}>{TASK_TYPE_OPTIONS.find(option => option.value === task.type)?.label ?? task.type}</span></td>
                    <td><GenerationStatus status={task.status} /></td>
                    <td><GenerationProgress value={task.progress} status={task.status} progressInfo={task.progressInfo} /></td>
                    <td>
                      <div>{task.productId || '—'}</div>
                      <small>{task.videoId || ''}</small>
                    </td>
                    <td>{task.outputAssetId || '—'}</td>
                    <td>{new Date(task.updatedAt).toLocaleString('zh-CN')}</td>
                    <td><div className="run-actions">
                      <button className="btn ghost small" type="button" aria-expanded={expandedTaskId === task.id} onClick={() => setExpandedTaskId(expandedTaskId === task.id ? null : task.id)}>
                        {expandedTaskId === task.id ? '收起版本' : '查看版本'}
                      </button>
                      <button className="btn ghost small" type="button" onClick={() => cancelMutation.mutate(task.id)} disabled={!['queued', 'running'].includes(task.status)}>撤销</button>
                      <button className="btn ghost small" type="button" onClick={() => retryMutation.mutate(task.id)} disabled={task.status !== 'failed'}>重试</button>
                    </div></td>
                  </tr>
                  {expandedTaskId === task.id && (
                    <tr className="run-version-row">
                      <td colSpan={8}>
                        <GenerationVersionList taskId={task.id} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(hasNextPage || hasPreviousPage) && (
        <div className="product-pagination">
          <span>第 {page} 页</span>
          <div className="inline-actions">
            <button className="btn outline small" type="button" disabled={!hasPreviousPage} onClick={() => setPage((current) => Math.max(1, current - 1))} data-testid="generation.page.prev">上一页</button>
            <button className="btn outline small" type="button" disabled={!hasNextPage} onClick={() => setPage((current) => current + 1)} data-testid="generation.page.next">下一页</button>
          </div>
        </div>
      )}

      {tasks.some((task) => task.errorMessage) && (
        <section className="notice-panel error" role="alert">
          <div className="notice-panel-heading"><strong>错误任务</strong></div>
          <div className="generation-error-list">
            {tasks.filter((task) => task.errorMessage).map((task) => (
              <article className="generation-error-item" key={task.id}>
                <div className="generation-error-meta">
                  <span className="generation-error-id">{task.id}</span>
                  <span className="generation-error-code">{task.errorCode || 'TASK_FAILED'}</span>
                </div>
                <p>{task.errorMessage}</p>
              </article>
            ))}
          </div>
        </section>
      )}

      {(cancelMutation.isError || retryMutation.isError) && <div className="toast error" role="status">操作失败，请稍后重试</div>}
    </div>
  );
}
