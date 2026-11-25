import type { Role } from '../../features/auth/roles';
export const canManageResources=(role:Role)=>['brand_operator','agency_operator','platform_admin'].includes(role);
