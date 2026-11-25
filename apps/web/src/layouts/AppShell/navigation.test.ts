import { describe, expect, it } from 'vitest';
import { findNavigationItem, navigationItems } from './navigation';
import { isHiddenModulePath } from '../../app/module-visibility';

describe('平台导航与单超级管理员入口', () => {
  it('任务与成本入口不再显示视频审批名称', () => {
    expect(findNavigationItem('/review-center')?.label).toBe('任务与成本');
  });

  it('任务与成本入口仅向平台管理员开放', () => {
    expect(findNavigationItem('/review-center')?.roles).toEqual(['platform_admin']);
  });

  it('不暴露工作空间、成员管理或站内角色切换入口', () => {
    const paths = navigationItems.map((item) => item.path);
    expect(paths).not.toContain('/workspaces');
    expect(paths).not.toContain('/workspace-members');
    expect(navigationItems.some((item) => item.label.includes('角色切换'))).toBe(false);
  });

  it('设置中已有的功能不在主导航重复展示', () => {
    const paths = navigationItems.map((item) => item.path);
    expect(paths).not.toContain('/model-config');
    expect(paths).not.toContain('/platform-connections');
    expect(paths).not.toContain('/audit');
    expect(paths.filter(path => path === '/settings')).toHaveLength(1);
  });

  it('隐藏投流相关的独立管理入口', () => {
    const paths = navigationItems.map((item) => item.path);
    for (const path of ['/brand-access', '/brands', '/ad-accounts', '/platform-connections']) {
      expect(paths).not.toContain(path);
      expect(findNavigationItem(path)).toBeUndefined();
    }
  });

  it('设置及其独立配置页面统一归属设置导航', () => {
    for (const path of ['/settings', '/settings/ai', '/model-config', '/audit', '/audit/detail']) {
      expect(findNavigationItem(path)?.path).toBe('/settings');
    }
    expect(findNavigationItem('/audit-other')).toBeUndefined();
  });

  it('将复刻素材准备放入独立自定义裂变入口，并保留三个持久化流程步骤', () => {
    const orderedPaths = navigationItems.map((item) => item.path);
    expect(orderedPaths).toEqual([
      '/product-selection',
      '/recreation',
      '/video-materials',
      '/content-fission',
      '/creation-history',
      '/prompts',
      '/generation-tasks',
      '/appeals',
      '/messages',
      '/admin/appeals',
      '/billing',
      '/platform-billing',
      '/review-center',
      '/resource-center',
      '/platform-admin',
      '/enterprises',
      '/enterprise',
      '/account',
      '/settings',
    ]);
    expect(navigationItems.filter(item => item.step).map(item => item.step)).toEqual(['product', 'video', 'fission']);
    expect(navigationItems.filter(item => item.customFission).map(item => item.path)).toEqual(['/recreation']);
    expect(navigationItems.find(item => item.path === '/recreation' && 'coreWorkflow' in item)).toBeUndefined();
  });

  it('拦截隐藏模块及子路径，不误伤同前缀路径', () => {
    expect(isHiddenModulePath('/adflow')).toBe(true);
    expect(isHiddenModulePath('/dashboard/legacy')).toBe(true);
    expect(isHiddenModulePath('/settings/platforms')).toBe(true);
    expect(isHiddenModulePath('/adflow-other')).toBe(false);
    expect(isHiddenModulePath('/settings/ai')).toBe(false);
  });

  it('平台管理入口仅向管理员开放', () => {
    expect(findNavigationItem('/platform-billing')?.roles).toEqual(['platform_admin']);
    expect(findNavigationItem('/platform-billing')?.path).toBe('/platform-billing');
    expect(findNavigationItem('/platform-admin')?.roles).toEqual(['platform_admin']);
    expect(isHiddenModulePath('/platform-admin')).toBe(false);
  });

  it('复刻批次和准备会话归属自定义裂变，普通批次保持核心工作流', () => {
    expect(findNavigationItem('/recreation/sessions/session-1')?.path).toBe('/recreation');
    expect(findNavigationItem('/recreation/content-fission/batches/batch-1')?.path).toBe('/recreation');
    expect(findNavigationItem('/content-fission/batches/batch-1')?.path).toBe('/content-fission');
  });
});
