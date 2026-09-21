import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { PageHeader } from '../../components/PageHeader';
import { useGlobalStore } from '../../app/providers/global-store';
import { dataQueryKeys, useBrandAccessGrantsQuery, useBrandsQuery, useWorkspacesQuery } from '../../services/data/query-hooks';
import { usePlatformDataContext } from '../../services/data/platform-data-provider';
import type { BrandAccessAction, BrandAccessGrantCreateInput } from '../../features/workspace/types';

const DEFAULT_WORKSPACE_ID = '20000000-0000-0000-0000-000000000001';
const DEFAULT_BRAND_ID = '50000000-0000-0000-0000-000000000001';

function toLocalInputValue(date: Date) {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  return new Date(value).toLocaleString('zh-CN');
}


type AccessChoice = { value: string; label: string; description: string };

function AccessChoiceCards({
  label, value, options, onChange, testIdPrefix,
}: {
  label: string;
  value: string;
  options: AccessChoice[];
  onChange(value: string): void;
  testIdPrefix: string;
}) {
  return (
    <section className="selection-card-field access-choice-field" aria-labelledby={`${testIdPrefix}-heading`}>
      <div className="selection-card-heading"><span id={`${testIdPrefix}-heading`}>{label}</span><small>点击卡片选择</small></div>
      <div className="selection-card-grid access-choice-grid" role="group" aria-label={label}>
        {options.filter((option) => option.value).map((option) => {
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
        {!options.some((option) => option.value) && <div className="selection-card-empty" role="status">暂无可选{label}</div>}
      </div>
      <select className="selection-card-compat" aria-label={label} data-testid={testIdPrefix} value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map((option) => <option key={option.value || 'empty'} value={option.value}>{option.label}</option>)}
      </select>
    </section>
  );
}

export function BrandAccessGrantsPage() {
  const { client } = usePlatformDataContext();
  const queryClient = useQueryClient();
  const currentWorkspace = useGlobalStore((state) => state.currentWorkspace);
  const [activeOnly, setActiveOnly] = useState(true);
  const [draft, setDraft] = useState({
    granteeWorkspaceId: '',
    brandId: DEFAULT_BRAND_ID,
    actions: ['read'] as BrandAccessAction[],
    startsAt: toLocalInputValue(new Date()),
    endsAt: toLocalInputValue(new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)),
  });

  const brandsQuery = useBrandsQuery();
  const workspacesQuery = useWorkspacesQuery();
  const brands = brandsQuery.data ?? [];
  const workspaces = workspacesQuery.data ?? [];
  const granteeWorkspaces = workspaces.filter((workspace) => workspace.id !== currentWorkspace?.id);

  const query = useBrandAccessGrantsQuery({ input: { page: 1, pageSize: 20, brandId: undefined, activeOnly } });
  const grantRecords = query.data?.items ?? [];

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: dataQueryKeys.brandAccessGrants({}) });
    void queryClient.invalidateQueries({ queryKey: ['platform-data'] });
  };

  const createMutation = useMutation({
    mutationFn: (input: BrandAccessGrantCreateInput) => client.brandAccessGrants.create(input),
    onSuccess: () => {
      invalidate();
      setDraft((current) => ({ ...current, granteeWorkspaceId: '' }));
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (id: string) => client.brandAccessGrants.revoke(id),
    onSuccess: () => invalidate(),
  });

  const toggleAction = (action: BrandAccessAction) => {
    setDraft((current) => {
      const has = current.actions.includes(action);
      return { ...current, actions: has ? current.actions.filter((item) => item !== action) : [...current.actions, action] };
    });
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft.granteeWorkspaceId.trim() || draft.actions.length === 0 || !draft.startsAt || !draft.endsAt) return;
    createMutation.mutate({
      granteeWorkspaceId: draft.granteeWorkspaceId.trim(),
      brandId: draft.brandId,
      actions: draft.actions,
      startsAt: new Date(draft.startsAt).toISOString(),
      endsAt: new Date(draft.endsAt).toISOString(),
    });
  };

  return (
    <div className="page-card">
      <PageHeader
        eyebrow="13 · 品牌授权"
        title="品牌数据授权"
        description="将当前工作空间拥有的品牌数据授权给其他工作空间，支持按时间和动作范围控制。"
      />

      <form className="toolbar" onSubmit={handleSubmit}>
        <AccessChoiceCards
          label="被授权工作空间"
          value={draft.granteeWorkspaceId}
          options={[
            { value: '', label: '请选择工作空间', description: '选择接收品牌数据的工作空间' },
            ...granteeWorkspaces.map((workspace) => ({ value: workspace.id, label: workspace.name, description: '授予品牌数据访问权限' })),
          ]}
          onChange={(value) => setDraft((current) => ({ ...current, granteeWorkspaceId: value }))}
          testIdPrefix="brand.access.grantee"
        />
        <AccessChoiceCards
          label="品牌"
          value={draft.brandId}
          options={[
            { value: '', label: '请选择品牌', description: '选择需要授权的品牌' },
            ...brands.map((brand) => ({ value: brand.id, label: brand.name, description: '授权该品牌的数据访问范围' })),
          ]}
          onChange={(value) => setDraft((current) => ({ ...current, brandId: value }))}
          testIdPrefix="brand.access.brand"
        />
        <label>
          开始时间
          <input type="datetime-local" value={draft.startsAt} onChange={(event) => setDraft((current) => ({ ...current, startsAt: event.target.value }))} />
        </label>
        <label>
          结束时间
          <input type="datetime-local" value={draft.endsAt} onChange={(event) => setDraft((current) => ({ ...current, endsAt: event.target.value }))} />
        </label>
        <div className="toolbar">
          <span>动作</span>
          {(['read', 'write', 'manage'] as const).map((action) => (
            <button type="button" key={action} className={draft.actions.includes(action) ? 'btn primary' : 'btn outline'} onClick={() => toggleAction(action)}>
              {draft.actions.includes(action) ? `✓ ${action}` : action}
            </button>
          ))}
        </div>
        <button className="btn.primary" type="submit" disabled={createMutation.isPending}>{createMutation.isPending ? '创建中...' : '创建授权'}</button>
      </form>

      <div className="toolbar">
        <label>
          <input type="checkbox" checked={activeOnly} onChange={(event) => setActiveOnly(event.target.checked)} />
          仅显示有效授权
        </label>
      </div>

      {query.isLoading && <div className="state-page" role="status">正在加载品牌授权...</div>}
      {query.isError && !query.isLoading && <div className="state-page error" role="alert">品牌授权暂时无法加载，请稍后重试。</div>}
      {!query.isLoading && !query.isError && grantRecords.length === 0 && <div className="state-page">暂无品牌授权记录。</div>}

      {grantRecords.length > 0 && (
        <div className="table-panel">
          <table>
            <thead>
              <tr><th>品牌</th><th>被授权方</th><th>权限</th><th>生效时间</th><th>失效时间</th><th>状态</th><th>操作</th></tr>
            </thead>
            <tbody>
              {grantRecords.map((grant) => (
                <tr key={grant.id}>
                  <td>{grant.brandName || grant.brandId}</td>
                  <td>{grant.granteeWorkspaceId}</td>
                  <td>{grant.actions.join(', ')}</td>
                  <td>{formatDate(grant.startsAt)}</td>
                  <td>{formatDate(grant.endsAt)}</td>
                  <td>{grant.revokedAt ? '已撤销' : '有效'}</td>
                  <td>
                    {!grant.revokedAt && (
                      <button className="btn outline" onClick={() => revokeMutation.mutate(grant.id)} disabled={revokeMutation.isPending}>
                        {revokeMutation.isPending ? '撤销中...' : '撤销授权'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(createMutation.isError || revokeMutation.isError) && <div className="toast error" role="status">操作失败，请检查输入或稍后重试</div>}
    </div>
  );
}