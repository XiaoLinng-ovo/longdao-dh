import type { WorkflowStep } from '@longdao/contracts';
import type { Role } from '../../features/auth/roles';

export type NavigationItem = { path: string; label: string; step?: WorkflowStep; icon: string; roles?: Role[] };

export const navigationItems: NavigationItem[] = [
  { path: '/product-selection', label: '数据选品', step: 'product', icon: '◈' },
  { path: '/video-materials', label: '短视频素材筛选', step: 'video', icon: '▶' },
  { path: '/content-fission', label: '裂变短视频', step: 'fission', icon: '◇' },
  { path: '/adflow', label: '智能投流', step: 'adflow', icon: '↗' },
  { path: '/analytics', label: '营销分析', step: 'analysis', icon: '⌁' },
  { path: '/operations', label: '运营看板', icon: '▥', roles: ['brand_operator', 'agency_operator', 'platform_admin'] },
  { path: '/finance', label: '财务看板', icon: '¥', roles: ['agency_operator', 'platform_admin'] },
  { path: '/prompts', label: '提示词管理', icon: '✎', roles: ['brand_operator', 'agency_operator', 'platform_admin'] },
  { path: '/campaign-performance', label: '计划绩效', icon: '▦', roles: ['brand_operator', 'agency_operator', 'platform_admin'] },
  { path: '/generation-tasks', label: '生成任务', icon: '⛭', roles: ['brand_operator', 'agency_operator', 'platform_admin', 'creator'] },
  { path: '/workflow-center', label: '工作流中心', icon: '⛓', roles: ['brand_operator', 'agency_operator', 'platform_admin'] },
  { path: '/review-center', label: '审核与成本', icon: '✓', roles: ['brand_operator', 'agency_operator', 'platform_admin', 'creator'] },
  { path: '/resource-center', label: '资源中心', icon: '▤', roles: ['brand_operator', 'agency_operator', 'platform_admin'] },
  { path: '/dashboard', label: '总览首页', icon: '⌂' },
  { path: '/platform-connections', label: '平台连接', icon: '⇄', roles: ['platform_admin'] },
  { path: '/rbac', label: '权限管理', icon: '▣', roles: ['platform_admin'] },
  { path: '/audit-logs', label: '审计日志', icon: '⧉', roles: ['platform_admin'] },
  { path: '/settings', label: '设置', icon: '⚙' },
];
