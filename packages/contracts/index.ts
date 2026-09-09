// Stable shared contracts for the Phase 1-05B organization model.

export type EntityId = string;
export type ISODateString = string;

export type GroupStatus = 'active' | 'suspended' | 'archived';
export type CompanyStatus = 'active' | 'suspended' | 'archived';
export type ProjectStatus = 'active' | 'suspended' | 'archived';
export type MembershipStatus = 'invited' | 'active' | 'suspended' | 'left' | 'revoked';
export type GroupMembershipStatus = 'active' | 'suspended' | 'revoked';
export type RoleStatus = 'active' | 'disabled' | 'archived';
export type RoleScope = 'platform' | 'organization' | 'group' | 'company' | 'project';
export type WorkspaceType = 'platform' | 'group' | 'company' | 'project';
export type AuthorizedTenantScope =
  | {
      scopeType: 'platform';
      groupId: null;
      companyId: null;
      projectId: null;
    }
  | {
      scopeType: 'group';
      groupId: EntityId;
      companyId: null;
      projectId: null;
    }
  | {
      scopeType: 'company';
      groupId: EntityId | null;
      companyId: EntityId;
      projectId: null;
    }
  | {
      scopeType: 'project';
      groupId: EntityId | null;
      companyId: EntityId;
      projectId: EntityId;
    };

export interface Group {
  id: EntityId;
  code: string;
  name: string;
  status: GroupStatus;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface Company {
  id: EntityId;
  code: string;
  name: string;
  status: CompanyStatus;
  projectIsolationEnabled: boolean;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface Project {
  id: EntityId;
  companyId: EntityId;
  code: string;
  name: string;
  status: ProjectStatus;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface CompanyMembership {
  id: EntityId;
  userId: EntityId;
  companyId: EntityId;
  status: MembershipStatus;
  invitedAt: ISODateString | null;
  joinedAt: ISODateString | null;
  leftAt: ISODateString | null;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface GroupMembership {
  id: EntityId;
  userId: EntityId;
  groupId: EntityId;
  status: GroupMembershipStatus;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface Role {
  id: EntityId;
  code: string;
  name: string;
  scope: RoleScope;
  status: RoleStatus;
  isSystem: boolean;
  groupId: EntityId | null;
  companyId: EntityId | null;
  projectId: EntityId | null;
  createdAt: ISODateString;
}

export interface WorkspaceContext {
  type: WorkspaceType;
  groupId: EntityId | null;
  companyId: EntityId | null;
  membershipId: EntityId | null;
  projectId: EntityId | null;
}

export interface Workspace {
  type: WorkspaceType;
  id: EntityId;
  name: string;
  code: string;
  group: { id: EntityId; name: string; code: string } | null;
  company: { id: EntityId; name: string; code: string } | null;
  project: { id: EntityId; name: string; code: string } | null;
  membershipId: EntityId | null;
}

export type ActiveWorkspace = Workspace | null;
