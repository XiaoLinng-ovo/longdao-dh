import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Workflow, WorkflowStepRecord } from '@longdao/contracts';
import { dataQueryKeys, useWorkflowQuery, useWorkflowsQuery } from '../../services/data/query-hooks';
import { usePlatformDataContext } from '../../services/data/platform-data-provider';

const statusLabel: Record<string, string> = {
  draft: '草稿',
  running: '运行中',
  succeeded: '成功',
  failed: '失败',
  cancelled: '已取消',
};

const stepStatusLabel: Record<string, string> = {
  pending: '待执行',
  running: '执行中',
  succeeded: '已完成',
  failed: '失败',
  skipped: '已跳过',
};

function formatDate(value: string): string {
  return new Date(value).toLocaleString('zh-CN', { hour12: false });
}

const corePipeline = ['product', 'video', 'fission', 'adflow'];

const workflowTypeOptions = [
  { value: 'core-pipeline', title: '核心链路', description: '选品 → 素材 → 裂变 → 投流' },
  { value: 'campaign-review', title: '投流审核链路', description: '核心链路 + 数据复盘审核' },
  { value: 'fission', title: '内容裂变', description: '直接生成多版本内容素材' },
  { value: 'adflow', title: '智能投流', description: '直接进入投流执行与止损' },
] as const;


function defaultStepsForType(type: string): string[] {
  const known: Record<string, string[]> = {
    'core-pipeline': corePipeline,
    'campaign-review': [...corePipeline, 'analysis'],
    fission: ['fission'],
    adflow: ['adflow'],
  };
  return known[type] ?? corePipeline;
}

function currentStep(workflow: Workflow): WorkflowStepRecord | undefined {
  return workflow.steps?.find((step) => step.id === workflow.currentStepId)
    ?? workflow.steps?.find((step) => step.status === 'running')
    ?? workflow.steps?.find((step) => step.status === 'pending');
}

export function WorkflowCenterPage() {
  const { client } = usePlatformDataContext();
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [actingId, setActingId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [createType, setCreateType] = useState('core-pipeline');
  const [createProductId, setCreateProductId] = useState('');
  const [createVideoId, setCreateVideoId] = useState('');
  const [createError, setCreateError] = useState('');
  const workflowsQuery = useWorkflowsQuery();
  const workflows = workflowsQuery.data ?? [];
  const selectedIdResolved = selectedId ?? workflows[0]?.id ?? null;
  const workflowQuery = useWorkflowQuery(selectedIdResolved, { enabled: Boolean(selectedIdResolved) });
  const workflow = workflowQuery.data ?? workflows.find((item) => item.id === selectedIdResolved) ?? null;
  const step = workflow ? currentStep(workflow) : undefined;

  const refresh = async (workflowId: string) => {
    await queryClient.invalidateQueries({ queryKey: dataQueryKeys.workflows('all') });
    await queryClient.invalidateQueries({ queryKey: dataQueryKeys.workflow(workflowId) });
  };

  const createWorkflowMutation = useMutation({
    mutationFn: async () => {
      const steps = defaultStepsForType(createType).map((stepType) => ({ stepType }));
      return client.workflows.create({
        type: createType,
        productId: createProductId.trim() || undefined,
        videoId: createVideoId.trim() || undefined,
        steps,
      });
    },
    onSuccess: async (created) => {
      try {
        await client.workflows.start(created.id);
      } catch {
        // 启动失败时保留草稿，仍展示在工作流列表。
      }
      await refresh(created.id);
      setShowCreate(false);
      setCreateProductId('');
      setCreateVideoId('');
      setCreateError('');
      setSelectedId(created.id);
    },
    onError: () => setCreateError('创建工作流失败，请稍后重试。'),
  });

  const run = async (operation: 'start' | 'complete' | 'skip' | 'fail', id: string) => {
    setError('');
    setActingId(id);
    try {
      if (operation === 'start') await client.workflows.start(id);
      if (operation === 'complete' && step) await client.workflows.completeStep(step.id, { outputRefs: {} });
      if (operation === 'skip' && step) await client.workflows.skipStep(step.id);
      if (operation === 'fail' && step) await client.workflows.failStep(step.id, { errorCode: 'OPERATOR_FAILED', errorMessage: '人工失败' });
      await refresh(id);
    } catch {
      setError('工作流操作失败，请稍后重试。');
    } finally {
      setActingId(null);
    }
  };

  const visibleSteps = workflow?.steps ?? [];
  const actionableStep = workflow && step && workflow.status === 'running';

  return (
    <div className="page-card">
      <div className="page-header">
        <div>
          <span className="eyebrow">09 · 工作流中心</span>
          <h2>编排任务状态与步骤进度</h2>
          <p>查看创建者建联、内容生成、审批和投流编排的最新执行状态，并推进或失败当前步骤。</p>
        </div>
        <div className="page-actions">
          <button className="btn" onClick={() => { setShowCreate(!showCreate); setCreateError(''); }}>{showCreate ? '收起创建面板' : '新建核心链路工作流'}</button>
        </div>
      </div>

      {showCreate && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="card-header">
            <div><h3>新建核心链路工作流</h3><span>选择类型后创建并启动，默认步骤将按核心链路自动生成</span></div>
          </div>
          <div className="card-body">
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
              <div className="selection-card-field workflow-type-selector" data-testid="workflow.create.type.group">
                <div className="selection-card-heading"><span>工作流类型</span><small>选择后自动生成步骤</small></div>
                <div className="selection-card-grid workflow-type-grid" role="group" aria-label="工作流类型">
                  {workflowTypeOptions.map((option) => {
                    const selected = createType === option.value;
                    return <button key={option.value} type="button" className={`selection-card${selected ? ' selected' : ''}`} aria-pressed={selected} data-testid={`workflow.create.type.${option.value}`} onClick={() => setCreateType(option.value)}>
                      <span className="selection-card-icon" aria-hidden="true">{selected ? '✓' : '○'}</span>
                      <span className="selection-card-content"><strong>{option.title}</strong><small>{option.description}</small></span>
                    </button>;
                  })}
                </div>
                <select className="selection-card-compat" aria-label="工作流类型兼容选择器" value={createType} onChange={(event) => setCreateType(event.target.value)}>
                  {workflowTypeOptions.map((option) => <option key={option.value} value={option.value}>{option.title}</option>)}
                </select>
              </div>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12 }}>
                商品 ID（可选）
                <input value={createProductId} onChange={(event) => setCreateProductId(event.target.value)} placeholder="productId" style={{ border: '1px solid var(--gray-2)', borderRadius: 8, padding: '7px 10px', minWidth: 180 }} />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12 }}>
                视频素材 ID（可选）
                <input value={createVideoId} onChange={(event) => setCreateVideoId(event.target.value)} placeholder="videoId" style={{ border: '1px solid var(--gray-2)', borderRadius: 8, padding: '7px 10px', minWidth: 180 }} />
              </label>
            </div>
            {createError && <div className="state-page error" role="alert" style={{ padding: '18px 0' }}>{createError}</div>}
            <div className="page-actions" style={{ marginTop: 12 }}>
              <button className="btn" onClick={() => createWorkflowMutation.mutate()} disabled={createWorkflowMutation.isPending}>{createWorkflowMutation.isPending ? '创建中...' : '创建并启动'}</button>
              <button className="btn outline" onClick={() => { setShowCreate(false); setCreateError(''); }}>取消</button>
            </div>
          </div>
        </div>
      )}

      {workflowsQuery.isLoading && <div className="state-page" role="status">正在加载工作流...</div>}
      {workflowsQuery.isError && !workflowsQuery.isLoading && <div className="state-page error" role="alert">工作流暂时无法加载，请稍后重试。</div>}
      {!workflowsQuery.isLoading && !workflowsQuery.isError && workflows.length === 0 && <div className="state-page">暂无工作流任务。</div>}
      {error && <div className="state-page error" role="alert">{error}</div>}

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
              {workflows.map((item) => (
                <tr key={item.id} className={selectedIdResolved === item.id ? 'row-selected' : ''}>
                  <td><button className="link-button" onClick={() => setSelectedId(item.id)}>{item.id}</button></td>
                  <td>{item.type}</td>
                  <td>{statusLabel[item.status] ?? item.status}</td>
                  <td>{item.currentStepId ?? '—'}</td>
                  <td>{item.productId ?? '—'}</td>
                  <td>{item.videoId ?? '—'}</td>
                  <td>{formatDate(item.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {workflow && (
        <div className="dashboard-grid lower">
          <section className="card">
            <div className="card-header">
              <div><h3>工作流详情</h3><span>{workflow.id}</span></div>
            </div>
            <div className="card-body">
              <p className="prompt-meta">
                <strong>{workflow.type}</strong> · {statusLabel[workflow.status] ?? workflow.status} · 更新于 {formatDate(workflow.updatedAt)}
              </p>
              <dl className="metric-list">
                <div><dt>商品</dt><dd>{workflow.productId ?? '—'}</dd></div>
                <div><dt>视频素材</dt><dd>{workflow.videoId ?? '—'}</dd></div>
                <div><dt>投流计划</dt><dd>{workflow.campaignId ?? '—'}</dd></div>
                <div><dt>当前步骤</dt><dd>{step ? `${step.stepOrder}. ${step.stepType}` : '—'}</dd></div>
              </dl>
              <div className="page-actions">
                {workflow.status === 'draft' && <button className="btn" onClick={() => void run('start', workflow.id)} disabled={actingId === workflow.id}>启动工作流</button>}
                {actionableStep && <button className="btn" onClick={() => void run('complete', workflow.id)} disabled={actingId === workflow.id}>完成当前步骤</button>}
                {actionableStep && <button className="btn outline" onClick={() => void run('skip', workflow.id)} disabled={actingId === workflow.id}>跳过当前步骤</button>}
                {actionableStep && <button className="btn outline danger" onClick={() => void run('fail', workflow.id)} disabled={actingId === workflow.id}>失败当前步骤</button>}
              </div>
            </div>
          </section>

          <section className="card">
            <div className="card-header"><div><h3>执行步骤</h3><span>按顺序推进或人工介入</span></div></div>
            <div className="card-body">
              {visibleSteps.length ? visibleSteps.map((item) => (
                <div key={item.id} className="step-row">
                  <b>{item.stepOrder}. {item.stepType}</b>
                  <span className={'status ' + (item.status === 'succeeded' ? 'green' : item.status === 'failed' ? 'red' : item.status === 'running' ? 'cyan' : 'gray')}>{stepStatusLabel[item.status] ?? item.status}</span>
                  {item.errorMessage && <small>{item.errorMessage}</small>}
                </div>
              )) : <div className="empty" role="status">暂无可展示步骤，启动工作流后自动生成。</div>}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
