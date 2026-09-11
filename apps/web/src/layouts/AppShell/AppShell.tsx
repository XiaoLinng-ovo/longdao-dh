import { Link, useLocation, useNavigate } from 'react-router-dom';
import type { Role } from '../../features/auth/roles';
import type { PersistedWorkflow } from '../../app/types';
import { navigationItems } from './navigation';

const roleLabels: Record<Role, string> = { brand_operator: '品牌运营 · 陈国军', creator: '创作者 · 林小满', agency_operator: '机构运营 · 赵琳', platform_admin: '平台管理员 · 陈国军' };

export function AppShell({ children, role, setRole, state, notify }: { children: React.ReactNode; role: Role; setRole: (role: Role) => void; state: PersistedWorkflow; notify: (message: string) => void }) {
  const location = useLocation();
  const navigate = useNavigate();
  const current = navigationItems.find((item) => item.path === location.pathname);
  const workflowItems = navigationItems.filter((item) => item.step);
  const switchRole = () => {
    setRole(role === 'brand_operator' ? 'platform_admin' : 'brand_operator');
  };
  return <div className="app"><aside className="sidebar"><div className="brand"><div className="logo">龙</div><div><strong>龙道智能带货</strong><span>SMART COMMERCE</span></div></div><nav className="side-nav"><div className="nav-caption">工作流程</div>{workflowItems.map((item, index) => <Link key={item.path} className={`nav-item ${location.pathname === item.path ? 'active' : ''}`} to={item.path}><span className="nav-icon">{item.icon}</span><span>{item.label}</span><em className={state.currentStep === item.step ? 'current' : ''}>{index + 1}</em></Link>)}<div className="nav-caption overview">总览</div>{navigationItems.filter((item) => !item.step).map((item) => { if (item.roles && !item.roles.includes(role)) return null; return <Link key={item.path} className={`nav-item ${location.pathname === item.path ? 'active' : ''}`} to={item.path}><span className="nav-icon">{item.icon}</span><span>{item.label}</span></Link>; })}</nav><button className="user-switcher" onClick={switchRole}><span className="avatar">龙</span><span><strong>龙道数据集团</strong><small>{roleLabels[role]}</small></span><span className="chevron">⌄</span></button></aside><section className="main"><header className="topbar"><div><h1>{current?.label || '页面'}</h1><span>{location.pathname === '/dashboard' ? '业务经营总览 · 实时模拟数据' : '多级目录 · 数据驱动 · 智能协同'}</span></div><div className="topbar-actions"><label className="search"><span>⌕</span><input placeholder="搜索产品、视频..." aria-label="搜索" /></label><button className="icon-btn" onClick={() => notify('暂无新通知')} aria-label="通知">♢<i /></button><button className="role-pill" onClick={() => navigate('/settings')}>{role === 'brand_operator' ? '品牌运营' : role === 'platform_admin' ? '平台管理员' : role === 'agency_operator' ? '机构运营' : '创作者'}</button></div></header><div className="flow-bar">{workflowItems.map((item, index) => <div key={item.path} className={`flow-step ${location.pathname === item.path ? 'active' : ''} ${state.currentStep && workflowItems.findIndex((step) => step.step === state.currentStep) > index ? 'done' : ''}`} onClick={() => navigate(item.path)}><b>{index + 1}</b>{item.label.replace('短视频素材筛选', '匹配视频').replace('裂变短视频', '裂变生成').replace('数据选品', '选品')}</div>)}<span className="flow-context">{state.selectedProductIds.length ? `已选 ${state.selectedProductIds.length} 个商品` : '从选品开始构建增长链路'}</span></div><main className="content">{children}</main></section></div>;
}
