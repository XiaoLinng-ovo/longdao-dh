import type { AuthorizedTenantScope } from '@longdao/contracts';
import type { AuthContext } from '../auth/context';
import { AuthorizationError } from '../auth/authorization.ts';

export type { AuthorizedTenantScope } from '@longdao/contracts';

type CompanyTenantScope = Extract<AuthorizedTenantScope, { scopeType: 'company' }>;
type GroupTenantScope = Extract<AuthorizedTenantScope, { scopeType: 'group' }>;
type ProjectTenantScope = Extract<AuthorizedTenantScope, { scopeType: 'project' }>;

function scopeDenied(): never {
  throw new AuthorizationError('scope_denied', 403);
}

function hasAuthorizedPlatformRole(authContext: AuthContext): boolean {
  return authContext.roles.some((role) => (
    role.status === 'active'
    && role.scope === 'platform'
    && role.groupId === null
    && role.companyId === null
    && role.projectId === null
  ));
}

function isValidPlatformContext(authContext: AuthContext): boolean {
  const workspace = authContext.activeWorkspace;
  return authContext.scope === 'platform'
    && workspace?.type === 'platform'
    && workspace.group === null
    && workspace.company === null
    && workspace.project === null
    && workspace.membershipId === null
    && authContext.membership === null
    && hasAuthorizedPlatformRole(authContext);
}

function isValidCompanyContext(authContext: AuthContext): boolean {
  const workspace = authContext.activeWorkspace;
  const membership = authContext.membership;
  return authContext.scope === 'company'
    && workspace?.type === 'company'
    && workspace.id === workspace.company?.id
    && workspace.company !== null
    && workspace.project === null
    && workspace.membershipId !== null
    && membership?.type === 'company'
    && membership.status === 'active'
    && membership.userId === authContext.user.id
    && membership.id === workspace.membershipId
    && membership.companyId === workspace.company.id;
}

function isValidGroupContext(authContext: AuthContext): boolean {
  const workspace = authContext.activeWorkspace;
  const membership = authContext.membership;
  return authContext.scope === 'group'
    && workspace?.type === 'group'
    && workspace.id === workspace.group?.id
    && workspace.group !== null
    && workspace.company === null
    && workspace.project === null
    && workspace.membershipId === null
    && membership?.type === 'group'
    && membership.status === 'active'
    && membership.userId === authContext.user.id
    && membership.groupId === workspace.group.id;
}

function isValidProjectContext(authContext: AuthContext): boolean {
  const workspace = authContext.activeWorkspace;
  const membership = authContext.membership;
  return authContext.scope === 'project'
    && workspace?.type === 'project'
    && workspace.id === workspace.project?.id
    && workspace.project !== null
    && workspace.company !== null
    && workspace.membershipId !== null
    && membership?.type === 'company'
    && membership.status === 'active'
    && membership.userId === authContext.user.id
    && membership.id === workspace.membershipId
    && membership.companyId === workspace.company.id;
}

/**
 * Returns the server-computed tenant boundary for the active workspace.
 *
 * This function intentionally accepts no request/query/body identifiers. The
 * only source of tenant identifiers is the already validated AuthContext,
 * which was built from the authenticated session and authorized workspace.
 * A null result means that the context is unauthenticated or inconsistent;
 * callers that need an enforced boundary should use requireAuthorizedTenantScope.
 */
export function getAuthorizedTenantScope(
  authContext: AuthContext | null | undefined,
): AuthorizedTenantScope | null {
  if (!authContext?.activeWorkspace) return null;

  if (isValidPlatformContext(authContext)) {
    return { scopeType: 'platform', groupId: null, companyId: null, projectId: null };
  }

  if (isValidGroupContext(authContext)) {
    const group = authContext.activeWorkspace?.group;
    if (!group) return null;
    return {
      scopeType: 'group',
      groupId: group.id,
      companyId: null,
      projectId: null,
    };
  }

  if (isValidCompanyContext(authContext)) {
    const workspace = authContext.activeWorkspace;
    if (!workspace?.company) return null;
    return {
      scopeType: 'company',
      groupId: workspace.group?.id ?? null,
      companyId: workspace.company.id,
      projectId: null,
    };
  }

  if (isValidProjectContext(authContext)) {
    const workspace = authContext.activeWorkspace;
    if (!workspace?.company || !workspace.project) return null;
    return {
      scopeType: 'project',
      groupId: workspace.group?.id ?? null,
      companyId: workspace.company.id,
      projectId: workspace.project.id,
    };
  }

  return null;
}

export function requireAuthorizedTenantScope(
  authContext: AuthContext | null | undefined,
): AuthorizedTenantScope {
  if (!authContext) throw new AuthorizationError('auth_required', 401);
  return getAuthorizedTenantScope(authContext) ?? scopeDenied();
}

export function requireCompanyAccess(
  authContext: AuthContext | null | undefined,
  requestedCompanyId?: string,
): CompanyTenantScope {
  const scope = requireAuthorizedTenantScope(authContext);
  if (scope.scopeType !== 'company') scopeDenied();
  if (requestedCompanyId !== undefined && scope.companyId !== requestedCompanyId) {
    scopeDenied();
  }
  return scope;
}

export function requireGroupAccess(
  authContext: AuthContext | null | undefined,
  requestedGroupId?: string,
): GroupTenantScope {
  const scope = requireAuthorizedTenantScope(authContext);
  if (scope.scopeType !== 'group') scopeDenied();
  if (requestedGroupId !== undefined && scope.groupId !== requestedGroupId) {
    scopeDenied();
  }
  return scope;
}

export function requireProjectAccess(
  authContext: AuthContext | null | undefined,
  requestedProjectId?: string,
  requestedCompanyId?: string,
): ProjectTenantScope {
  const scope = requireAuthorizedTenantScope(authContext);
  if (scope.scopeType !== 'project') scopeDenied();
  if (requestedProjectId !== undefined && scope.projectId !== requestedProjectId) {
    scopeDenied();
  }
  if (requestedCompanyId !== undefined && scope.companyId !== requestedCompanyId) {
    scopeDenied();
  }
  return scope;
}
