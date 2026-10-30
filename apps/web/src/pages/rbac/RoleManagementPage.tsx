import { OperationProgress } from '../../components/OperationProgress';
import { useState } from 'react';

const DEFAULT_WORKSPACE_ID = '20000000-0000-0000-0000-000000000001';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { RbacRole, RbacRoleBinding, RbacRoleBindingCreateInput, RbacRoleCreateInput } from '../../features/workspace/types';
import { useRoleBindingsQuery, useRolesQuery } from '../../services/data/query-hooks';
import { usePlatformDataContext } from '../../services/data/platform-data-provider';

const rolesKey = ['platform-data', 'roles'] as const;
const bindingsKey = ['platform-data', 'role-bindings'] as const;

function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  return new Date(value).toLocaleString('zh-CN');
}

export function RoleManagementPage() {
  const { client } = usePlatformDataContext();
  const queryClient = useQueryClient();
  const [roleDraft, setRoleDraft] = useState({ code: '', name: '', scope: 'workspace' as RbacRole['scope'] });
  const [bindingDraft, setBindingDraft] = useState({ membershipId: '', roleId: '', resource: '', resourceId: '' });

  const rolesQuery = useRolesQuery();
  const bindingsQuery = useRoleBindingsQuery();

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: rolesKey });
    void queryClient.invalidateQueries({ queryKey: bindingsKey });
  };

  const createRoleMutation = useMutation({
    mutationFn: (input: RbacRoleCreateInput) => client.rbac.roles.create(input),
    onSuccess: () => {
      invalidate();
      setRoleDraft({ code: '', name: '', scope: 'workspace' });
    },
  });

  const createBindingMutation = useMutation({
    mutationFn: (input: RbacRoleBindingCreateInput) => client.rbac.roleBindings.create(input),
    onSuccess: () => {
      invalidate();
      setBindingDraft({ membershipId: '', roleId: '', resource: '', resourceId: '' });
    },
  });

  const handleRoleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!roleDraft.code.trim() || !roleDraft.name.trim()) return;
    createRoleMutation.mutate({
      code: roleDraft.code.trim(),
      name: roleDraft.name.trim(),
      scope: roleDraft.scope,
    });
  };

  const handleBindingSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!bindingDraft.membershipId.trim() || !bindingDraft.roleId.trim()) return;
    createBindingMutation.mutate({
      workspaceId: DEFAULT_WORKSPACE_ID,
      membershipId: bindingDraft.membershipId.trim(),
      roleId: bindingDraft.roleId.trim(),
      resource: bindingDraft.resource.trim() || undefined,
      resourceId: bindingDraft.resourceId.trim() || undefined,
    });
  };

  const roles = rolesQuery.data ?? [];
  const bindings = bindingsQuery.data ?? [];

  return (
    <div className="page-card">
      <OperationProgress active={createRoleMutation.isPending || createBindingMutation.isPending} title="正在保存角色权限" />
      <div className="page-header">
        <div>
          <span className="eyebrow">权限管理</span>
          <h2>角色与授权</h2>
          
        </div>
      </div>

      <form className="toolbar" onSubmit={handleRoleSubmit}>
        <label>
          角色编码
          <input aria-label="角色编码" value={roleDraft.code} onChange={(event) => setRoleDraft((current) => ({ ...current, code: event.target.value }))} />
        </label>
        <label>
          角色名称
          <input aria-label="角色名称" value={roleDraft.name} onChange={(event) => setRoleDraft((current) => ({ ...current, name: event.target.value }))} />
        </label>
        <label>
          作用域
          <select className="ui-select" aria-label="角色作用域" value={roleDraft.scope} onChange={(event) => setRoleDraft((current) => ({ ...current, scope: event.target.value as RbacRole['scope'] }))}>
            <option value="workspace">工作区</option>
            <option value="brand">品牌</option>
            <option value="resource">资源</option>
            <option value="platform">平台</option>
          </select>
        </label>
        <button className="btn.primary" type="submit" disabled={createRoleMutation.isPending}>{createRoleMutation.isPending ? '创建中...' : '创建角色'}</button>
      </form>

      {rolesQuery.isLoading && <OperationProgress title="正在加载角色..." />}
      {rolesQuery.isError && !rolesQuery.isLoading && <div className="state-page error" role="alert">角色列表暂时无法加载，请稍后重试。</div>}
      {!rolesQuery.isLoading && !rolesQuery.isError && roles.length === 0 && <div className="state-page">暂无角色。</div>}

      {roles.length > 0 && (
        <div className="table-panel">
          <table>
            <thead>
              <tr><th>编码</th><th>名称</th><th>作用域</th><th>状态</th><th>系统</th><th>更新时间</th></tr>
            </thead>
            <tbody>
              {roles.map((role) => (
                <tr key={role.id}>
                  <td>{role.code}</td>
                  <td>{role.name}</td>
                  <td>{role.scope}</td>
                  <td>{role.status}</td>
                  <td>{role.isSystem ? '是' : '否'}</td>
                  <td>{formatDate(role.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <form className="toolbar" onSubmit={handleBindingSubmit}>
        <label>
          成员 ID
          <input aria-label="成员 ID" value={bindingDraft.membershipId} onChange={(event) => setBindingDraft((current) => ({ ...current, membershipId: event.target.value }))} />
        </label>
        <label>
          角色 ID
          <input aria-label="角色 ID" value={bindingDraft.roleId} onChange={(event) => setBindingDraft((current) => ({ ...current, roleId: event.target.value }))} />
        </label>
        <label>
          资源类型
          <input aria-label="资源类型" value={bindingDraft.resource} onChange={(event) => setBindingDraft((current) => ({ ...current, resource: event.target.value }))} />
        </label>
        <label>
          资源 ID
          <input aria-label="资源 ID" value={bindingDraft.resourceId} onChange={(event) => setBindingDraft((current) => ({ ...current, resourceId: event.target.value }))} />
        </label>
        <button className="btn.primary" type="submit" disabled={createBindingMutation.isPending}>{createBindingMutation.isPending ? '创建中...' : '创建绑定'}</button>
      </form>

      {bindingsQuery.isLoading && <OperationProgress title="正在加载角色绑定..." />}
      {bindingsQuery.isError && !bindingsQuery.isLoading && <div className="state-page error" role="alert">角色绑定暂时无法加载，请稍后重试。</div>}
      {!bindingsQuery.isLoading && !bindingsQuery.isError && bindings.length === 0 && <div className="state-page">暂无角色绑定。</div>}

      {bindings.length > 0 && (
        <div className="table-panel">
          <table>
            <thead>
              <tr><th>成员</th><th>角色</th><th>作用域</th><th>资源</th><th>资源 ID</th><th>过期时间</th></tr>
            </thead>
            <tbody>
              {bindings.map((binding: RbacRoleBinding) => (
                <tr key={binding.id}>
                  <td>{binding.userDisplayName || binding.userEmail || binding.userId}</td>
                  <td>{binding.roleName || binding.roleCode}</td>
                  <td>{binding.roleScope}</td>
                  <td>{binding.resource || '—'}</td>
                  <td>{binding.resourceId || '—'}</td>
                  <td>{formatDate(binding.expiresAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(createRoleMutation.isError || createBindingMutation.isError) && <div className="toast error" role="status">操作失败，请检查输入或稍后重试</div>}
    </div>
  );
}
