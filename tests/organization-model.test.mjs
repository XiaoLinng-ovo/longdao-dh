import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const statuses = {
  activeMembership: 'active',
  inactiveMembership: 'suspended',
  activeRole: 'active',
  disabledRole: 'disabled',
};

function isActiveMembership(status) {
  return status === statuses.activeMembership;
}

function isActiveRole(status) {
  return status === statuses.activeRole;
}

function isWorkspaceConsistent(workspace) {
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

function isCompanyRoleForMembership(role, membership) {
  return role.scope === 'company'
    && role.companyId === membership.companyId
    && role.groupId === null
    && role.projectId === null;
}

function isProjectRoleForMembership(role, membership, project) {
  return role.scope === 'project'
    && role.companyId === membership.companyId
    && role.projectId === project.id
    && project.companyId === membership.companyId
    && role.groupId === null;
}

function createModel() {
  return {
    groups: new Map(),
    companies: new Map(),
    groupCompanies: new Map(),
    users: new Map(),
    companyMemberships: new Map(),
    groupMemberships: new Map(),
    projects: new Map(),
    roles: new Map(),
    membershipRoles: new Set(),
  };
}

function addGroup(model, group) {
  assert.ok(![...model.groups.values()].some((item) => item.code === group.code), 'group code must be unique');
  model.groups.set(group.id, group);
}

function addCompany(model, company) {
  assert.ok(![...model.companies.values()].some((item) => item.code === company.code), 'company code must be unique');
  model.companies.set(company.id, company);
}

function addGroupCompany(model, groupId, companyId) {
  assert.ok(model.groups.has(groupId), 'group must exist');
  assert.ok(model.companies.has(companyId), 'company must exist');
  assert.ok(![...model.groupCompanies.values()].some((item) => item.companyId === companyId), 'company can belong to at most one group');
  model.groupCompanies.set(`${groupId}:${companyId}`, { groupId, companyId });
}

function addCompanyMembership(model, membership) {
  assert.ok(model.users.has(membership.userId), 'user must exist');
  assert.ok(model.companies.has(membership.companyId), 'company must exist');
  assert.ok(![...model.companyMemberships.values()].some(
    (item) => item.userId === membership.userId && item.companyId === membership.companyId,
  ), 'user/company membership must be unique');
  model.companyMemberships.set(membership.id, membership);
}

function addGroupMembership(model, membership) {
  assert.ok(model.users.has(membership.userId), 'user must exist');
  assert.ok(model.groups.has(membership.groupId), 'group must exist');
  assert.ok(![...model.groupMemberships.values()].some(
    (item) => item.userId === membership.userId && item.groupId === membership.groupId,
  ), 'user/group membership must be unique');
  model.groupMemberships.set(membership.id, membership);
}

function addProject(model, project) {
  assert.ok(model.companies.has(project.companyId), 'project company must exist');
  assert.ok(![...model.projects.values()].some(
    (item) => item.companyId === project.companyId && item.code === project.code,
  ), 'project code must be unique within a company');
  model.projects.set(project.id, project);
}

function assignCompanyRole(model, membershipId, roleId, projectId = null) {
  const membership = model.companyMemberships.get(membershipId);
  const role = model.roles.get(roleId);
  assert.ok(membership && role, 'membership and role must exist');
  assert.ok(isActiveMembership(membership.status), 'inactive membership cannot receive an effective role');
  assert.ok(isActiveRole(role.status), 'disabled role cannot be effective');
  if (projectId === null) {
    assert.ok(isCompanyRoleForMembership(role, membership), 'company membership can only receive a matching company role');
  } else {
    const project = model.projects.get(projectId);
    assert.ok(project, 'project must exist');
    assert.ok(isProjectRoleForMembership(role, membership, project), 'project role must belong to the membership company and project');
  }
  const key = `${membershipId}:${roleId}:${projectId ?? ''}`;
  assert.ok(!model.membershipRoles.has(key), 'role assignment must be unique');
  model.membershipRoles.add(key);
}

test('multi-company membership and group membership are distinct relationships', () => {
  const model = createModel();
  addGroup(model, { id: 'g-x', code: 'group-x' });
  addCompany(model, { id: 'c-a', code: 'company-a' });
  addCompany(model, { id: 'c-b', code: 'company-b' });
  addCompany(model, { id: 'c-c', code: 'company-c' });
  addGroupCompany(model, 'g-x', 'c-a');
  addGroupCompany(model, 'g-x', 'c-b');
  model.users.set('u-1', { id: 'u-1' });
  addCompanyMembership(model, { id: 'm-a', userId: 'u-1', companyId: 'c-a', status: 'active' });
  addCompanyMembership(model, { id: 'm-b', userId: 'u-1', companyId: 'c-b', status: 'active' });
  addGroupMembership(model, { id: 'gm-x', userId: 'u-1', groupId: 'g-x', status: 'active' });

  assert.equal(model.companyMemberships.size, 2);
  assert.equal(model.groupMemberships.size, 1);
  assert.equal(model.groupCompanies.has('g-x:c-a'), true);
  assert.equal(model.groupCompanies.has('g-x:c-b'), true);
  assert.equal([...model.groupCompanies.values()].some((item) => item.companyId === 'c-c'), false);
});

test('company uniqueness and project-company relationship are enforced', () => {
  const model = createModel();
  addGroup(model, { id: 'g-x', code: 'group-x' });
  addCompany(model, { id: 'c-a', code: 'company-a' });
  addCompany(model, { id: 'c-b', code: 'company-b' });
  addGroupCompany(model, 'g-x', 'c-a');
  assert.throws(() => addGroupCompany(model, 'g-x', 'c-a'));

  addProject(model, { id: 'p-a1', companyId: 'c-a', code: 'project-1' });
  addProject(model, { id: 'p-b1', companyId: 'c-b', code: 'project-1' });
  assert.throws(() => addProject(model, { id: 'p-a2', companyId: 'c-a', code: 'project-1' }));
  assert.equal(model.projects.get('p-b1').companyId, 'c-b');
});

test('membership roles preserve company and project scope', () => {
  const model = createModel();
  addCompany(model, { id: 'c-a', code: 'company-a' });
  addCompany(model, { id: 'c-b', code: 'company-b' });
  addProject(model, { id: 'p-a1', companyId: 'c-a', code: 'project-1' });
  addProject(model, { id: 'p-b1', companyId: 'c-b', code: 'project-1' });
  model.users.set('u-1', { id: 'u-1' });
  addCompanyMembership(model, { id: 'm-a', userId: 'u-1', companyId: 'c-a', status: 'active' });
  addCompanyMembership(model, { id: 'm-b', userId: 'u-1', companyId: 'c-b', status: 'active' });
  model.roles.set('r-a', { id: 'r-a', scope: 'company', companyId: 'c-a', groupId: null, projectId: null, status: 'active' });
  model.roles.set('r-b', { id: 'r-b', scope: 'company', companyId: 'c-b', groupId: null, projectId: null, status: 'active' });
  model.roles.set('r-p-a', { id: 'r-p-a', scope: 'project', companyId: 'c-a', groupId: null, projectId: 'p-a1', status: 'active' });

  assignCompanyRole(model, 'm-a', 'r-a');
  assignCompanyRole(model, 'm-b', 'r-b');
  assignCompanyRole(model, 'm-a', 'r-p-a', 'p-a1');
  assert.throws(() => assignCompanyRole(model, 'm-a', 'r-b'));
  assert.throws(() => assignCompanyRole(model, 'm-a', 'r-p-a', 'p-b1'));
  assert.throws(() => assignCompanyRole(model, 'm-a', 'r-a'));
});

test('inactive memberships and disabled roles cannot become effective', () => {
  const model = createModel();
  addCompany(model, { id: 'c-a', code: 'company-a' });
  model.users.set('u-1', { id: 'u-1' });
  addCompanyMembership(model, { id: 'm-a', userId: 'u-1', companyId: 'c-a', status: statuses.inactiveMembership });
  model.roles.set('r-a', { id: 'r-a', scope: 'company', companyId: 'c-a', groupId: null, projectId: null, status: statuses.disabledRole });
  assert.equal(isActiveMembership(model.companyMemberships.get('m-a').status), false);
  assert.equal(isActiveRole(model.roles.get('r-a').status), false);
  assert.throws(() => assignCompanyRole(model, 'm-a', 'r-a'));
});

test('workspace consistency requires the correct identifiers for each scope', () => {
  assert.equal(isWorkspaceConsistent({ type: 'platform', groupId: null, companyId: null, membershipId: null, projectId: null }), true);
  assert.equal(isWorkspaceConsistent({ type: 'group', groupId: 'g-x', companyId: null, membershipId: null, projectId: null }), true);
  assert.equal(isWorkspaceConsistent({ type: 'company', groupId: null, companyId: 'c-a', membershipId: 'm-a', projectId: null }), true);
  assert.equal(isWorkspaceConsistent({ type: 'project', groupId: null, companyId: 'c-a', membershipId: 'm-a', projectId: 'p-a1' }), true);
  assert.equal(isWorkspaceConsistent({ type: 'company', groupId: 'g-x', companyId: 'c-a', membershipId: 'm-a', projectId: null }), false);
  assert.equal(isWorkspaceConsistent({ type: 'project', groupId: null, companyId: 'c-a', membershipId: null, projectId: 'p-a1' }), false);
});

test('migration declares the Phase 1-05B core tables and legacy compatibility', async () => {
  const mysqlSql = await readFile(new URL('../apps/api/migrations/mysql/0002_organization_membership.sql', import.meta.url), 'utf8');
  const d1Sql = await readFile(new URL('../apps/api/migrations/0002_organization_membership.sql', import.meta.url), 'utf8');
  for (const sql of [mysqlSql, d1Sql]) {
    for (const table of [
      'groups', 'companies', 'group_companies', 'user_company_memberships',
      'user_group_memberships', 'projects', 'membership_roles', 'group_membership_roles',
    ]) {
      assert.match(sql, new RegExp(`CREATE TABLE(?: IF NOT EXISTS)?[\\s\\S]*\\b${table}\\b`, 'i'));
    }
    assert.match(sql, /organization_id/i);
    assert.match(sql, /active_workspace_type/i);
  }
});
