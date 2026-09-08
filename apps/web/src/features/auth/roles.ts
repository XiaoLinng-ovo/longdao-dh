import type { Role } from '@longdao/contracts';

export type { Role } from '@longdao/contracts';

export const ROLES: readonly Role[] = ['brand_operator', 'creator', 'agency_operator', 'platform_admin'];

export const ROLE_LABELS: Record<Role, string> = {
  brand_operator: '品牌运营',
  creator: '创作者',
  agency_operator: '机构运营',
  platform_admin: '平台管理员',
};
