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
  { path: '/dashboard', label: '总览首页', icon: '⌂' },
  { path: '/settings', label: '设置', icon: '⚙' },
];
