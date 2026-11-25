import type { AppRole } from '@longdao/contracts';

export type Role = AppRole;

export const ROLES: readonly Role[] = ['brand_operator', 'agency_operator', 'tenant_admin', 'platform_admin'];

export const ROLE_LABELS: Record<Role, string> = {
  brand_operator: '品牌运营',
  agency_operator: '机构运营',
  platform_admin: '平台管理员',
  tenant_admin: '企业管理员',
};
