import { useEffect, useRef, useState } from 'react';
import { Bell, Building2, ChevronDown, LogOut, Search, UserRound } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import type { Role } from '../../features/auth/roles';
import type { PersistedWorkflow } from '../../app/types';
import { findNavigationItem, navigationItems } from './navigation';
import { useGlobalStore } from '../../app/providers/global-store';
import { useAuthSession } from '../../features/auth/auth-session';
import { queryClient } from '../../app/providers/query-provider';
import { useRuntimeSettings } from '../../app/providers/runtime-settings';
import { prepareWorkflowLeave } from '../../services/workflow-leave-guard';
import '../../pages/enterprise/account.css';
import {useQuery} from '@tanstack/react-query';
import {appealsApi} from '../../services/appeals-api';
import {NotificationInbox} from '../../pages/appeals/MessageCenter';

const enterpriseAiPath = '/enterprise?tab=ai';

const roleLabels: Record<Role, string> = {
  tenant_admin: '企业管理员',
  brand_operator: '品牌运营 · 陈国军',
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
  const hasWorkspace = mode !== 'server' || Boolean(session?.workspaceId);
  const availableItems = navigationItems.filter(item => item.path !== '/account' && (hasWorkspace || (role === 'platform_admin' && item.path === '/settings') || ['/enterprises', '/platform-billing','/appeals','/messages','/admin/appeals'].includes(item.path)));
  const workflowItems = availableItems.filter((item) => item.step);
  const customFissionItems = availableItems.filter((item) => item.customFission && (!item.roles || item.roles.includes(role)));
  const overviewItems = availableItems.filter((item) => !item.step && !item.customFission && (!item.roles || item.roles.includes(role)));
  const showComputeLinks = hasWorkspace && current?.path === '/product-selection';
  const canConfigureAi = overviewItems.some((item) => item.path === '/enterprise');
  const accountName = session?.displayName ?? roleLabels[role].split(' · ')[1] ?? workspaceName;
  const roleName = roleLabels[role].split(' · ')[0];
  const hasWorkflowBar = hasWorkspace && Boolean(current?.step || current?.customFission);
  const [openPopover, setOpenPopover] = useState<'notifications' | 'profile' | null>(null);
  const [searchText, setSearchText] = useState('');
  const [searchType, setSearchType] = useState<'products' | 'videos'>('products');
  const notificationPopoverRef = useRef<HTMLDivElement>(null);
  const profilePopoverRef = useRef<HTMLDivElement>(null);
  const notificationQuery=useQuery({queryKey:['notifications',session?.id,1,'all'],queryFn:()=>appealsApi.notifications(),enabled:mode==='server'&&Boolean(session?.id),refetchInterval:15000});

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
    { path: '/recreation/video-materials', label: '参考视频来源' },
    { path: '/recreation/content-fission', label: '裂变生成' },
  ];
  const isRecreationRoute = location.pathname === '/recreation' || location.pathname.startsWith('/recreation/');
  const flowItems = isRecreationRoute ? recreationFlowItems : workflowItems;
  const currentWorkflowIndex = isRecreationRoute
    ? location.pathname.startsWith('/recreation/content-fission') ? 2 : location.pathname.startsWith('/recreation/video-materials') ? 1 : 0
    : flowItems.findIndex((item) => item.path === location.pathname);
  const stateWorkflowIndex = isRecreationRoute ? 0 : workflowItems.findIndex((item) => item.step === state.currentStep);
  const workflowProgressIndex = currentWorkflowIndex >= 0 ? currentWorkflowIndex : stateWorkflowIndex;

  return <div className="app"><aside className="sidebar"><div className="brand"><div className="logo">龙</div><div><strong>{runtimeSettings.general.platformName}</strong></div></div><nav className="side-nav" aria-label="主导航"><div className="nav-caption">核心工作流</div><div className="nav-card-list">{workflowItems.map((item) => renderNavCard(item))}</div><div className="nav-caption overview">自定义裂变</div><div className="nav-card-list">{customFissionItems.map((item) => renderNavCard(item))}</div><div className="nav-caption overview">创作工具</div><div className="nav-card-list">{overviewItems.map((item) => renderNavCard(item))}</div></nav></aside><section className="main"><header className={`topbar${showComputeLinks ? ' topbar-with-compute-links' : ''}`}><div className="topbar-title"><h1>{current?.label || '页面'}</h1>{isSyncingWorkspaceData && <span>当前空间数据同步中</span>}</div>
        {showComputeLinks && <nav className="topbar-compute-links" aria-label="算力与 AI 配置">
          <a href="https://ai.longdaoec.com" target="_blank" rel="noopener noreferrer" title="在新标签页打开算力充值">算力充值→</a>
          {canConfigureAi && <Link to={enterpriseAiPath} onClick={(event) => {
            if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            void prepareWorkflowLeave().then(() => navigate(enterpriseAiPath)).catch(error => notify(error instanceof Error ? error.message : '草稿未保存，请保存后再切换页面'));
          }}>去配置</Link>}
        </nav>}
        <div className="topbar-actions">
          {hasWorkspace && <form className="search" role="search" onSubmit={(event) => {
            event.preventDefault();
            const keyword = searchText.trim();
            if (keyword) navigate(`${searchType === 'products' ? '/product-selection' : '/video-materials'}?q=${encodeURIComponent(keyword)}`);
          }}>
            <select aria-label="搜索范围" value={searchType} onChange={(event) => setSearchType(event.target.value as 'products' | 'videos')}><option value="products">商品</option><option value="videos">视频</option></select>
            <input value={searchText} onChange={(event) => setSearchText(event.target.value)} placeholder="输入关键词" aria-label="搜索" />
            <button type="submit" className="icon-btn" title="搜索" aria-label="提交搜索"><Search size={16} strokeWidth={1.8} aria-hidden="true" /></button>
          </form>}
          <div className="topbar-popover-wrap" ref={notificationPopoverRef}>
            <button
              className={`icon-btn ${openPopover === 'notifications' ? 'active' : ''}`}
              onClick={() => setOpenPopover((current) => current === 'notifications' ? null : 'notifications')}
              aria-label="通知"
              aria-expanded={openPopover === 'notifications'}
            >
              <Bell size={17} strokeWidth={1.8} aria-hidden="true" />{(notificationQuery.data?.unread??0) > 0 && <i />}
            </button>
            {openPopover === 'notifications' && (
              <section className="topbar-popover notification-popover" aria-label="消息通知">
                <NotificationInbox compact onOpen={()=>setOpenPopover(null)}/>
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
              <span>{accountName}</span><ChevronDown size={15} strokeWidth={1.8} aria-hidden="true" />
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
                <Link className="account-profile-action" to="/account" onClick={event => {
                  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  void prepareWorkflowLeave().then(() => {setOpenPopover(null);navigate('/account');}).catch(error => notify(error instanceof Error ? error.message : '草稿未保存，请保存后再切换页面'));
                }}><UserRound size={16} aria-hidden="true"/>账户信息</Link>
                {mode === 'server' && role !== 'platform_admin' && <Link className="account-profile-action" to="/join-enterprise" onClick={event => {
                  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  void prepareWorkflowLeave().then(() => {setOpenPopover(null);navigate('/join-enterprise');}).catch(error => notify(error instanceof Error ? error.message : '草稿未保存，请保存后再切换页面'));
                }}><Building2 size={16} aria-hidden="true"/>加入企业</Link>}
                <button className="profile-logout" onClick={handleLogout}><LogOut size={16} aria-hidden="true"/>退出登录</button>
              </section>
            )}
          </div>
        </div></header>{hasWorkflowBar && <div className="flow-bar">{flowItems.map((item, index) => <button type="button" key={item.path} className={`flow-step ${currentWorkflowIndex === index ? 'active' : ''} ${workflowProgressIndex > index ? 'done' : ''}`} onClick={() => navigate(item.path)}><b>{index + 1}</b>{item.label.replace('短视频素材筛选', '匹配视频').replace('裂变短视频', '裂变生成').replace('数据选品', '选品')}</button>)}<span className="flow-context">{!isRecreationRoute && state.selectedProductIds.length ? `已选 ${state.selectedProductIds.length} 个商品` : null}</span></div>}<main className="content">{children}</main></section></div>;
}
