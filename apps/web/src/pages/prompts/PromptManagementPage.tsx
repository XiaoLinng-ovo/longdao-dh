import { useCallback, useEffect, useMemo, useState } from 'react';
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


type PromptChoice = { value: string; label: string; description: string };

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
    <section className="selection-card-field prompt-choice-field" aria-labelledby={`${testIdPrefix}-heading`}>
      <div className="selection-card-heading"><span id={`${testIdPrefix}-heading`}>{label}</span><small>点击卡片选择</small></div>
      <div className="selection-card-grid prompt-choice-grid" role="group" aria-label={ariaLabel}>
        {options.map((option) => {
          const selected = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              className={`selection-card${selected ? ' selected' : ''}`}
              aria-label={option.label}
              aria-pressed={selected}
              data-testid={`${testIdPrefix}.card.${option.value}`}
              onClick={() => onChange(option.value)}
            >
              <span className="selection-card-icon" aria-hidden="true">{selected ? '✓' : '○'}</span>
              <span className="selection-card-content"><strong>{option.label}</strong><small>{option.description}</small></span>
            </button>
          );
        })}
      </div>
      <select className="selection-card-compat" aria-label={`${label}兼容选择器`} data-testid={testIdPrefix} value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </section>
  );
}

function formatDate(value: string): string {
  return new Date(value).toLocaleString('zh-CN', { hour12: false });
}

export function PromptManagementPage() {
  const [templates, setTemplates] = useState<PromptTemplate[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [kind, setKind] = useState<PromptKind | ''>('');
  const [status, setStatus] = useState<'active' | 'archived' | ''>('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<PromptTemplateCreateInput>({ name: '', kind: 'product-video', systemPrompt: '', userPrompt: '', variables: [], changelog: '初始版本' });
  const [versionDraft, setVersionDraft] = useState<PromptTemplateCreateInput>({ name: '', kind: 'product-video', systemPrompt: '', userPrompt: '', variables: [], changelog: '迭代版本' });

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const items = await platformDataClient.prompts.list({ kind: kind || undefined, status: status || undefined, empty: false });
      setTemplates(items);
      setSelectedId((current) => current ?? items[0]?.id ?? null);
    } catch {
      setError('提示词模板暂时无法加载，请稍后重试。');
    } finally {
      setLoading(false);
    }
  }, [kind, status]);

  useEffect(() => {
    void load();
  }, [load]);

  const selected = useMemo(() => templates.find((item) => item.id === selectedId) ?? templates[0] ?? null, [templates, selectedId]);

  const create = async () => {
    if (!draft.name.trim()) return;
    setError('');
    try {
      const created = await platformDataClient.prompts.create({ ...draft, name: draft.name.trim() });
      await load();
      setSelectedId(created.id);
      setDraft({ name: '', kind: 'product-video', systemPrompt: '', userPrompt: '', variables: [], changelog: '初始版本' });
    } catch {
      setError('创建提示词模板失败，请稍后重试。');
    }
  };

  const archive = async (id: string) => {
    try {
      await platformDataClient.prompts.update(id, { status: 'archived' });
      await load();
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
      setVersionDraft({ name: '', kind: 'product-video', systemPrompt: '', userPrompt: '', variables: [], changelog: '迭代版本' });
    } catch {
      setError('创建提示词版本失败，请稍后重试。');
    }
  };

  const variablesText = selected?.latestVersion?.variables?.length ? selected.latestVersion.variables.join(', ') : selected?.versions?.[0]?.variables?.join(', ') ?? '';

  return <>
    <PageHeader
      eyebrow="06 · 提示词管理"
      title="统一维护生成链路中的提示词版本"
      description="按镜头拆解、分镜脚本、成品视频、批量裂变、人工审核沉淀可审计的 Prompt 模板"
      actions={<button className="btn" onClick={create}>＋ 新建模板</button>}
    />
    <div className="filter-card">
      <div className="filter-row prompt-filter-row">
        <PromptChoiceCards
          label="类型"
          value={kind}
          options={[
            { value: '', label: '全部类型', description: '查看全部提示词模板' },
            ...Object.entries(kindLabels).map(([value, label]) => ({ value, label, description: '按生成链路筛选' })),
          ]}
          onChange={(value) => setKind(value as PromptKind | '')}
          testIdPrefix="prompt.filter.kind"
          ariaLabel="提示词类型"
        />
        <PromptChoiceCards
          label="状态"
          value={status}
          options={[
            { value: '', label: '全部状态', description: '显示启用和已归档模板' },
            { value: 'active', label: '启用', description: '当前可用于生成' },
            { value: 'archived', label: '已归档', description: '保留历史版本审计' },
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
        <div className="card-header"><div><h3>Prompt 模板列表</h3><span>版本不可变，便于回滚和审计</span></div></div>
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
        <div className="card-header"><div><h3>模板详情与最新版本</h3><span>{selected ? 'v' + (selected.latestVersion?.version ?? selected.versions?.[0]?.version ?? 1) : '请选择模板'}</span></div></div>
        <div className="card-body">
          {selected ? <>
            <p className="prompt-meta"><strong>{selected.name}</strong> · {kindLabels[selected.kind]} · 更新于 {formatDate(selected.updatedAt)}</p>
            <h4>系统提示词</h4>
            <pre className="prompt-pre">{selected.latestVersion?.systemPrompt ?? selected.versions?.[0]?.systemPrompt ?? '暂无'}</pre>
            <h4>用户提示词</h4>
            <pre className="prompt-pre">{selected.latestVersion?.userPrompt ?? selected.versions?.[0]?.userPrompt ?? '暂无'}</pre>
            <h4>变量</h4>
            <p className="prompt-meta">{variablesText || '无变量'}</p>
            <div className="page-actions">
              {selected.status === 'active' && <button className="btn outline" onClick={() => void archive(selected.id)}>归档模板</button>}
              <button className="btn outline danger" onClick={() => void remove(selected.id)}>删除模板</button>
            </div>
          </> : <div className="empty" role="status">选择模板查看详情</div>}
        </div>
      </section>
    </div>
    <section className="card">
      <div className="card-header"><div><h3>创建提示词新版本</h3><span>变更只新增版本，不覆盖历史版本</span></div></div>
      <div className="card-body form-grid">
        <label className="span-2">系统提示词<textarea value={versionDraft.systemPrompt} onChange={(event) => setVersionDraft({ ...versionDraft, systemPrompt: event.target.value })} rows={3} /></label>
        <label className="span-2">用户提示词<textarea value={versionDraft.userPrompt} onChange={(event) => setVersionDraft({ ...versionDraft, userPrompt: event.target.value })} rows={3} placeholder="创建新版本用户提示词" /></label>
        <label>变量（逗号分隔）<input value={versionDraft.variables?.join(', ') ?? ''} onChange={(event) => setVersionDraft({ ...versionDraft, variables: event.target.value.split(',').map((item) => item.trim()).filter(Boolean) })} /></label>
        <label>变更说明<input value={versionDraft.changelog ?? ''} onChange={(event) => setVersionDraft({ ...versionDraft, changelog: event.target.value })} /></label>
        <div className="page-actions span-2"><button className="btn" onClick={() => void createVersion()} disabled={!selected}>创建新版本</button></div>
      </div>
    </section>

    <section className="card">
      <div className="card-header"><div><h3>新建 Prompt 模板</h3><span>创建后自动生成 v1 版本</span></div></div>
      <div className="card-body form-grid">
        <label>模板名称<input value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} placeholder="例如：产品卖点口播" /></label>
        <PromptChoiceCards
          label="模板类型"
          value={draft.kind}
          options={Object.entries(kindLabels).map(([value, label]) => ({ value, label, description: '选择该模板服务的生成环节' }))}
          onChange={(value) => setDraft({ ...draft, kind: value as PromptKind })}
          testIdPrefix="prompt.draft.kind"
          ariaLabel="新建模板类型"
        />
        <label className="span-2">系统提示词<textarea value={draft.systemPrompt} onChange={(event) => setDraft({ ...draft, systemPrompt: event.target.value })} rows={3} /></label>
        <label className="span-2">用户提示词<textarea value={draft.userPrompt} onChange={(event) => setDraft({ ...draft, userPrompt: event.target.value })} rows={3} placeholder="可用 {{ productName }} 等变量" /></label>
        <label>变量（逗号分隔）<input value={draft.variables?.join(', ') ?? ''} onChange={(event) => setDraft({ ...draft, variables: event.target.value.split(',').map((item) => item.trim()).filter(Boolean) })} /></label>
        <label>变更说明<input value={draft.changelog ?? ''} onChange={(event) => setDraft({ ...draft, changelog: event.target.value })} /></label>
      </div>
    </section>
  </>;
}