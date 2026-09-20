import { describe, expect, it } from 'vitest';
import { navigationItems } from './navigation';

describe('平台导航与单超级管理员入口', () => {
  it('不暴露工作空间、成员管理或站内角色切换入口', () => {
    const paths = navigationItems.map((item) => item.path);
    expect(paths).not.toContain('/workspaces');
    expect(paths).not.toContain('/workspace-members');
    expect(navigationItems.some((item) => item.label.includes('角色切换'))).toBe(false);
  });

  it('仅保留平台管理员可见的模型配置入口', () => {
    expect(navigationItems).toContainEqual(expect.objectContaining({ path: '/model-config', label: '模型配置', roles: ['platform_admin'] }));
  });
});
