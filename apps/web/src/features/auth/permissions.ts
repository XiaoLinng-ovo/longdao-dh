import type { Role } from './roles';

export const PERMISSIONS = {
  productsRead: 'products.read',
  productsWrite: 'products.write',
  videosRead: 'videos.read',
  videosWrite: 'videos.write',
  contentRead: 'content.read',
  contentWrite: 'content.write',
  campaignsRead: 'campaigns.read',
  campaignsWrite: 'campaigns.write',
  campaignsLaunch: 'campaigns.launch',
  analyticsRead: 'analytics.read',
  operationsRead: 'operations.read',
  financeRead: 'finance.read',
  settingsManage: 'settings.manage',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

const brandPermissions: readonly Permission[] = [
  PERMISSIONS.productsRead, PERMISSIONS.productsWrite, PERMISSIONS.videosRead, PERMISSIONS.videosWrite,
  PERMISSIONS.contentRead, PERMISSIONS.contentWrite, PERMISSIONS.campaignsRead, PERMISSIONS.campaignsWrite,
  PERMISSIONS.campaignsLaunch, PERMISSIONS.analyticsRead, PERMISSIONS.operationsRead,
];

const creatorPermissions: readonly Permission[] = [
  PERMISSIONS.videosRead, PERMISSIONS.videosWrite, PERMISSIONS.contentRead, PERMISSIONS.contentWrite,
];

const agencyPermissions: readonly Permission[] = [...brandPermissions, PERMISSIONS.financeRead];

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  brand_operator: brandPermissions,
  creator: creatorPermissions,
  agency_operator: agencyPermissions,
  platform_admin: Object.values(PERMISSIONS),
};

export type PermissionCheck =
  | { allowed: true; permission: Permission }
  | { allowed: false; permission: Permission; reason: string };

export function can(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

export function assertCan(role: Role, permission: Permission): PermissionCheck {
  return can(role, permission)
    ? { allowed: true, permission }
    : { allowed: false, permission, reason: `${role} cannot perform ${permission}` };
}
