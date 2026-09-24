import type { WorkflowStep } from '@longdao/contracts';
import type { Role } from '../../features/auth/roles';

export type NavigationItem = { path: string; label: string; step?: WorkflowStep; icon: string; roles?: Role[] };

/**
 * 平台导航只保留当前设计需要的业务模块。
 * 工作空间、成员管理和站内角色切换不属于当前单超级管理员版本，因此不在前端提供入口。
 */
export const navigationItems: NavigationItem[] = [
  { path: '/product-selection', label: '数据选品', step: 'product', icon: '◈' },
  { path: '/video-materials', label: '短视频素材筛选', step: 'video', icon: '▶' },
  { path: '/content-fission', label: '裂变短视频', step: 'fission', icon: '◇' },
  { path: '/adflow', label: '智能投流', step: 'adflow', icon: '↗' },
  { path: '/analytics', label: '营销分析', step: 'analysis', icon: '⌁' },
  { path: '/prompts', label: '提示词管理', icon: '✎', roles: ['brand_operator', 'agency_operator', 'platform_admin'] },
  { path: '/generation-tasks', label: '生成任务', icon: '⛭', roles: ['brand_operator', 'agency_operator', 'platform_admin', 'creator'] },
  { path: '/campaign-performance', label: '计划绩效', icon: '▦', roles: ['brand_operator', 'agency_operator', 'platform_admin'] },
  { path: '/workflow-center', label: '工作流中心', icon: '⛓', roles: ['brand_operator', 'agency_operator', 'platform_admin'] },
  { path: '/review-center', label: '审核与成本', icon: '✓', roles: ['brand_operator', 'agency_operator', 'platform_admin', 'creator'] },
  { path: '/resource-center', label: '资源中心', icon: '▤', roles: ['brand_operator', 'agency_operator', 'platform_admin'] },
  { path: '/operations', label: '运营看板', icon: '▥', roles: ['brand_operator', 'agency_operator', 'platform_admin'] },
  { path: '/finance', label: '财务看板', icon: '¥', roles: ['agency_operator', 'platform_admin'] },
  { path: '/dashboard', label: '总览首页', icon: '⌂' },
  { path: '/model-config', label: '模型配置', icon: '⚙', roles: ['platform_admin'] },
  { path: '/platform-connections', label: '平台连接', icon: '⇄', roles: ['platform_admin'] },
  { path: '/brand-access', label: '品牌授权', icon: '◇', roles: ['platform_admin'] },
  { path: '/brands', label: '品牌目录', icon: '▦', roles: ['platform_admin', 'agency_operator'] },
  { path: '/ad-accounts', label: '广告账户', icon: '▣', roles: ['platform_admin', 'agency_operator'] },
  { path: '/audit', label: '审计日志', icon: '✓', roles: ['platform_admin'] },
  { path: '/settings', label: '设置', icon: '⚙' },
];
