import { useFailureState } from '../../app/useFailureFeedback';
import { useOperationFeedback } from '../../components/useOperationFeedback';
import { OperationProgress } from '../../components/OperationProgress';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Save, Archive, ArchiveRestore, Trash2 } from 'lucide-react';
import './prompts.css';
import { registerWorkflowLeaveGuard } from '../../services/workflow-leave-guard';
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
    <label className="prompt-choice-field" aria-label={ariaLabel} data-testid={`${testIdPrefix}.group`}>
      <span className="prompt-choice-heading"><span>{label}</span></span>
      <select className="ui-select" aria-label={label} data-testid={testIdPrefix} value={value} onChange={(event) => onChange(event.target.value)}>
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
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState('');
  const [dirty, setDirty] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [variablesText, setVariablesText] = useState('[]');
  const [variablesError, setVariablesError] = useState(false);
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

  useEffect(() => {
    if (creating || !selected) return;
    setDraft({ name: selected.name, kind: selected.kind, systemPrompt: latestVersion?.systemPrompt ?? '',
      userPrompt: latestVersion?.userPrompt ?? '', variables: latestVersion?.variables ?? [], changelog: '' });
    setDirty(false);
  }, [selected, latestVersion, creating]);

  const changeDraft = (next: Partial<PromptTemplateCreateInput>) => {
    setDraft(current => ({ ...current, ...next })); setDirty(true);
  };
  useEffect(() => {
    setVariablesText(JSON.stringify(draft.variables ?? [], null, 2));
    setVariablesError(false);
  }, [draft.variables]);
  const discard = () => !dirty || window.confirm('放弃尚未保存的修改？');
  const beginCreate = () => {
    if (!discard()) return;
    setCreating(true); setDirty(false); setHistoryOpen(false); setError('');
    setDraft({ name: '', kind: 'product-video', systemPrompt: '', userPrompt: '', variables: [], changelog: '' });
  };
  const choose = (id: string) => {
    if (!discard()) return;
    setDirty(false); setCreating(false); setSelectedId(id); setHistoryOpen(false); setError('');
  };
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  useEffect(() => registerWorkflowLeaveGuard(async () => {
    if (dirty && !window.confirm('放弃尚未保存的修改？')) throw new Error('修改尚未保存');
  }), [dirty]);
  const save = async () => {
    if (!draft.name.trim() || variablesError || (!creating && !selected)) return;
    setError('');
    // Retain explicit variable definitions; only append newly referenced placeholders.
    const variables = [...(draft.variables ?? [])];
    const known = new Set(variables.flatMap(value => typeof value === 'string' ? [value]
      : value && typeof value === 'object' && 'name' in value && typeof value.name === 'string' ? [value.name] : []));
    for (const match of ((draft.systemPrompt ?? '') + '\n' + (draft.userPrompt ?? '')).matchAll(/\{\{\s*([A-Za-z_][\w.]*)\s*\}\}/g)) {
      if (!known.has(match[1])) { variables.push(match[1]); known.add(match[1]); }
    }
    try {
      if (creating) {
        const created = await platformDataClient.prompts.create({ ...draft, name: draft.name.trim(), variables, changelog: draft.changelog?.trim() || '初始版本' });
        if (!mounted.current) return;
        setDirty(false); setCreating(false); await load(created.id);
      } else {
        await platformDataClient.prompts.createVersion(selected!.id, { systemPrompt: draft.systemPrompt,
          userPrompt: draft.userPrompt, variables, changelog: draft.changelog?.trim() || undefined });
        if (!mounted.current) return;
        setDirty(false); await load(); setDetailRevision(value => value + 1);
      }
    } catch { if (mounted.current) setError('保存提示词失败，修改已保留，请重试。'); }
  };
  const archive = async (id: string, archived: boolean) => {
    if (!discard()) return;
    try {
      await platformDataClient.prompts.update(id, { status: archived ? 'archived' : 'active' });
      await load(); if (mounted.current) setDetailRevision(value => value + 1);
    } catch { if (mounted.current) setError('更新模板状态失败，请稍后重试。'); }
  };
  const remove = async (id: string) => {
    if (!window.confirm('删除该提示词模板？此操作无法撤销。')) return;
    try {
      await platformDataClient.prompts.remove(id);
      if (!mounted.current) return;
      setDirty(false); setSelectedId(null); await load();
    } catch { if (mounted.current) setError('删除模板失败，请稍后重试。'); }
  };
  const versions = [...new Map([...(selected?.versions ?? []), ...(latestVersion ? [latestVersion] : [])].map(version => [version.id, version])).values()].sort((a, b) => b.version - a.version);
  const visible = templates.filter(item => item.name.toLowerCase().includes(search.trim().toLowerCase()));

  return <div className="prompt-management">
    <OperationProgress active={loading || Boolean(operation)} title={operation || '正在加载提示词模板'} />
    <div className="prompt-toolbar">
      <label className="prompt-search">搜索模板<input aria-label="搜索模板" value={search} onChange={event => setSearch(event.target.value)} placeholder="模板名称" /></label>
      <PromptChoiceCards label="类型" value={kind} options={[{ value: '', label: '全部类型' }, ...Object.entries(kindLabels).map(([value, label]) => ({ value, label }))]} onChange={value => { if (discard()) { setDirty(false); setKind(value as PromptKind | ''); } }} testIdPrefix="prompt.filter.kind" ariaLabel="提示词类型" />
      <PromptChoiceCards label="状态" value={status} options={[{ value: '', label: '全部状态' }, { value: 'active', label: '启用' }, { value: 'archived', label: '已归档' }]} onChange={value => { if (discard()) { setDirty(false); setStatus(value as 'active' | 'archived' | ''); } }} testIdPrefix="prompt.filter.status" ariaLabel="提示词状态" />
      <span className="status cyan">{loading ? '加载中' : '已加载 ' + templates.length + ' 个模板'}</span>
      <button className="btn primary" disabled={Boolean(operation)} onClick={beginCreate}><Plus size={16} aria-hidden="true" />新建模板</button>
    </div>
    {error && <div className="task-error" role="alert">{error}</div>}
    <div className="prompt-workspace">
      <section className="prompt-list" aria-label="提示词模板列表">
        {visible.length ? visible.map(item => <button key={item.id} disabled={Boolean(operation)} className={'prompt-list-row' + (!creating && selectedId === item.id ? ' selected' : '')} aria-pressed={!creating && selectedId === item.id} onClick={() => choose(item.id)}>
          <strong>{item.name}</strong><span>{kindLabels[item.kind]}</span><span>{item.latestVersion ? 'v' + item.latestVersion.version : item.id === selected?.id && latestVersion ? 'v' + latestVersion.version : ''}</span>
          <span className={'status ' + (item.status === 'active' ? 'green' : 'gray')}>{item.status === 'active' ? '启用' : '已归档'}</span><time>{formatDate(item.updatedAt)}</time>
        </button>) : <div className="empty" role="status">{search ? '没有匹配的模板' : '暂无提示词模板'}</div>}
      </section>
      <section className="prompt-editor" aria-label="提示词编辑区">
        <header className="prompt-editor-heading"><h3>{creating ? '新建模板' : selectedSummary?.name ?? '提示词编辑'}</h3>{!creating && latestVersion && <span>v{latestVersion.version}</span>}</header>
        {!creating && detailError && <div role="alert">{detailError}<button className="btn outline" onClick={() => setDetailRevision(value => value + 1)}>重试</button></div>}
        {creating || selected ? <form onSubmit={event => { event.preventDefault(); void run('正在保存提示词', save); }}>
          <fieldset disabled={Boolean(operation)}>
            <div className="prompt-editor-fields">
              <label>模板名称<input required maxLength={120} readOnly={!creating} value={draft.name} onChange={event => changeDraft({ name: event.target.value })} /></label>
              <label>用途<select disabled={!creating} value={draft.kind} onChange={event => changeDraft({ kind: event.target.value as PromptKind })}>{Object.entries(kindLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
            </div>
            <label className="prompt-content">提示词内容<textarea maxLength={8000} rows={12} value={draft.userPrompt} onChange={event => changeDraft({ userPrompt: event.target.value })} /></label>
            <details className="prompt-advanced"><summary>高级设置</summary>
              <label>系统提示词<textarea maxLength={8000} rows={5} value={draft.systemPrompt} onChange={event => changeDraft({ systemPrompt: event.target.value })} /></label>
              <label>变量定义<textarea rows={3} value={variablesText} aria-invalid={variablesError} onChange={event => {
                setVariablesText(event.target.value); setDirty(true);
                try {
                  const value: unknown = JSON.parse(event.target.value);
                  if (!Array.isArray(value)) throw new Error('Expected array');
                  setVariablesError(false); changeDraft({ variables: value });
                } catch { setVariablesError(true); }
              }} /></label>
              {variablesError && <p role="alert">变量定义必须是有效的 JSON 数组</p>}
              <label>变更说明<input maxLength={500} value={draft.changelog ?? ''} onChange={event => changeDraft({ changelog: event.target.value })} /></label>
            </details>
            <footer className="prompt-editor-footer"><button type="submit" className="btn primary" disabled={!draft.name.trim() || variablesError}><Save size={16} aria-hidden="true" />{creating ? '创建模板' : '保存新版本'}</button>{dirty && <span>未保存</span>}</footer>
          </fieldset>
        </form> : !detailError && <div className="empty" role="status">{selectedSummary ? '正在加载模板详情' : '请选择模板或新建模板'}</div>}
        {!creating && selected && <>
          <div className="prompt-editor-actions"><button type="button" className="btn outline" onClick={() => setHistoryOpen(value => !value)} aria-expanded={historyOpen}>版本记录</button>
            <button className="btn outline" disabled={Boolean(operation)} onClick={() => void run('正在更新模板状态', () => archive(selected.id, selected.status === 'active'))}>{selected.status === 'active' ? <Archive size={15} /> : <ArchiveRestore size={15} />}{selected.status === 'active' ? '归档模板' : '启用模板'}</button>
            <button className="icon-btn" title="删除模板" aria-label="删除模板" disabled={Boolean(operation)} onClick={() => void run('正在删除模板', () => remove(selected.id))}><Trash2 size={16} /></button>
          </div>
          {historyOpen && <div className="prompt-versions" aria-label="版本记录">{versions.map(version => <details key={version.id}><summary>v{version.version} · {formatDate(version.createdAt)}</summary><p>{version.changelog}</p><pre>{version.userPrompt}</pre><details><summary>系统提示词与变量</summary><pre>{version.systemPrompt}</pre><pre>{JSON.stringify(version.variables, null, 2)}</pre></details><button className="btn outline" disabled={Boolean(operation)} onClick={() => { if (discard()) changeDraft({ systemPrompt: version.systemPrompt, userPrompt: version.userPrompt, variables: structuredClone(version.variables), changelog: '恢复自 v' + version.version }); }}>恢复到编辑区</button></details>)}</div>}
        </>}
      </section>
    </div>
  </div>;
}
