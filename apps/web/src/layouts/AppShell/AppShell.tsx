import { useEffect, useRef, useState } from 'react';
import { Bell, ChevronDown, LogOut, Search } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import type { Role } from '../../features/auth/roles';
import type { PersistedWorkflow } from '../../app/types';
import { findNavigationItem, navigationItems } from './navigation';
import { useGlobalStore } from '../../app/providers/global-store';
import { useAuthSession } from '../../features/auth/auth-session';
import { queryClient } from '../../app/providers/query-provider';
import { useRuntimeSettings } from '../../app/providers/runtime-settings';
import { prepareWorkflowLeave } from '../../services/workflow-leave-guard';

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
  const current = findNavigationItem(location.pathname);
  const workflowItems = navigationItems.filter((item) => item.step);
  const customFissionItems = navigationItems.filter((item) => item.customFission && (!item.roles || item.roles.includes(role)));
  const overviewItems = navigationItems.filter((item) => !item.step && !item.customFission && (!item.roles || item.roles.includes(role)));
  const accountName = session?.displayName ?? roleLabels[role].split(' · ')[1] ?? workspaceName;
  const accountMeta = session
    ? `${session.email} · ${roleLabels[role].split(' · ')[0]}`
    : `${roleLabels[role]}${mode === 'mock' ? ' · 本地演示账号' : ''}`;
  const roleName = roleLabels[role].split(' · ')[0];
  const hasWorkflowBar = Boolean(current?.step || current?.customFission);
  const [openPopover, setOpenPopover] = useState<'notifications' | 'profile' | null>(null);
  const [searchText, setSearchText] = useState('');
  const [searchType, setSearchType] = useState<'products' | 'videos'>('products');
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
      await prepareWorkflowLeave();
    } catch (error) {
      notify(error instanceof Error ? error.message : '草稿未保存，请保存后再退出');
      return;
    }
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

  const renderNavCard = (item: typeof navigationItems[number]) => {
    const active = current === item;
    const Icon = item.icon;
    return <Link key={item.path} className={`nav-card ${active ? 'active' : ''}`} to={item.path} title={item.label} aria-label={item.label} aria-current={active ? 'page' : undefined} data-testid={`nav.card.${item.path.replace(/^\//, '').replace(/\//g, '-') || 'home'}`} onClick={event=>{
      if(event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
      event.preventDefault();
      void prepareWorkflowLeave().then(()=>navigate(item.path)).catch(error=>notify(error instanceof Error?error.message:'草稿未保存，请保存后再切换页面'));
    }}>
      <span className="nav-card-icon"><Icon size={18} strokeWidth={1.7} aria-hidden="true" /></span>
      <span className="nav-card-content"><strong>{item.label}</strong></span>
    </Link>;
  };

  const recreationFlowItems = [
    { path: '/recreation', label: '复刻准备' },
    { path: '/recreation/video-materials', label: '素材库选视频（可选）' },
    { path: '/recreation/content-fission', label: '裂变生成' },
  ];
  const isRecreationRoute = location.pathname === '/recreation' || location.pathname.startsWith('/recreation/');
  const flowItems = isRecreationRoute ? recreationFlowItems : workflowItems;
  const currentWorkflowIndex = flowItems.findIndex((item) => item.path === location.pathname);
  const stateWorkflowIndex = isRecreationRoute ? 0 : workflowItems.findIndex((item) => item.step === state.currentStep);
  const workflowProgressIndex = currentWorkflowIndex >= 0 ? currentWorkflowIndex : stateWorkflowIndex;

  return <div className="app"><aside className="sidebar"><div className="brand"><div className="logo">龙</div><div><strong>{runtimeSettings.general.platformName}</strong></div></div><nav className="side-nav" aria-label="主导航"><div className="nav-caption">核心工作流</div><div className="nav-card-list">{workflowItems.map((item) => renderNavCard(item))}</div><div className="nav-caption overview">自定义裂变</div><div className="nav-card-list">{customFissionItems.map((item) => renderNavCard(item))}</div><div className="nav-caption overview">创作工具</div><div className="nav-card-list">{overviewItems.map((item) => renderNavCard(item))}</div></nav><button className="user-switcher" onClick={handleLogout} aria-label="退出登录" title="退出登录"><span className="avatar">{accountName.slice(0, 1)}</span><span><strong>{accountName}</strong><small>{accountMeta}</small></span><LogOut className="sidebar-logout-icon" size={17} strokeWidth={1.7} aria-hidden="true" /></button></aside><section className="main"><header className="topbar"><div><h1>{current?.label || '页面'}</h1>{isSyncingWorkspaceData && <span>当前空间数据同步中</span>}</div><div className="topbar-actions">
          <form className="search" role="search" onSubmit={(event) => {
            event.preventDefault();
            const keyword = searchText.trim();
            if (keyword) navigate(`${searchType === 'products' ? '/product-selection' : '/video-materials'}?q=${encodeURIComponent(keyword)}`);
          }}>
            <select aria-label="搜索范围" value={searchType} onChange={(event) => setSearchType(event.target.value as 'products' | 'videos')}><option value="products">商品</option><option value="videos">视频</option></select>
            <input value={searchText} onChange={(event) => setSearchText(event.target.value)} placeholder="输入关键词" aria-label="搜索" />
            <button type="submit" className="icon-btn" title="搜索" aria-label="提交搜索"><Search size={16} strokeWidth={1.8} aria-hidden="true" /></button>
          </form>
          <div className="topbar-popover-wrap" ref={notificationPopoverRef}>
            <button
              className={`icon-btn ${openPopover === 'notifications' ? 'active' : ''}`}
              onClick={() => setOpenPopover((current) => current === 'notifications' ? null : 'notifications')}
              aria-label="通知"
              aria-expanded={openPopover === 'notifications'}
            >
              <Bell size={17} strokeWidth={1.8} aria-hidden="true" />{notifications.length > 0 && <i />}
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
              <span>{roleName}</span><ChevronDown size={15} strokeWidth={1.8} aria-hidden="true" />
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
        </div></header>{hasWorkflowBar && <div className="flow-bar">{flowItems.map((item, index) => <button type="button" key={item.path} className={`flow-step ${location.pathname === item.path ? 'active' : ''} ${workflowProgressIndex > index ? 'done' : ''}`} onClick={() => navigate(item.path)}><b>{index + 1}</b>{item.label.replace('短视频素材筛选', '匹配视频').replace('裂变短视频', '裂变生成').replace('数据选品', '选品')}</button>)}<span className="flow-context">{!isRecreationRoute && state.selectedProductIds.length ? `已选 ${state.selectedProductIds.length} 个商品` : null}</span></div>}<main className="content">{children}</main></section></div>;
}
