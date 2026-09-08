import assert from 'node:assert/strict';
import test from 'node:test';

const { AuthorizationError, getEffectivePermissions, hasPermission, requirePermission, requireScope } =
  await import('../apps/api/src/auth/authorization.ts');

function context(overrides = {}) {
  return {
    user: {},
    session: { id: 'session-1', expiresAt: new Date(Date.now() + 60_000).toISOString() },
    activeWorkspace: { type: 'company', id: 'company-1' },
    membership: { type: 'company', id: 'membership-1', userId: 'user-1', companyId: 'company-1', status: 'active' },
    roles: [],
    permissions: [
      { id: 'permission-1', code: 'product:read', name: 'Read products', resource: 'product', action: 'read' },
      { id: 'permission-2', code: 'product:read', name: 'Read products', resource: 'product', action: 'read' },
      { id: 'permission-3', code: 'product:write', name: 'Write products', resource: 'product', action: 'write' },
    ],
    scope: 'company',
    ...overrides,
  };
}

test('effective permissions are a unique union by permission code', () => {
  const permissions = getEffectivePermissions(context());
  assert.deepEqual(permissions.map((permission) => permission.code), ['product:read', 'product:write']);
  assert.equal(permissions.length, 2);
});

test('hasPermission and requirePermission enforce 401/403 semantics', () => {
  const authContext = context();
  assert.equal(hasPermission(authContext, 'product:read'), true);
  assert.equal(hasPermission(authContext, 'finance:read'), false);
  assert.doesNotThrow(() => requirePermission(authContext, 'product:read'));

  assert.throws(
    () => requirePermission(authContext, 'finance:read'),
    (error) => error instanceof AuthorizationError && error.status === 403 && error.code === 'permission_denied',
  );
  assert.throws(
    () => requirePermission(null, 'product:read'),
    (error) => error instanceof AuthorizationError && error.status === 401 && error.code === 'auth_required',
  );
});

test('requireScope uses the server-computed active scope', () => {
  const authContext = context();
  assert.doesNotThrow(() => requireScope(authContext, 'company'));
  assert.throws(
    () => requireScope(authContext, 'group'),
    (error) => error instanceof AuthorizationError && error.status === 403 && error.code === 'scope_denied',
  );
  assert.throws(
    () => requireScope(null, 'company'),
    (error) => error instanceof AuthorizationError && error.status === 401 && error.code === 'auth_required',
  );
});
