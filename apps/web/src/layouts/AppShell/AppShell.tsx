import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import type { Role } from '../../features/auth/roles';
import type { PersistedWorkflow } from '../../app/types';
import { navigationItems } from './navigation';
import { useGlobalStore } from '../../app/providers/global-store';
import { useAuthSession } from '../../features/auth/auth-session';
import { queryClient } from '../../app/providers/query-provider';
import { useRuntimeSettings } from '../../app/providers/runtime-settings';

const roleLabels: Record<Role, string> = {
  brand_operator: '品牌运营 · 陈国军',
  creator: '创作者 · 林小满',
  agency_operator: '机构运营 · 赵琳',
  platform_admin: '平台管理员 · 陈国军',
};

export function AppShell({ children, role, state, notify, resetPlatformState }: {
  children: React.ReactNode;
  role: Role;
  state: PersistedWorkflow;
  notify: (message: string) => void;
  resetPlatformState?: () => void;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const { mode, session, logout } = useAuthSession();
  const runtimeSettings = useRuntimeSettings();
  const isSyncingWorkspaceData = useGlobalStore((store) => store.workspaceDataRefreshing);
  const setCurrentWorkspace = useGlobalStore((store) => store.setCurrentWorkspace);
  const workspaceName = useGlobalStore((store) => store.currentWorkspace?.name ?? '龙道数据集团');
  const current = navigationItems.find((item) =>
    location.pathname === item.path || location.pathname.startsWith(`${item.path}/`),
  );
  const workflowItems = navigationItems.filter((item) => item.step);
  const overviewItems = navigationItems.filter((item) => !item.step && (!item.roles || item.roles.includes(role)));
  const accountName = session?.displayName ?? roleLabels[role].split(' · ')[1] ?? workspaceName;
  const accountMeta = session
    ? `${session.email} · ${roleLabels[role].split(' · ')[0]}`
    : `${roleLabels[role]}${mode === 'mock' ? ' · 本地演示账号' : ''}`;
  const roleName = roleLabels[role].split(' · ')[0];
  const [openPopover, setOpenPopover] = useState<'notifications' | 'profile' | null>(null);
  const notificationPopoverRef = useRef<HTMLDivElement>(null);
  const profilePopoverRef = useRef<HTMLDivElement>(null);
  const notifications: Array<{ id: string; title: string; detail: string }> = [];

  useEffect(() => {
    if (!openPopover) return;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      const activePopoverRef = openPopover === 'notifications' ? notificationPopoverRef : profilePopoverRef;
      if (target instanceof Node && !activePopoverRef.current?.contains(target)) {
        setOpenPopover(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenPopover(null);
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openPopover]);

  const handleLogout = async () => {
    try {
      await logout();
    } finally {
      // 退出后清理账号级业务状态，避免下一个账号继承上一个账号的数据。
      resetPlatformState?.();
      queryClient.clear();
      setCurrentWorkspace(null);
      navigate('/', { replace: true });
    }
  };

  const renderNavCard = (item: typeof navigationItems[number], index?: number) => {
    const active = location.pathname === item.path || location.pathname.startsWith(`${item.path}/`);
    return <Link key={item.path} className={`nav-card ${active ? 'active' : ''}`} to={item.path} data-testid={`nav.card.${item.path.replace(/^\//, '').replace(/\//g, '-') || 'home'}`}>
      <span className="nav-card-icon">{item.icon}</span>
      <span className="nav-card-content"><strong>{item.label}</strong><small>{item.step ? '核心工作流' : '运营模块'}</small></span>
      {item.step && <em className={state.currentStep === item.step ? 'current' : ''}>{(index ?? 0) + 1}</em>}
    </Link>;
  };

  return <div className="app"><aside className="sidebar"><div className="brand"><div className="logo">龙</div><div><strong>{runtimeSettings.general.platformName}</strong><span>SMART COMMERCE</span></div></div><nav className="side-nav"><div className="nav-caption">核心工作流</div><div className="nav-card-list">{workflowItems.map((item, index) => renderNavCard(item, index))}</div><div className="nav-caption overview">运营模块</div><div className="nav-card-list">{overviewItems.map((item) => renderNavCard(item))}</div></nav><button className="user-switcher" onClick={handleLogout} aria-label="退出登录" title="退出登录"><span className="avatar">{accountName.slice(0, 1)}</span><span><strong>{accountName}</strong><small>{accountMeta}</small></span><span className="chevron">退出</span></button></aside><section className="main"><header className="topbar"><div><h1>{current?.label || '页面'}</h1><span>{location.pathname === '/dashboard' ? '业务经营总览 · 实时模拟数据' : '多级目录 · 数据驱动 · 智能协同'}{isSyncingWorkspaceData ? ' · 当前空间数据同步中' : ''}</span></div><div className="topbar-actions">
          <label className="search"><span>⌕</span><input placeholder="搜索产品、视频..." aria-label="搜索" /></label>
          <div className="topbar-popover-wrap" ref={notificationPopoverRef}>
            <button
              className={`icon-btn ${openPopover === 'notifications' ? 'active' : ''}`}
              onClick={() => setOpenPopover((current) => current === 'notifications' ? null : 'notifications')}
              aria-label="通知"
              aria-expanded={openPopover === 'notifications'}
            >
              ♢<i />
            </button>
            {openPopover === 'notifications' && (
              <section className="topbar-popover notification-popover" aria-label="消息通知">
                <div className="popover-heading">
                  <strong>消息通知</strong>
                  <span>{notifications.length ? `${notifications.length} 条消息` : '全部消息'}</span>
                </div>
                {notifications.length ? (
                  <div className="notification-list">
                    {notifications.map((item) => <article key={item.id} className="notification-item"><strong>{item.title}</strong><small>{item.detail}</small></article>)}
                  </div>
                ) : (
                  <div className="popover-empty">
                    <span className="popover-empty-icon">◇</span>
                    <strong>暂无新消息</strong>
                    <small>新的通知会显示在这里</small>
                  </div>
                )}
              </section>
            )}
          </div>
          <div className="topbar-popover-wrap" ref={profilePopoverRef}>
            <button
              className={`role-pill ${openPopover === 'profile' ? 'active' : ''}`}
              onClick={() => setOpenPopover((current) => current === 'profile' ? null : 'profile')}
              aria-label="打开用户信息"
              aria-expanded={openPopover === 'profile'}
              title="查看用户信息"
            >
              {roleName}
            </button>
            {openPopover === 'profile' && (
              <section className="topbar-popover profile-popover" aria-label="用户信息">
                <div className="profile-popover-head">
                  <span className="profile-avatar">{accountName.slice(0, 1)}</span>
                  <div>
                    <strong>{accountName}</strong>
                    <small>{session?.email ?? '本地演示账号'}</small>
                  </div>
                </div>
                <div className="profile-meta-row"><span>当前角色</span><b>{roleName}</b></div>
                <button className="profile-logout" onClick={handleLogout}>退出登录</button>
              </section>
            )}
          </div>
        </div></header><div className="flow-bar">{workflowItems.map((item, index) => <div key={item.path} className={`flow-step ${location.pathname === item.path ? 'active' : ''} ${state.currentStep && workflowItems.findIndex((step) => step.step === state.currentStep) > index ? 'done' : ''}`} onClick={() => navigate(item.path)}><b>{index + 1}</b>{item.label.replace('短视频素材筛选', '匹配视频').replace('裂变短视频', '裂变生成').replace('数据选品', '选品')}</div>)}<span className="flow-context">{state.selectedProductIds.length ? `已选 ${state.selectedProductIds.length} 个商品` : '从选品开始构建增长链路'}</span></div><main className="content">{children}</main></section></div>;
}
