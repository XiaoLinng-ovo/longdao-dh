import { useFailureState } from '../../app/useFailureFeedback';
import { useOperationFeedback } from '../../components/useOperationFeedback';
import { OperationProgress } from '../../components/OperationProgress';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PageHeader } from '../../components/PageHeader';
import { platformDataClient } from '../../services/data/platform-data-client';
import type { PromptKind, PromptTemplate, PromptTemplateCreateInput } from '../../features/workspace/types';

const kindLabels: Record<PromptKind, string> = {
  'frame-analysis': '镜头拆解',
  'storyboard': '分镜脚本',
  'product-video': '成品视频',
  'batch-fission': '批量裂变',
  'review': '人工审核',
};

function formatDate(value: string): string {
  return new Date(value).toLocaleString('zh-CN', { hour12: false });
}


type PromptChoice = { value: string; label: string };

function PromptChoiceCards({
  label, value, options, onChange, testIdPrefix, ariaLabel,
}: {
  label: string;
  value: string;
  options: PromptChoice[];
  onChange(value: string): void;
  testIdPrefix: string;
  ariaLabel: string;
}) {
  return (
    <label className="selection-module prompt-choice-field" aria-label={ariaLabel} data-testid={`${testIdPrefix}.group`}>
      <span className="selection-module-heading"><span>{label}</span></span>
      <select className="ui-select selection-module-select" aria-label={label} data-testid={testIdPrefix} value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
      
    </label>
  );
}

export function PromptManagementPage() {
  const { operation, run } = useOperationFeedback();
  const [templates, setTemplates] = useState<PromptTemplate[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useFailureState('提示词管理', true);
  const [kind, setKind] = useState<PromptKind | ''>('');
  const [status, setStatus] = useState<'active' | 'archived' | ''>('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<PromptTemplate | null>(null);
  const [detailError, setDetailError] = useFailureState('提示词管理', true);
  const [detailRevision, setDetailRevision] = useState(0);
  const [draft, setDraft] = useState<PromptTemplateCreateInput>({ name: '', kind: 'product-video', systemPrompt: '', userPrompt: '', variables: [], changelog: '初始版本' });
  const [versionDraft, setVersionDraft] = useState<PromptTemplateCreateInput>({ name: '', kind: 'product-video', systemPrompt: '', userPrompt: '', variables: [], changelog: '迭代版本' });
  const createTemplateRef = useRef<HTMLElement>(null);
  const filtersRef = useRef({ kind, status });
  filtersRef.current = { kind, status };
  const listRevision = useRef(0);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; listRevision.current++; };
  }, []);

  const load = useCallback(async (preferredId?: string) => {
    if (!mounted.current) return;
    const revision = ++listRevision.current;
    const filters = filtersRef.current;
    const isCurrent = () => mounted.current && revision === listRevision.current
      && filters.kind === filtersRef.current.kind && filters.status === filtersRef.current.status;
    setLoading(true);
    setError('');
    try {
      const items = await platformDataClient.prompts.list({ kind: filters.kind || undefined, status: filters.status || undefined, empty: false });
      if (!isCurrent()) return;
      setTemplates(items);
      setSelectedId((current) => {
        if (preferredId && items.some((item) => item.id === preferredId)) return preferredId;
        return items.some((item) => item.id === current) ? current : items[0]?.id ?? null;
      });
    } catch {
      if (isCurrent()) setError('提示词模板暂时无法加载，请稍后重试。');
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, kind, status]);

  const selectedSummary = templates.find((item) => item.id === selectedId) ?? null;
  const detailId = selectedSummary?.id;
  useEffect(() => {
    let active = true;
    setDetail(null);
    setDetailError('');
    if (detailId) {
      void platformDataClient.prompts.get(detailId).then((item) => {
        if (active) setDetail(item);
      }).catch(() => {
        if (active) setDetailError('模板详情加载失败，请重试。');
      });
    }
    return () => { active = false; };
  }, [detailId, detailRevision]);
  const selected = detail?.id === detailId ? detail : null;
  const latestVersion = useMemo(() => {
    const versions = [...(selected?.versions ?? []), ...(selected?.latestVersion ? [selected.latestVersion] : [])];
    return versions.sort((a, b) => b.version - a.version)[0];
  }, [selected]);

  const create = async () => {
    if (!draft.name.trim()) return;
    setError('');
    try {
      const created = await platformDataClient.prompts.create({ ...draft, name: draft.name.trim() });
      await load(created.id);
      setDraft({ name: '', kind: 'product-video', systemPrompt: '', userPrompt: '', variables: [], changelog: '初始版本' });
    } catch {
      setError('创建提示词模板失败，请稍后重试。');
    }
  };

  const archive = async (id: string) => {
    try {
      await platformDataClient.prompts.update(id, { status: 'archived' });
      await load();
      setDetailRevision((value) => value + 1);
    } catch {
      setError('归档模板失败，请稍后重试。');
    }
  };

  const remove = async (id: string) => {
    try {
      await platformDataClient.prompts.remove(id);
      setSelectedId(null);
      await load();
    } catch {
      setError('删除模板失败，请稍后重试。');
    }
  };

  const createVersion = async () => {
    if (!selected) return;
    try {
      await platformDataClient.prompts.createVersion(selected.id, {
        systemPrompt: versionDraft.systemPrompt,
        userPrompt: versionDraft.userPrompt,
        variables: versionDraft.variables,
        changelog: versionDraft.changelog,
      });
      await load();
      setDetailRevision((value) => value + 1);
      setVersionDraft({ name: '', kind: 'product-video', systemPrompt: '', userPrompt: '', variables: [], changelog: '迭代版本' });
    } catch {
      setError('创建提示词版本失败，请稍后重试。');
    }
  };

  const variablesText = latestVersion?.variables?.join(', ') ?? '';
  const scrollToCreateTemplate = () => {
    createTemplateRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    window.setTimeout(() => createTemplateRef.current?.querySelector<HTMLInputElement>('input')?.focus(), 250);
  };

  return <>
    <OperationProgress active={loading || Boolean(operation)} title={operation || '正在加载提示词模板'} />
    <PageHeader
      eyebrow="提示词管理"
      title="统一维护生成链路中的提示词版本"
      
      actions={<button className="btn primary" onClick={scrollToCreateTemplate}>新建模板</button>}
    />
    <div className="filter-card">
      <div className="filter-row prompt-filter-row">
        <PromptChoiceCards
          label="类型"
          value={kind}
          options={[
            { value: '', label: '全部类型' },
            ...Object.entries(kindLabels).map(([value, label]) => ({ value, label })),
          ]}
          onChange={(value) => setKind(value as PromptKind | '')}
          testIdPrefix="prompt.filter.kind"
          ariaLabel="提示词类型"
        />
        <PromptChoiceCards
          label="状态"
          value={status}
          options={[
            { value: '', label: '全部状态' },
            { value: 'active', label: '启用' },
            { value: 'archived', label: '已归档' },
          ]}
          onChange={(value) => setStatus(value as 'active' | 'archived' | '')}
          testIdPrefix="prompt.filter.status"
          ariaLabel="提示词状态"
        />
        <span className="status cyan prompt-filter-status">{loading ? '加载中' : '已加载 ' + templates.length + ' 个模板'}</span>
      </div>
    </div>
    {error && <div className="task-error" role="alert">{error}</div>}
    <div className="dashboard-grid lower">
      <section className="card">
        <div className="card-header"><div><h3>提示词模板列表</h3></div></div>
        <div className="card-body">
          {templates.length ? templates.map((item) => (
            <button key={item.id} className={'prompt-row ' + (selectedId === item.id ? 'on' : '')} onClick={() => setSelectedId(item.id)}>
              <b>{item.name}</b>
              <span>{kindLabels[item.kind]}</span>
              <span className={'status ' + (item.status === 'active' ? 'green' : 'gray')}>{item.status === 'active' ? '启用' : '已归档'}</span>
            </button>
          )) : <div className="empty" role="status">暂无提示词模板</div>}
        </div>
      </section>
      <section className="card">
        <div className="card-header"><div><h3>模板详情与最新版本</h3><span>{latestVersion ? 'v' + latestVersion.version : selectedSummary ? '详情加载中' : '请选择模板'}</span></div></div>
        <div className="card-body">
          {detailError && <div role="alert">{detailError}<button className="btn outline" onClick={() => setDetailRevision((value) => value + 1)}>重试</button></div>}
          {selected ? <>
            <p className="prompt-meta"><strong>{selected.name}</strong> · {kindLabels[selected.kind]} · 更新于 {formatDate(selected.updatedAt)}</p>
            <h4>系统提示词</h4>
            <pre className="prompt-pre">{latestVersion?.systemPrompt ?? '暂无'}</pre>
            <h4>用户提示词</h4>
            <pre className="prompt-pre">{latestVersion?.userPrompt ?? '暂无'}</pre>
            <h4>变量</h4>
            <p className="prompt-meta">{variablesText || '无变量'}</p>
            <div className="page-actions">
              {selected.status === 'active' && <button className="btn outline" onClick={() => void run('正在归档模板', () => archive(selected.id))} disabled={Boolean(operation)}>归档模板</button>}
              <button className="btn outline danger" onClick={() => void run('正在删除模板', () => remove(selected.id))} disabled={Boolean(operation)}>删除模板</button>
            </div>
          </> : !detailError && <div className="empty" role="status">{selectedSummary ? '正在加载模板详情' : '选择模板查看详情'}</div>}
        </div>
      </section>
    </div>
    <section className="card">
      <div className="card-header"><div><h3>创建提示词新版本</h3></div></div>
      <div className="card-body form-grid">
        <label className="span-2">系统提示词<textarea value={versionDraft.systemPrompt} onChange={(event) => setVersionDraft({ ...versionDraft, systemPrompt: event.target.value })} rows={3} /></label>
        <label className="span-2">用户提示词<textarea value={versionDraft.userPrompt} onChange={(event) => setVersionDraft({ ...versionDraft, userPrompt: event.target.value })} rows={3} /></label>
        <label>变量<input value={versionDraft.variables?.join(', ') ?? ''} onChange={(event) => setVersionDraft({ ...versionDraft, variables: event.target.value.split(',').map((item) => item.trim()).filter(Boolean) })} /></label>
        <label>变更说明<input value={versionDraft.changelog ?? ''} onChange={(event) => setVersionDraft({ ...versionDraft, changelog: event.target.value })} /></label>
        <div className="page-actions span-2"><button className="btn" onClick={() => void run('正在创建提示词新版本', createVersion)} disabled={!selected || Boolean(operation)}>创建新版本</button></div>
      </div>
    </section>

    <section className="card" ref={createTemplateRef}>
      <div className="card-header"><div><h3>新建提示词模板</h3></div></div>
      <div className="card-body form-grid">
        <label>模板名称<input value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
        <PromptChoiceCards
          label="模板类型"
          value={draft.kind}
          options={Object.entries(kindLabels).map(([value, label]) => ({ value, label }))}
          onChange={(value) => setDraft({ ...draft, kind: value as PromptKind })}
          testIdPrefix="prompt.draft.kind"
          ariaLabel="新建模板类型"
        />
        <label className="span-2">系统提示词<textarea value={draft.systemPrompt} onChange={(event) => setDraft({ ...draft, systemPrompt: event.target.value })} rows={3} /></label>
        <label className="span-2">用户提示词<textarea value={draft.userPrompt} onChange={(event) => setDraft({ ...draft, userPrompt: event.target.value })} rows={3} /></label>
        <label>变量<input value={draft.variables?.join(', ') ?? ''} onChange={(event) => setDraft({ ...draft, variables: event.target.value.split(',').map((item) => item.trim()).filter(Boolean) })} /></label>
        <label>变更说明<input value={draft.changelog ?? ''} onChange={(event) => setDraft({ ...draft, changelog: event.target.value })} /></label>
        <div className="page-actions span-2"><button className="btn primary" onClick={() => void run('正在新建提示词模板', create)} disabled={!draft.name.trim() || Boolean(operation)}>创建模板</button></div>
      </div>
    </section>
  </>;
}
