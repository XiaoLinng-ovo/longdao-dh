import type { AuthContext, AuthContextPermission } from './context';
import type { WorkspaceType } from '@longdao/domain';

export class AuthorizationError extends Error {
  readonly code: 'auth_required' | 'permission_denied' | 'scope_denied';
  readonly status: 401 | 403;

  constructor(
    code: 'auth_required' | 'permission_denied' | 'scope_denied',
    status: 401 | 403,
    message = code,
  ) {
    super(message);
    this.name = 'AuthorizationError';
    this.code = code;
    this.status = status;
  }
}

export function getEffectivePermissions(authContext: AuthContext): AuthContextPermission[] {
  const unique = new Map<string, AuthContextPermission>();
  for (const permission of authContext.permissions) {
    unique.set(permission.code, permission);
  }
  return [...unique.values()].sort(
    (left, right) => left.code.localeCompare(right.code) || left.id.localeCompare(right.id),
  );
}

export function hasPermission(authContext: AuthContext | null, permissionCode: string): boolean {
  return Boolean(
    authContext
    && authContext.permissions.some((permission) => permission.code === permissionCode),
  );
}

export function requirePermission(authContext: AuthContext | null, permissionCode: string): void {
  if (!authContext) throw new AuthorizationError('auth_required', 401);
  if (!hasPermission(authContext, permissionCode)) {
    throw new AuthorizationError('permission_denied', 403);
  }
}

export function requireScope(authContext: AuthContext | null, scope: WorkspaceType): void {
  if (!authContext) throw new AuthorizationError('auth_required', 401);
  if (authContext.scope !== scope) {
    throw new AuthorizationError('scope_denied', 403);
  }
}
