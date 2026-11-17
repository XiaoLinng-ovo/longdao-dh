import { OperationProgress } from '../../components/OperationProgress';
import { useRef, useState, type KeyboardEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { billingRequest } from '../../services/billing-api';
import { Building2, ChevronLeft, ChevronRight, CircleCheck, Clock3, Film, Pencil, Save, Search, ShieldCheck, Users, X } from 'lucide-react';
import { platformDataClient } from '../../services/data/platform-data-client';
import type { PlatformAdminUser, PlatformAdminUserUpdateInput } from '../../features/workspace/types';

const roleLabels: Record<string, string> = {
  brand_operator: '品牌运营', creator: '创作者', agency_operator: '机构运营', platform_admin: '平台管理员',
};
const detailTabs = [{ id: 'overview', label: '账号概览' }, { id: 'permissions', label: '权限与额度' }, { id: 'workspace', label: '工作空间' }] as const;
type DetailTab = typeof detailTabs[number]['id'];
type PolicyDraft = Pick<PlatformAdminUser, 'status' | 'canUsePlatform' | 'canGenerateVideo'>;

function policyDraft(user: PlatformAdminUser): PolicyDraft {
  return { status: user.status, canUsePlatform: user.canUsePlatform, canGenerateVideo: user.canGenerateVideo };
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '未知' : new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' }).format(date);
}

function StatusBadge({ user }: { user: PlatformAdminUser }) {
  const active = user.status === 'active' && user.canUsePlatform;
  return <span className={`admin-user-status ${active ? 'is-active' : 'is-restricted'}`}><span aria-hidden="true" />{user.status === 'suspended' ? '已暂停' : active ? '启用' : '访问受限'}</span>;
}

function Avatar({ user }: { user: PlatformAdminUser }) {
  return <span className="admin-user-avatar" aria-hidden="true">{Array.from(user.displayName || user.email || '?')[0].toLocaleUpperCase()}</span>;
}

function CreditAllocation({ userId, workspaceId }: { userId: string; workspaceId: string }) {
  const [open, setOpen] = useState(false);
  const [credits, setCredits] = useState('');
  const [reason, setReason] = useState('');
  const attempt = useRef<{ fingerprint: string; key: string } | undefined>(undefined);
  const allocation = useMutation({
    mutationFn: async () => {
      const points = Number(credits), note = reason.trim();
      const fingerprint = JSON.stringify([points, note]);
      if (attempt.current?.fingerprint !== fingerprint) attempt.current = { fingerprint, key: crypto.randomUUID() };
      await billingRequest(`admin/users/${userId}/credits`, { workspaceId, credits: points, reason: note, idempotencyKey: attempt.current.key });
    },
    onSuccess: () => { attempt.current = undefined; setCredits(''); setReason(''); setOpen(false); },
  });
  if (!open) return <div className="admin-user-detail-actions">
    <button type="button" className="btn outline compact" onClick={() => { allocation.reset(); setOpen(true); }}>分配算力</button>
    {allocation.isSuccess && <span role="status">算力已分配</span>}
  </div>;
  return <form className="admin-user-policy-form" aria-label="分配算力" onSubmit={event => { event.preventDefault(); if (reason.trim() && !allocation.isPending) allocation.mutate(); }}>
    <label className="admin-user-field">分配点数 <input className="ui-input" type="number" required min={1} max={100000000} step={1} disabled={allocation.isPending} value={credits} onChange={e => setCredits(e.target.value)} /></label>
    <label className="admin-user-field">分配原因 <input className="ui-input" required maxLength={500} disabled={allocation.isPending} value={reason} onChange={e => setReason(e.target.value)} /></label>
    <div className="admin-user-detail-actions">
      <button className="btn primary compact" disabled={allocation.isPending || !reason.trim()}>{allocation.isPending ? '正在分配…' : '确认分配'}</button>
      <button type="button" className="btn outline compact" disabled={allocation.isPending} onClick={() => setOpen(false)}>取消</button>
    </div>
    {allocation.isError && <span role="alert">{allocation.error.message}</span>}
  </form>;
}

function generationBillingLabel(user: PlatformAdminUser) {
  return user.role === 'platform_admin' ? '管理员' : '按算力使用';
}

export function UserManagement({ users }: { users: PlatformAdminUser[] }) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [selectedId, setSelectedId] = useState<string | null | undefined>(undefined);
  const [tab, setTab] = useState<DetailTab>('overview');
  const [drafts, setDrafts] = useState<Record<string, PolicyDraft>>({});
  const [feedback, setFeedback] = useState<Record<string, { text: string; error?: boolean }>>({});

  const detailRef = useRef<HTMLElement>(null);
  const keyword = search.trim().toLocaleLowerCase();
  const filteredUsers = users.filter(user =>
    (!statusFilter || (statusFilter === 'restricted' ? !user.canUsePlatform && user.status === 'active' : user.status === statusFilter)) &&
    (!roleFilter || user.role === roleFilter) &&
    (!keyword || [user.id, user.displayName, user.email, user.workspaceName, roleLabels[user.role] ?? user.role].some(value => value?.toLocaleLowerCase().includes(keyword)))
  );
  const totalPages = Math.max(1, Math.ceil(filteredUsers.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const offset = (currentPage - 1) * pageSize;
  const pageUsers = filteredUsers.slice(offset, offset + pageSize);
  const selectedUser = selectedId === null ? undefined : users.find(user => user.id === (selectedId ?? users[0]?.id));
  const draft = selectedUser ? drafts[selectedUser.id] ?? policyDraft(selectedUser) : undefined;
  const dirty = Boolean(selectedUser && draft && JSON.stringify(draft) !== JSON.stringify(policyDraft(selectedUser)));
  const roles = [...new Set(users.map(user => user.role))];
  const updateMutation = useMutation({
    mutationFn: ({ userId, input }: { userId: string; input: PlatformAdminUserUpdateInput; submitted: PolicyDraft }) => platformDataClient.admin!.users.update(userId, input),
    onSuccess: async (saved, variables) => {
      await queryClient.cancelQueries({ queryKey: ['platform-admin-users'], exact: true });
      if (saved?.id === variables.userId) {
        queryClient.setQueryData<PlatformAdminUser[]>(['platform-admin-users'], current => current?.map(user => user.id === saved.id ? { ...user, ...saved } : user));
      }
      setDrafts(current => {
        if (JSON.stringify(current[variables.userId]) !== JSON.stringify(variables.submitted)) return current;
        const next = { ...current };
        delete next[variables.userId];
        return next;
      });
      setFeedback(current => ({ ...current, [variables.userId]: { text: '权限与额度已保存' } }));
      await queryClient.invalidateQueries({ queryKey: ['platform-admin-users'], exact: true });
    },
    onError: (error, variables) => setFeedback(current => ({ ...current, [variables.userId]: { text: error instanceof Error ? error.message : '保存失败，请重试', error: true } })),
  });

  const selectUser = (user: PlatformAdminUser) => {
    setSelectedId(user.id);

    if (window.matchMedia?.('(max-width: 1100px)').matches) {
      requestAnimationFrame(() => detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    }
  };
  const editDraft = (patch: Partial<PolicyDraft>) => {
    if (!selectedUser || !draft) return;
    setDrafts(current => ({ ...current, [selectedUser.id]: { ...draft, ...patch } }));
    setFeedback(current => ({ ...current, [selectedUser.id]: { text: '' } }));
  };
  const save = () => {
    if (!selectedUser || !draft) return;
    updateMutation.mutate({ userId: selectedUser.id, submitted: draft, input: { ...draft } });
  };
  const clearFilters = () => { setSearch(''); setStatusFilter(''); setRoleFilter(''); setPage(1); };
  const moveTab = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = index;
    if (event.key === 'ArrowRight') next = (index + 1) % detailTabs.length;
    else if (event.key === 'ArrowLeft') next = (index + detailTabs.length - 1) % detailTabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = detailTabs.length - 1;
    else return;
    event.preventDefault();
    setTab(detailTabs[next].id);
    document.getElementById(`admin-user-tab-${detailTabs[next].id}`)?.focus();
  };

  return <>

    <dl className="platform-admin-overview admin-users-overview">
      <div><dt><Users size={14} aria-hidden="true" />全部账号</dt><dd>{users.length}</dd></div>
      <div><dt><CircleCheck size={14} aria-hidden="true" />可用账号</dt><dd>{users.filter(user => user.status === 'active' && user.canUsePlatform).length}</dd></div>
      <div><dt><Film size={14} aria-hidden="true" />视频生成已开通</dt><dd>{users.filter(user => user.status === 'active' && user.canUsePlatform && user.canGenerateVideo).length}</dd></div>
      <div><dt><ShieldCheck size={14} aria-hidden="true" />平台管理员</dt><dd>{users.filter(user => user.role === 'platform_admin').length}</dd></div>
    </dl>
    <div className={`admin-users-layout${selectedUser ? ' has-detail' : ''}`}>
      <div className="admin-users-directory">
        <div className="platform-admin-filters admin-users-filters">
          <label className="platform-admin-search"><Search size={16} aria-hidden="true" /><input type="search" aria-label="搜索用户" placeholder="搜索姓名、邮箱、用户 ID、工作空间" value={search} onChange={event => { setSearch(event.target.value); setPage(1); }} /></label>
          <select aria-label="筛选账号状态" value={statusFilter} onChange={event => { setStatusFilter(event.target.value); setPage(1); }}><option value="">全部状态</option><option value="active">正常</option><option value="suspended">已暂停</option><option value="restricted">访问受限</option></select>
          <select aria-label="筛选用户角色" value={roleFilter} onChange={event => { setRoleFilter(event.target.value); setPage(1); }}><option value="">全部角色</option>{roles.map(role => <option key={role} value={role}>{roleLabels[role] ?? role}</option>)}</select>
          <button className="btn ghost admin-user-icon-button" type="button" aria-label="清除筛选" title="清除筛选" onClick={clearFilters} disabled={!search && !statusFilter && !roleFilter}><X size={15} aria-hidden="true" /></button>
        </div>
        <div className="table-wrap platform-admin-table-wrap admin-users-table" role="region" aria-label="用户权限列表" tabIndex={0}><table><thead><tr><th scope="col">用户</th><th scope="col">工作空间 / 角色</th><th scope="col">状态</th><th scope="col">生成计费</th><th scope="col">注册时间</th><th scope="col">操作</th></tr></thead><tbody>
          {pageUsers.map(user => <tr key={user.id} className={`admin-user-row${selectedUser?.id === user.id ? ' is-selected' : ''}`} onClick={() => { if (!window.getSelection()?.toString()) selectUser(user); }}>
            <td><div className="admin-user-identity"><Avatar user={user} /><div><button className="admin-user-select" type="button" title={user.displayName} aria-label={`选择用户 ${user.email}`} aria-pressed={selectedUser?.id === user.id} aria-controls="admin-user-detail" onClick={event => { event.stopPropagation(); selectUser(user); }}>{user.displayName || '未命名用户'}</button><small title={user.email}>{user.email}</small><small className="admin-user-id" title={user.id}>{user.id}</small></div></div></td>
            <td><strong className="admin-user-workspace" title={user.workspaceName ?? undefined}>{user.workspaceName ?? '未创建工作空间'}</strong><span className={`admin-user-role${user.role === 'platform_admin' ? ' is-admin' : ''}`}>{roleLabels[user.role] ?? user.role}</span></td>
            <td><StatusBadge user={user} />{!user.canGenerateVideo && <small>视频未开通</small>}</td>
            <td>{generationBillingLabel(user)}</td>
            <td><small className="admin-user-date">{formatDate(user.createdAt)}</small></td>
            <td><button className="admin-user-view" type="button" aria-label={`查看 ${user.email}`} aria-pressed={selectedUser?.id === user.id} aria-controls="admin-user-detail" onClick={event => { event.stopPropagation(); selectUser(user); }}>查看<ChevronRight size={13} aria-hidden="true" /></button></td>
          </tr>)}
          {!filteredUsers.length && <tr><td colSpan={6} className="platform-admin-empty">{users.length ? '没有符合条件的用户' : '暂无注册用户'}</td></tr>}
        </tbody></table></div>
        <nav className="platform-admin-pagination admin-users-pagination" aria-label="用户列表分页">
          <span role="status">共 {filteredUsers.length} 个结果 · {filteredUsers.length ? offset + 1 : 0}–{Math.min(offset + pageSize, filteredUsers.length)} 条</span>
          <div><label>每页 <select aria-label="每页用户数" value={pageSize} onChange={event => { setPageSize(Number(event.target.value)); setPage(1); }}><option value={10}>10</option><option value={20}>20</option><option value={50}>50</option></select> 条</label>
            <button className="btn ghost platform-admin-page-button" type="button" aria-label="上一页" title="上一页" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}><ChevronLeft size={16} aria-hidden="true" /></button>
            <span>{currentPage} / {totalPages}</span>
            <button className="btn ghost platform-admin-page-button" type="button" aria-label="下一页" title="下一页" disabled={currentPage >= totalPages} onClick={() => setPage(currentPage + 1)}><ChevronRight size={16} aria-hidden="true" /></button>
          </div>
        </nav>
      </div>
      {selectedUser && draft && <aside id="admin-user-detail" className="admin-user-detail" aria-label="用户详情" ref={detailRef}>
        <header className="admin-user-detail-header"><div className="admin-user-identity"><Avatar user={selectedUser} /><div><h4>{selectedUser.displayName || '未命名用户'}</h4><small>{selectedUser.email}</small></div></div><button className="btn ghost admin-user-icon-button" type="button" aria-label="关闭用户详情" title="关闭用户详情" onClick={() => { setSelectedId(null);  }}><X size={16} aria-hidden="true" /></button></header>
        <div className="admin-user-detail-badges"><StatusBadge user={selectedUser} /><span className={`admin-user-role${selectedUser.role === 'platform_admin' ? ' is-admin' : ''}`}>{roleLabels[selectedUser.role] ?? selectedUser.role}</span>{dirty && <span className="admin-user-unsaved">未保存</span>}</div>
        <div className="admin-user-tabs" role="tablist" aria-label="用户详情分类">{detailTabs.map((item, index) => <button id={`admin-user-tab-${item.id}`} key={item.id} type="button" role="tab" aria-selected={tab === item.id} aria-controls={`admin-user-panel-${item.id}`} tabIndex={tab === item.id ? 0 : -1} onClick={() => setTab(item.id)} onKeyDown={event => moveTab(event, index)}>{item.label}</button>)}</div>
        <div className="admin-user-detail-body">
          <section id="admin-user-panel-overview" role="tabpanel" aria-labelledby="admin-user-tab-overview" hidden={tab !== 'overview'}>
            <h5>基本信息</h5><dl className="admin-user-info-grid">
              <div className="full-width"><dt>用户 ID</dt><dd className="admin-user-identifier">{selectedUser.id}</dd></div>
              <div className="full-width"><dt>登录邮箱</dt><dd>{selectedUser.email}</dd></div>
              <div><dt>账号名称</dt><dd>{selectedUser.displayName || '未命名用户'}</dd></div><div><dt>平台注册角色</dt><dd>{roleLabels[selectedUser.role] ?? selectedUser.role}</dd></div>
              <div className="full-width"><dt>注册时间</dt><dd><Clock3 size={13} aria-hidden="true" />{formatDate(selectedUser.createdAt)}</dd></div>
            </dl>
            <h5>当前权限</h5><dl className="admin-user-current-state"><div><dt>平台访问</dt><dd>{selectedUser.status === 'active' && selectedUser.canUsePlatform ? '允许访问' : '已受限'}</dd></div><div><dt>视频生成</dt><dd>{selectedUser.status === 'active' && selectedUser.canUsePlatform && selectedUser.canGenerateVideo ? '已开通' : '未开通'}</dd></div></dl>
            <div className="admin-user-quota-summary"><span>生成计费</span><strong>{generationBillingLabel(selectedUser)}</strong></div>
          </section>
          <section id="admin-user-panel-permissions" role="tabpanel" aria-labelledby="admin-user-tab-permissions" hidden={tab !== 'permissions'}>
            <form id="admin-user-policy-form" className="admin-user-policy-form" aria-label="用户权限设置" onSubmit={event => { event.preventDefault(); save(); }}>
              <fieldset disabled={updateMutation.isPending}>
                <h5>账号与操作权限</h5>
                <label className="admin-user-field"><span>账号状态</span><select value={draft.status} onChange={event => editDraft({ status: event.target.value as PlatformAdminUser['status'] })} aria-label={`${selectedUser.email} 状态`}><option value="active">正常</option><option value="suspended">已暂停</option></select></label>
                <label className="admin-user-permission"><span>平台访问</span><input type="checkbox" aria-label={`${selectedUser.email} 平台访问`} checked={draft.canUsePlatform} onChange={event => editDraft({ canUsePlatform: event.target.checked })} /></label>
                <label className="admin-user-permission"><span>视频生成</span><input type="checkbox" aria-label={`${selectedUser.email} 视频生成`} checked={draft.canGenerateVideo} onChange={event => editDraft({ canGenerateVideo: event.target.checked })} /></label>
              </fieldset>
            </form>
            <h5>算力账户</h5>
            <p>按算力使用，无免费生成额度。算力由所属客户组织共享。</p>
            {selectedUser.workspaceId && selectedUser.role !== 'platform_admin' && <CreditAllocation key={selectedUser.id} workspaceId={selectedUser.workspaceId} userId={selectedUser.id} />}
          </section>
          <section id="admin-user-panel-workspace" role="tabpanel" aria-labelledby="admin-user-tab-workspace" hidden={tab !== 'workspace'}>
            <h5>所属工作空间</h5><div className="admin-user-workspace-heading"><Building2 size={20} aria-hidden="true" /><strong>{selectedUser.workspaceName ?? '未创建工作空间'}</strong></div>
            <dl className="admin-user-info-grid"><div className="full-width"><dt>工作空间 ID</dt><dd className="admin-user-identifier">{selectedUser.workspaceId ?? '未分配'}</dd></div><div className="full-width"><dt>成员角色</dt><dd>{roleLabels[selectedUser.role] ?? selectedUser.role}</dd></div></dl>
          </section>
        </div>
        <OperationProgress active={updateMutation.isPending} title="正在保存用户权限与额度" />
        <footer className="admin-user-detail-footer">
          {feedback[selectedUser.id]?.text && <p role={feedback[selectedUser.id].error ? 'alert' : 'status'} className={feedback[selectedUser.id].error ? 'platform-admin-error' : 'platform-admin-success'}>{feedback[selectedUser.id].text}</p>}
          {tab === 'permissions' ? <div className="admin-user-detail-actions"><button className="btn outline" type="button" disabled={!dirty || updateMutation.isPending} onClick={() => { setDrafts(current => { const next = { ...current }; delete next[selectedUser.id]; return next; }); setFeedback(current => ({ ...current, [selectedUser.id]: { text: '' } })); }}><X size={14} aria-hidden="true" />放弃修改</button><button className="btn primary" type="submit" form="admin-user-policy-form" disabled={updateMutation.isPending}><Save size={14} aria-hidden="true" />{updateMutation.isPending ? '保存中…' : '保存'}</button></div> : <button className="btn outline admin-user-edit" type="button" onClick={() => setTab('permissions')}><Pencil size={14} aria-hidden="true" />编辑权限与额度</button>}
        </footer>
      </aside>}
    </div>
  </>;
}
