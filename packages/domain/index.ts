// Phase 1-05B domain primitives. Authorization services are intentionally deferred.

export type RoleScope = 'platform' | 'organization' | 'group' | 'company' | 'project';
export type WorkspaceType = 'platform' | 'group' | 'company' | 'project';
export type RoleStatus = 'active' | 'disabled' | 'archived';
export type MembershipStatus = 'invited' | 'active' | 'suspended' | 'left' | 'revoked';
export type GroupMembershipStatus = 'active' | 'suspended' | 'revoked';

export interface Group {
  id: string;
  code: string;
  name: string;
  status: 'active' | 'suspended' | 'archived';
  createdAt: string;
  updatedAt: string;
}

export interface Company {
  id: string;
  code: string;
  name: string;
  status: 'active' | 'suspended' | 'archived';
  projectIsolationEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Project {
  id: string;
  companyId: string;
  code: string;
  name: string;
  status: 'active' | 'suspended' | 'archived';
  createdAt: string;
  updatedAt: string;
}

export interface CompanyMembership {
  id: string;
  userId: string;
  companyId: string;
  status: MembershipStatus;
  invitedAt: string | null;
  joinedAt: string | null;
  leftAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GroupMembership {
  id: string;
  userId: string;
  groupId: string;
  status: GroupMembershipStatus;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceContext {
  type: WorkspaceType;
  groupId: string | null;
  companyId: string | null;
  membershipId: string | null;
  projectId: string | null;
}

export interface RoleAssignment {
  roleScope: RoleScope;
  membershipCompanyId: string;
  roleCompanyId: string | null;
  roleGroupId: string | null;
  roleProjectId: string | null;
  projectCompanyId: string | null;
}

export interface GroupRoleAssignment {
  roleScope: RoleScope;
  membershipGroupId: string;
  roleGroupId: string | null;
}

/**
 * Database constraints cover the shape; this validator is the domain-level
 * guard that must also run before a role assignment is persisted.
 */
export function isRoleAssignmentCompatible(input: RoleAssignment): boolean {
  if (input.roleScope === 'company') {
    return input.roleCompanyId === input.membershipCompanyId
      && input.roleGroupId === null
      && input.roleProjectId === null;
  }
  if (input.roleScope === 'project') {
    return input.roleProjectId !== null
      && input.projectCompanyId === input.membershipCompanyId
      && input.roleCompanyId === input.membershipCompanyId
      && input.roleGroupId === null;
  }
  return false;
}

export function isGroupRoleAssignmentCompatible(input: GroupRoleAssignment): boolean {
  return input.roleScope === 'group'
    && input.roleGroupId === input.membershipGroupId;
}

export function isActiveMembership(status: MembershipStatus): boolean {
  return status === 'active';
}

export function isActiveRole(status: RoleStatus): boolean {
  return status === 'active';
}

export function isWorkspaceConsistent(workspace: WorkspaceContext): boolean {
  if (workspace.type === 'platform') {
    return workspace.groupId === null && workspace.companyId === null
      && workspace.membershipId === null && workspace.projectId === null;
  }
  if (workspace.type === 'group') {
    return workspace.groupId !== null && workspace.companyId === null
      && workspace.membershipId === null && workspace.projectId === null;
  }
  if (workspace.type === 'company') {
    return workspace.groupId === null && workspace.companyId !== null
      && workspace.membershipId !== null && workspace.projectId === null;
  }
  if (workspace.type === 'project') {
    return workspace.groupId === null && workspace.companyId !== null
      && workspace.membershipId !== null && workspace.projectId !== null;
  }
  return false;
}
