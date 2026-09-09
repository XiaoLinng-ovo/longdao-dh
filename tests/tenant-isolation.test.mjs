import assert from 'node:assert/strict';
import test from 'node:test';

const {
  getAuthorizedTenantScope,
  requireAuthorizedTenantScope,
  requireCompanyAccess,
  requireGroupAccess,
  requireProjectAccess,
} = await import('../apps/api/src/tenant/service.ts');
const { AuthorizationError } = await import('../apps/api/src/auth/authorization.ts');

function baseContext(overrides = {}) {
  return {
    user: {
      id: 'user-1',
      organizationId: 'legacy-org',
      username: 'user-1',
      email: null,
      displayName: 'User 1',
      status: 'active',
      organizationName: 'Legacy Organization',
      roles: [],
    },
    session: { id: 'session-1', expiresAt: new Date(Date.now() + 60_000).toISOString() },
    activeWorkspace: null,
    membership: null,
    roles: [],
    permissions: [],
    scope: null,
    ...overrides,
  };
}

function companyWorkspace(companyId, groupId = null) {
  return {
    type: 'company',
    id: companyId,
    name: `Company ${companyId}`,
    code: companyId,
    group: groupId ? { id: groupId, name: `Group ${groupId}`, code: groupId } : null,
    company: { id: companyId, name: `Company ${companyId}`, code: companyId },
    project: null,
    membershipId: `membership-${companyId}`,
  };
}

function companyContext(companyId, groupId = null, membershipStatus = 'active') {
  return baseContext({
    activeWorkspace: companyWorkspace(companyId, groupId),
    membership: {
      type: 'company',
      id: `membership-${companyId}`,
      userId: 'user-1',
      companyId,
      status: membershipStatus,
    },
    scope: 'company',
  });
}

function groupWorkspace(groupId) {
  return {
    type: 'group',
    id: groupId,
    name: `Group ${groupId}`,
    code: groupId,
    group: { id: groupId, name: `Group ${groupId}`, code: groupId },
    company: null,
    project: null,
    membershipId: null,
  };
}

function groupContext(groupId, membershipStatus = 'active', roles = []) {
  return baseContext({
    activeWorkspace: groupWorkspace(groupId),
    membership: {
      type: 'group',
      id: `group-membership-${groupId}`,
      userId: 'user-1',
      groupId,
      status: membershipStatus,
    },
    roles,
    scope: 'group',
  });
}

function projectWorkspace(projectId, companyId, groupId = null) {
  return {
    type: 'project',
    id: projectId,
    name: `Project ${projectId}`,
    code: projectId,
    group: groupId ? { id: groupId, name: `Group ${groupId}`, code: groupId } : null,
    company: { id: companyId, name: `Company ${companyId}`, code: companyId },
    project: { id: projectId, name: `Project ${projectId}`, code: projectId },
    membershipId: `membership-${companyId}`,
  };
}

function projectContext(projectId, companyId, groupId = null, membershipStatus = 'active') {
  return baseContext({
    activeWorkspace: projectWorkspace(projectId, companyId, groupId),
    membership: {
      type: 'company',
      id: `membership-${companyId}`,
      userId: 'user-1',
      companyId,
      status: membershipStatus,
    },
    scope: 'project',
  });
}

function platformContext(withPlatformRole = true) {
  return baseContext({
    activeWorkspace: {
      type: 'platform',
      id: 'platform',
      name: 'Platform',
      code: 'platform',
      group: null,
      company: null,
      project: null,
      membershipId: null,
    },
    roles: withPlatformRole
      ? [{
          id: 'platform-role',
          code: 'platform-admin',
          name: 'Platform Admin',
          scope: 'platform',
          status: 'active',
          isSystem: true,
          groupId: null,
          companyId: null,
          projectId: null,
        }]
      : [],
    scope: 'platform',
  });
}

function assertScopeDenied(callback) {
  assert.throws(
    callback,
    (error) => error instanceof AuthorizationError && error.status === 403 && error.code === 'scope_denied',
  );
}

test('single company scope is derived from the active membership and workspace', () => {
  const authContext = companyContext('company-a', 'group-x');
  assert.deepEqual(getAuthorizedTenantScope(authContext), {
    scopeType: 'company',
    groupId: 'group-x',
    companyId: 'company-a',
    projectId: null,
  });
  assert.deepEqual(requireCompanyAccess(authContext), getAuthorizedTenantScope(authContext));
});

test('multi-company context stays bounded to the active company', () => {
  const authContext = companyContext('company-a');
  const scope = requireCompanyAccess(authContext, 'company-a');
  assert.equal(scope.companyId, 'company-a');
  assertScopeDenied(() => requireCompanyAccess(authContext, 'company-b'));
  assert.deepEqual(getAuthorizedTenantScope(authContext), {
    scopeType: 'company',
    groupId: null,
    companyId: 'company-a',
    projectId: null,
  });
});

test('client-supplied company, group, project, and scope values cannot alter the trusted scope', () => {
  const authContext = {
    ...companyContext('company-a'),
    companyId: 'company-b',
    groupId: 'group-b',
    projectId: 'project-b',
    requestedScope: 'group',
    query: { companyId: 'company-b' },
    body: { companyId: 'company-b' },
    params: { companyId: 'company-b' },
    headers: { companyId: 'company-b' },
  };
  assert.deepEqual(getAuthorizedTenantScope(authContext), {
    scopeType: 'company',
    groupId: null,
    companyId: 'company-a',
    projectId: null,
  });
  assertScopeDenied(() => requireCompanyAccess(authContext, authContext.companyId));
});

test('group scope is limited to the active group and never becomes company scope', () => {
  const authContext = groupContext('group-a', 'active', [{
    id: 'company-role',
    code: 'company-role',
    name: 'Company Role',
    scope: 'company',
    status: 'active',
    isSystem: false,
    groupId: null,
    companyId: 'company-a',
    projectId: null,
  }]);
  assert.deepEqual(requireGroupAccess(authContext, 'group-a'), {
    scopeType: 'group',
    groupId: 'group-a',
    companyId: null,
    projectId: null,
  });
  assertScopeDenied(() => requireGroupAccess(authContext, 'group-b'));
  assertScopeDenied(() => requireCompanyAccess(authContext, 'company-a'));
});

test('project scope includes only the active project and its authorized company', () => {
  const authContext = projectContext('project-a1', 'company-a', 'group-x');
  assert.deepEqual(requireProjectAccess(authContext, 'project-a1', 'company-a'), {
    scopeType: 'project',
    groupId: 'group-x',
    companyId: 'company-a',
    projectId: 'project-a1',
  });
  assertScopeDenied(() => requireProjectAccess(authContext, 'project-a2', 'company-a'));
  assertScopeDenied(() => requireProjectAccess(authContext, 'project-a1', 'company-b'));
  assertScopeDenied(() => requireCompanyAccess(authContext, 'company-a'));
});

test('project context is rejected when the project workspace and membership company disagree', () => {
  const authContext = projectContext('project-b1', 'company-b');
  authContext.membership.companyId = 'company-a';
  assert.equal(getAuthorizedTenantScope(authContext), null);
  assertScopeDenied(() => requireAuthorizedTenantScope(authContext));
});

test('suspended, revoked, and left memberships cannot establish a tenant scope', () => {
  for (const status of ['suspended', 'revoked', 'left']) {
    const authContext = companyContext('company-a', null, status);
    assert.equal(getAuthorizedTenantScope(authContext), null, status);
    assertScopeDenied(() => requireAuthorizedTenantScope(authContext));
  }
  for (const status of ['suspended', 'revoked']) {
    const authContext = groupContext('group-a', status);
    assert.equal(getAuthorizedTenantScope(authContext), null, status);
  }
});

test('disabled roles do not widen the membership-derived tenant boundary', () => {
  const authContext = companyContext('company-a');
  authContext.roles = [{
    id: 'disabled-role',
    code: 'disabled-role',
    name: 'Disabled Role',
    scope: 'company',
    status: 'disabled',
    isSystem: false,
    groupId: null,
    companyId: 'company-b',
    projectId: null,
  }];
  assert.deepEqual(getAuthorizedTenantScope(authContext), {
    scopeType: 'company',
    groupId: null,
    companyId: 'company-a',
    projectId: null,
  });
  assertScopeDenied(() => requireCompanyAccess(authContext, 'company-b'));
});

test('organization scope is not silently promoted to a company, group, or project scope', () => {
  const authContext = companyContext('company-a');
  authContext.scope = 'organization';
  assert.equal(getAuthorizedTenantScope(authContext), null);
  assertScopeDenied(() => requireAuthorizedTenantScope(authContext));
});

test('platform scope requires an explicit active platform role and clean platform workspace', () => {
  assert.deepEqual(getAuthorizedTenantScope(platformContext(true)), {
    scopeType: 'platform',
    groupId: null,
    companyId: null,
    projectId: null,
  });
  assert.equal(getAuthorizedTenantScope(platformContext(false)), null);
  assertScopeDenied(() => requireAuthorizedTenantScope(platformContext(false)));

  const ordinaryUser = companyContext('company-a');
  ordinaryUser.scope = 'platform';
  ordinaryUser.activeWorkspace = platformContext(false).activeWorkspace;
  assert.equal(getAuthorizedTenantScope(ordinaryUser), null);
  assertScopeDenied(() => requireAuthorizedTenantScope(ordinaryUser));
});

test('workspace changes cause a fresh scope calculation without retaining company A identifiers', () => {
  const companyAContext = companyContext('company-a');
  const companyBContext = companyContext('company-b');
  assert.equal(requireCompanyAccess(companyAContext).companyId, 'company-a');
  assert.equal(requireCompanyAccess(companyBContext).companyId, 'company-b');
  assert.notEqual(getAuthorizedTenantScope(companyAContext).companyId, getAuthorizedTenantScope(companyBContext).companyId);
});

test('require helpers enforce exact boundary type and 401 for missing authentication', () => {
  assert.throws(
    () => requireAuthorizedTenantScope(null),
    (error) => error instanceof AuthorizationError && error.status === 401 && error.code === 'auth_required',
  );
  assert.throws(
    () => requireCompanyAccess(null),
    (error) => error instanceof AuthorizationError && error.status === 401 && error.code === 'auth_required',
  );
  assertScopeDenied(() => requireGroupAccess(companyContext('company-a')));
  assertScopeDenied(() => requireProjectAccess(companyContext('company-a')));
});

test('invalid active workspace and missing membership produce no authorized scope', () => {
  const noWorkspace = baseContext();
  assert.equal(getAuthorizedTenantScope(noWorkspace), null);
  assertScopeDenied(() => requireAuthorizedTenantScope(noWorkspace));

  const missingMembership = companyContext('company-a');
  missingMembership.membership = null;
  assert.equal(getAuthorizedTenantScope(missingMembership), null);
});
