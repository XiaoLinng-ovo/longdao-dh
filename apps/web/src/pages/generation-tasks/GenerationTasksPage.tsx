import { useFailureState } from '../../app/useFailureFeedback';
import { ShotRetrySummary } from '../../components/ShotRetrySummary';
import { generationShotRetry, type ShotRetryPlan } from '../../services/generation-shot-retry';
import { creativeRecoveryApi } from '../../services/creative-recovery-api';
import { OperationProgress } from '../../components/OperationProgress';
import { Fragment, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Check, Copy, Headphones } from 'lucide-react';
import {NativeSpeechReviewDialog} from './NativeSpeechReviewDialog';
import {AppealEntry} from '../appeals/AppealEntry';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { dataQueryKeys } from '../../services/data/query-hooks';
import { usePlatformDataContext } from '../../services/data/platform-data-provider';
import type { GenerationVersion,GenerationTask } from '../../features/workspace/types';
import { GenerationProgress } from '../../components/GenerationStatus';
import { taskFailure, taskStatusLabels } from './task-failure';
import { GenerationOutputSummary } from './GenerationOutputSummary';
import { watchGenerationArchive } from '../../app/useGenerationArchiveNotifications';
import { useResourceScope } from '../resource-center/useSavedResourceAssets';
import { fissionBatchApi, type BatchPlan } from '../../services/fission-batch-api';
import '../content-fission/fission-batch.css';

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

function TaskIdentifier({ id }: { id: string }) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(id);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
  };

  return (
    <div className="generation-task-identifier">
      <span className="generation-task-id">{id}</span>
      <button className="btn ghost generation-copy-id" type="button" aria-label={`复制任务 ID：${id}`} title={copyState === 'copied' ? '已复制任务 ID' : '复制任务 ID'} onClick={() => void copy()}>
        {copyState === 'copied' ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
      </button>
      <span className={`generation-copy-feedback${copyState === 'failed' ? ' error' : ''}`} role={copyState === 'idle' ? undefined : 'status'} aria-live="polite">
        {copyState === 'copied' ? '已复制' : copyState === 'failed' ? '复制失败，请选择完整 ID 手动复制' : ''}
      </span>
    </div>
  );
}

export function GenerationTasksPage() {
  const { client } = usePlatformDataContext();
  const archiveScope=useResourceScope();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const linkedTaskId = searchParams.get('taskId');
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(linkedTaskId);
  const linkedTask = useQuery({queryKey:[...generationTasksKey,'linked',linkedTaskId],
    queryFn:()=>client.generationTasks.get(linkedTaskId!),enabled:Boolean(linkedTaskId),
    refetchInterval:query=>['queued','running'].includes(query.state.data?.status??'')?3000:false});
  useEffect(()=>{setExpandedTaskId(linkedTaskId);},[linkedTaskId]);
  const [typeFilter, setTypeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);
  const [retryPlan, setRetryPlan] = useState<{ batchId: string; plan: BatchPlan } | null>(null);
  const [creativeRecovery, setCreativeRecovery] = useState<{ task: GenerationTask; requestIds: string[] } | null>(null);
  const [creativeRiskAccepted, setCreativeRiskAccepted] = useState(false);
  const creativeRecoveryDialog=useRef<HTMLElement>(null);
  const creativeRecoveryPending=useRef(false);
  const [shotRetryPlan,setShotRetryPlan]=useState<{taskId:string;plan:ShotRetryPlan & {operationId:string}}|null>(null);
  const shotRetryDialog=useRef<HTMLElement>(null);
  const shotRetryPending=useRef(false);
  useEffect(()=>{
    if(!shotRetryPlan&&!creativeRecovery)return;
    const previous=document.activeElement as HTMLElement|null;
    const dialog=shotRetryPlan?shotRetryDialog.current:creativeRecoveryDialog.current;
    const controls=()=>Array.from(dialog?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled)')??[]);
    controls()[0]?.focus();
    const onKey=(event:KeyboardEvent)=>{
      if(event.key==='Escape'&&!shotRetryPending.current&&!creativeRecoveryPending.current){event.preventDefault();setShotRetryPlan(null);setCreativeRecovery(null);}
      if(event.key==='Tab'){
        const buttons=controls(),first=buttons[0],last=buttons.at(-1);
        if(!first){event.preventDefault();return;}
        if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
        else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
      }
    };
    document.addEventListener('keydown',onKey);
    return()=>{document.removeEventListener('keydown',onKey);previous?.focus();};
  },[shotRetryPlan,creativeRecovery]);
  const [nativeReviewTask,setNativeReviewTask]=useState<GenerationTask|null>(null);
  const [retryError, setRetryError] = useFailureState('任务操作', true);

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
    enabled:!linkedTaskId,
    refetchInterval:query=>query.state.data?.some(task=>['queued','running'].includes(task.status))?3000:false,
  });
  const observedTasks=(linkedTaskId?(linkedTask.data?[linkedTask.data]:[]):listQuery.data??[])
    .filter(task=>['product-video','batch-fission'].includes(task.type)&&['queued','running'].includes(task.status)).map(task=>task.id).sort().join(',');
  useEffect(()=>{for(const id of observedTasks.split(',').filter(Boolean))watchGenerationArchive(id,archiveScope);},[observedTasks,archiveScope]);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: generationTasksKey });
  };

  const cancelMutation = useMutation({
    mutationFn: (id: string) => client.generationTasks.cancel(id),
    onSuccess: invalidate,
  });

  const retryMutation = useMutation({
    mutationFn: async (id: string) => {
      const task=(linkedTaskId?linkedTask.data?[linkedTask.data]:[]:listQuery.data??[]).find(t=>t.id===id);
      if(task?.parameters?.renderMode==='ai-original'&&task.type!=='storyboard'){
        const plan=await generationShotRetry.plan(id);setShotRetryPlan({taskId:id,plan});return;
      }
      return client.generationTasks.retry(id);
    },
    onSuccess: invalidate,
  });

  const shotRetryCommitMutation=useMutation({
    mutationFn:({taskId,plan}:{taskId:string;plan:ShotRetryPlan & {operationId:string}})=>generationShotRetry.commit(taskId,plan.operationId),
    onSuccess:()=>{setShotRetryPlan(null);setRetryError('');invalidate();},
    onError:error=>setRetryError(error instanceof Error?error.message:'片段重试提交失败'),
  });

  shotRetryPending.current=shotRetryCommitMutation.isPending;

  const batchRetryMutation = useMutation({
    mutationFn: async ({ batchId, itemId }: { batchId: string; itemId: string }) => {
      const plan = await fissionBatchApi.plan(batchId, 'retry', [itemId], crypto.randomUUID());
      return { batchId, plan };
    },
    onSuccess: (result) => {
      if(!result.plan.specs.length){setRetryPlan(null);setRetryError(result.plan.skipped.map(item=>item.reason).join('；')||'没有可恢复的失败任务，请刷新任务状态');return;}
      setRetryError(''); setRetryPlan(result);
    },
    onError: (error) => setRetryError(error instanceof Error ? error.message : '批次重试计划创建失败'),
  });
  const batchRetryCommitMutation = useMutation({
    mutationFn: ({ batchId, operationId }: { batchId: string; operationId: string }) => fissionBatchApi.commit(batchId, operationId),
    onSuccess: () => { setRetryPlan(null); setRetryError(''); invalidate(); },
    onError: (error) => setRetryError(error instanceof Error ? error.message : '批次重试提交失败'),
  });

  const tasks = linkedTaskId ? linkedTask.data ? [linkedTask.data] : [] : listQuery.data ?? [];
  const resumeTask = (task: GenerationTask) => task.batchId && task.batchItemId
    ? batchRetryMutation.mutate({ batchId: task.batchId, itemId: task.batchItemId })
    : retryMutation.mutate(task.id);
  const creativeRecoveryPlanMutation = useMutation({
    mutationFn: async (task: GenerationTask) => ({ task, ...await creativeRecoveryApi.plan(task.id) }),
    onSuccess: result => {
      if (!result.requestIds.length) { resumeTask(result.task); return; }
      setCreativeRiskAccepted(false); setCreativeRecovery(result);
    },
    onError: error => setRetryError(error instanceof Error ? error.message : '恢复计划读取失败'),
  });
  const creativeRecoveryCommitMutation = useMutation({
    mutationFn: async (recovery: NonNullable<typeof creativeRecovery>) => {
      await creativeRecoveryApi.acknowledge(recovery.task.id, recovery.requestIds);
      return recovery.task;
    },
    onSuccess: task => { setCreativeRecovery(null); setRetryError(''); resumeTask(task); },
    onError: error => setRetryError(error instanceof Error ? error.message : '恢复授权失败'),
  });
  creativeRecoveryPending.current=creativeRecoveryCommitMutation.isPending;
  const hasNextPage = !linkedTaskId && tasks.length >= PAGE_SIZE;
  const hasPreviousPage = !linkedTaskId && page > 1;
  const displayedQuery=linkedTaskId?linkedTask:listQuery;
  const resetToFirstPage = () => setPage(1);

  return (
    <div className="page-card run-monitor generation-tasks-page">
      <OperationProgress active={cancelMutation.isPending || retryMutation.isPending || batchRetryMutation.isPending || batchRetryCommitMutation.isPending} title="正在更新生成任务" />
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

      {displayedQuery.isLoading && <OperationProgress title="正在加载生成任务..." />}
      {displayedQuery.isError && !displayedQuery.isLoading && <div className="state-page error" role="alert">生成任务暂时无法加载，请稍后重试。</div>}
      {!displayedQuery.isLoading && !displayedQuery.isError && tasks.length === 0 && <div className="state-page">暂无生成任务。</div>}

      {tasks.length > 0 && (
        <div className="table-panel">
          <table className="generation-task-table">
            <colgroup>
              <col className="generation-col-id" />
              <col className="generation-col-type" />
              <col className="generation-col-status" />
              <col className="generation-col-progress" />
              <col className="generation-col-output" />
              <col className="generation-col-updated" />
              <col className="generation-col-actions" />
            </colgroup>
            <thead>
              <tr>
                <th>商品 / 视频</th>
                <th>类型</th>
                <th>状态</th>
                <th>进度</th>
                <th>结果</th>
                <th>更新时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {tasks.map((task) => (
                <Fragment key={task.id}>
                  <tr data-run-state={task.status}>
                    <td><strong>{task.productName || '未关联商品'}</strong><div>{task.videoTitle || '未关联参考视频'}</div><TaskIdentifier id={task.id} /></td>
                    <td><span title={task.type}>{TASK_TYPE_OPTIONS.find(option => option.value === task.type)?.label ?? task.type}</span></td>
                    <td><span className={'tag ' + (task.status === 'failed' ? 'warning' : '')}>{taskStatusLabels[task.status] ?? '未知状态'}</span></td>
                    <td><GenerationProgress value={task.progress} status={task.status} progressInfo={task.progressInfo} /></td>
                    <td>{task.status === 'failed' ? taskFailure(task).message : task.outputAssetId ? '结果已保存' : '—'}</td>
                    <td>{new Date(task.updatedAt).toLocaleString('zh-CN')}</td>
                    <td><div className="run-actions">
                      <AppealEntry taskId={task.id}/>
                      <button className="btn ghost small" type="button" aria-expanded={expandedTaskId === task.id} onClick={() => setExpandedTaskId(expandedTaskId === task.id ? null : task.id)}>
                        {expandedTaskId === task.id ? '收起版本' : '查看版本'}
                      </button>
                      <button className="btn ghost small" type="button" onClick={() => cancelMutation.mutate(task.id)} disabled={!['queued', 'running'].includes(task.status)}>撤销</button>
                      {task.nativeShotsAvailable&&<button className="btn ghost small" type="button" onClick={()=>setNativeReviewTask(task)}><Headphones size={16}/>查看已生成镜头</button>}
                      <button className="btn ghost small" type="button" onClick={() => task.type === 'storyboard' && task.parameters?.creativePolicyVersion === 1
                        ? creativeRecoveryPlanMutation.mutate(task) : resumeTask(task)} disabled={task.status !== 'failed' || task.batchDeleted || taskFailure(task).blocked || batchRetryMutation.isPending || retryMutation.isPending || creativeRecoveryPlanMutation.isPending || creativeRecoveryCommitMutation.isPending || Boolean(creativeRecovery)} title={task.batchDeleted ? '创作记录已删除，无法重试' : taskFailure(task).blocked ? taskFailure(task).message : undefined}>重试</button>
                    </div></td>
                  </tr>
                  {expandedTaskId === task.id && (
                    <tr className="run-version-row">
                      <td colSpan={7}>
                        <dl className="generation-task-references">
                          <div><dt>输出资产 ID</dt><dd>{task.outputAssetId || '—'}</dd></div>
                          <div><dt>商品 ID</dt><dd>{task.productId || '—'}</dd></div>
                          <div><dt>素材 ID</dt><dd>{task.videoId || '—'}</dd></div>
                        </dl>
                        <GenerationVersionList taskId={task.id} />
                        {['product-video','batch-fission'].includes(task.type)&&<GenerationOutputSummary taskId={task.id}/>}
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

      {tasks.some((task) => task.status === 'failed') && (
        <section className="notice-panel error" role="alert">
          <div className="notice-panel-heading"><strong>错误任务</strong></div>
          <div className="generation-error-list">
            {tasks.filter((task) => task.status === 'failed').map((task) => (
              <article className="generation-error-item" key={task.id}>
                <div className="generation-error-meta">
                  <span className="generation-error-id">{task.productName || task.videoTitle || '未关联商品的任务'}</span>
                </div>
                <p>{taskFailure(task).message}</p>
                {['ORIGINAL_NATIVE_SCRIPT_MISMATCH','ORIGINAL_NATIVE_RECOGNITION_UNCERTAIN'].includes(task.errorCode??'')&&task.status==='failed'&&!task.batchDeleted&&<button className="btn outline small" type="button" onClick={()=>setNativeReviewTask(task)}><Headphones size={16}/>核听原声</button>}
                {task.videoConfigurationUpdated ? <p>此错误发生后视频配置已有更新，历史失败不代表新配置的执行结果。</p> : null}
              </article>
            ))}
          </div>
        </section>
      )}

      {(cancelMutation.isError || retryMutation.isError || retryError) && <div className="toast error" role="status">{retryError || (retryMutation.error instanceof Error ? retryMutation.error.message : cancelMutation.error instanceof Error ? cancelMutation.error.message : '操作失败，请稍后重试')}</div>}
      {nativeReviewTask&&<NativeSpeechReviewDialog key={nativeReviewTask.id} taskId={nativeReviewTask.id} onClose={()=>{setNativeReviewTask(null);invalidate();}} onResume={()=>{
        const task=nativeReviewTask;setNativeReviewTask(null);invalidate();
        if(task.batchId&&task.batchItemId)batchRetryMutation.mutate({batchId:task.batchId,itemId:task.batchItemId});else retryMutation.mutate(task.id);
      }}/>}
      {shotRetryPlan&&<div className="batch-modal-backdrop"><section ref={shotRetryDialog} role="dialog" aria-modal="true" aria-labelledby="shot-retry-title" className="batch-plan-dialog">
        <h3 id="shot-retry-title">确认重试失败片段</h3><ShotRetrySummary plans={[shotRetryPlan.plan]}/>
        <footer><button type="button" className="btn outline" disabled={shotRetryCommitMutation.isPending} onClick={()=>setShotRetryPlan(null)}>取消</button><button type="button" className="btn primary" disabled={shotRetryCommitMutation.isPending} onClick={()=>shotRetryCommitMutation.mutate(shotRetryPlan)}>确认并开始</button></footer>
      </section></div>}
      {creativeRecovery && <div className="batch-modal-backdrop"><section ref={creativeRecoveryDialog} role="dialog" aria-modal="true" aria-labelledby="creative-recovery-title" className="batch-plan-dialog">
        <h3 id="creative-recovery-title">确认重新请求创意模型</h3>
        <p>上次请求超时或响应丢失，网关可能仍已执行并计费。本次重新请求可能产生重复费用，原请求记录将保留。</p>
        <label><input type="checkbox" checked={creativeRiskAccepted} disabled={creativeRecoveryCommitMutation.isPending} onChange={event => setCreativeRiskAccepted(event.target.checked)} />我已核查已有结果，并接受重新请求可能产生的重复费用</label>
        <footer><button autoFocus className="btn outline" type="button" disabled={creativeRecoveryCommitMutation.isPending} onClick={() => setCreativeRecovery(null)}>取消</button>
          <button className="btn primary" type="button" disabled={!creativeRiskAccepted || creativeRecoveryCommitMutation.isPending} onClick={() => creativeRecoveryCommitMutation.mutate(creativeRecovery)}>授权重新请求</button></footer>
      </section></div>}
      {retryPlan && <div className="batch-modal-backdrop"><section role="dialog" aria-modal="true" aria-labelledby="generation-retry-title" className="batch-plan-dialog">
        <h3 id="generation-retry-title">确认恢复失败任务</h3>
        <p>是否继续恢复失败任务？</p>
        <footer><button className="btn outline" type="button" disabled={batchRetryCommitMutation.isPending} onClick={() => setRetryPlan(null)}>取消</button>
          <button className="btn primary" type="button" disabled={!retryPlan.plan.specs.length || batchRetryCommitMutation.isPending} onClick={() => batchRetryCommitMutation.mutate({ batchId: retryPlan.batchId, operationId: retryPlan.plan.operationId })}>确认并开始</button></footer>
      </section></div>}
    </div>
  );
}
