import { advertisingEnabled, isHiddenModulePath } from '../../app/module-visibility';
import type { WorkflowStep } from '@longdao/contracts';
import {
  BarChart3, BookOpen, Boxes, ChartNoAxesCombined, ClipboardCheck, ClipboardList,
  FolderOpen, House, Landmark, ListVideo, Megaphone, Network,
  PenLine, Settings2, ShieldCheck, ShoppingBag, Sparkles,
  UsersRound, Workflow, Wallet, UserCog,
  type LucideIcon,
} from 'lucide-react';
import type { Role } from '../../features/auth/roles';

export type NavigationItem = { path: string; label: string; step?: WorkflowStep; customFission?: boolean; icon: LucideIcon; roles?: Role[]; relatedPaths?: string[] };

/**
 * 平台导航只保留当前设计需要的业务模块。
 * 工作空间、成员管理和站内角色切换不属于当前单超级管理员版本，因此不在前端提供入口。
 */
const allNavigationItems: NavigationItem[] = [
  { path: '/product-selection', label: '数据选品', step: 'product', icon: ShoppingBag },
  { path: '/recreation', label: '视频 / 图片复刻', customFission: true, icon: Sparkles, relatedPaths: ['/recreation/video-materials', '/recreation/content-fission', '/product-recreation'] },
  { path: '/video-materials', label: '短视频素材筛选', step: 'video', icon: ListVideo },
  { path: '/content-fission', label: '裂变短视频', step: 'fission', icon: Network },
  { path: '/creation-history', label: '创作记录', icon: FolderOpen, roles: ['brand_operator', 'agency_operator', 'platform_admin', 'creator'] },
  { path: '/adflow', label: '智能投流', step: 'adflow', icon: Megaphone },
  { path: '/analytics', label: '营销分析', step: 'analysis', icon: ChartNoAxesCombined },
  { path: '/prompts', label: '提示词管理', icon: PenLine, roles: ['brand_operator', 'agency_operator', 'platform_admin'] },
  { path: '/generation-tasks', label: '生成任务', icon: ClipboardList, roles: ['brand_operator', 'agency_operator', 'platform_admin', 'creator'] },
  { path: '/billing', label: '费用中心', icon: Wallet, relatedPaths: ['/platform-billing'] },
  { path: '/campaign-performance', label: '计划绩效', icon: BarChart3, roles: ['brand_operator', 'agency_operator', 'platform_admin'] },
  { path: '/workflow-center', label: '工作流中心', icon: Workflow, roles: ['brand_operator', 'agency_operator', 'platform_admin'] },
  { path: '/review-center', label: advertisingEnabled ? '审核与成本' : '任务与成本', icon: ClipboardCheck, roles: ['platform_admin'] },
  { path: '/resource-center', label: '资源中心', icon: FolderOpen, roles: ['brand_operator', 'agency_operator', 'platform_admin'] },
  { path: '/operations', label: '运营看板', icon: Boxes, roles: ['brand_operator', 'agency_operator', 'platform_admin'] },
  { path: '/finance', label: '财务看板', icon: Landmark, roles: ['agency_operator', 'platform_admin'] },
  { path: '/dashboard', label: '总览首页', icon: House },
  { path: '/brand-access', label: '品牌授权', icon: ShieldCheck, roles: ['platform_admin'] },
  { path: '/platform-admin', label: '平台管理', icon: UserCog, roles: ['platform_admin'] },
  { path: '/brands', label: '品牌目录', icon: BookOpen, roles: ['platform_admin', 'agency_operator'] },
  { path: '/ad-accounts', label: '广告账户', icon: UsersRound, roles: ['platform_admin', 'agency_operator'] },
  { path: '/settings', label: '设置', icon: Settings2, relatedPaths: ['/model-config', '/platform-connections', '/audit'] },
];

export const navigationItems: NavigationItem[] = allNavigationItems
  .filter((item) => !isHiddenModulePath(item.path))
  .map((item) => ({ ...item, relatedPaths: item.relatedPaths?.filter((path) => !isHiddenModulePath(path)) }));

export function findNavigationItem(pathname: string): NavigationItem | undefined {
  return navigationItems.find((item) =>
    [item.path, ...(item.relatedPaths ?? [])].some((path) =>
      pathname === path || pathname.startsWith(`${path}/`),
    ),
  );
}
