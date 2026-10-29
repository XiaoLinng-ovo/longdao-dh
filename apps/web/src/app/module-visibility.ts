// 投流由独立系统承接；保留实现和数据，仅隐藏当前平台中的相关入口。
export const advertisingEnabled = false;

const advertisingModulePaths = [
  '/adflow', '/analytics', '/campaign-performance', '/workflow-center',
  '/operations', '/finance', '/dashboard', '/brand-access', '/brands',
  '/ad-accounts', '/platform-connections', '/settings/platforms',
];

export function isHiddenModulePath(pathname: string): boolean {
  return !advertisingEnabled && advertisingModulePaths.some((path) =>
    pathname === path || pathname.startsWith(`${path}/`),
  );
}
