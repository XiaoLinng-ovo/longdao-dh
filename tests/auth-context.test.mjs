import { execFileSync, spawn } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

const cwd = process.cwd();
const port = 8792;
const password = process.env.LOCAL_AUTH_PASSWORD;
if (!password) throw new Error('LOCAL_AUTH_PASSWORD is required for AuthContext integration tests.');
const wrangler = join(cwd, 'node_modules', 'wrangler', 'bin', 'wrangler.js');

function runWrangler(args, options = {}) {
  return execFileSync(process.execPath, [wrangler, '--config', 'apps/api/wrangler.toml', ...args], { cwd, ...options });
}

function sqlEscape(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function execute(command) {
  runWrangler(['d1', 'execute', 'longdao-dev', '--local', '--command', command, '--yes'], { stdio: 'ignore' });
}

function cookieFrom(response) {
  const header = response.headers.get('set-cookie');
  assert.ok(header);
  return header.split(';', 1)[0];
}

async function readJson(response) {
  return response.json();
}

async function startServer() {
  const server = spawn(process.execPath, [wrangler, '--config', 'apps/api/wrangler.toml', 'dev', '--local', '--port', String(port)], {
    cwd,
    env: { ...process.env, NO_COLOR: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  server.stdout.on('data', (chunk) => { output += chunk.toString(); });
  server.stderr.on('data', (chunk) => { output += chunk.toString(); });
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (response.ok) return { server, output: () => output };
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  server.kill();
  throw new Error(`API server did not start. Output:\n${output}`);
}

test('AuthContext calculates workspace-scoped roles and permission unions', async () => {
  const suffix = crypto.randomUUID().replaceAll('-', '');
  const groupId = `ctx_group_${suffix}`;
  const companyA = `ctx_company_a_${suffix}`;
  const companyB = `ctx_company_b_${suffix}`;
  const projectA = `ctx_project_a_${suffix}`;
  const projectB = `ctx_project_b_${suffix}`;
  const membershipA = `ctx_membership_a_${suffix}`;
  const membershipB = `ctx_membership_b_${suffix}`;
  const groupMembership = `ctx_group_membership_${suffix}`;
  const companyRoleA1 = `ctx_role_a1_${suffix}`;
  const companyRoleA2 = `ctx_role_a2_${suffix}`;
  const companyRoleB = `ctx_role_b_${suffix}`;
  const groupRole = `ctx_role_group_${suffix}`;
  const projectRoleA = `ctx_role_project_a_${suffix}`;
  const projectRoleB = `ctx_role_project_b_${suffix}`;
  const roleIds = [companyRoleA1, companyRoleA2, companyRoleB, groupRole, projectRoleA, projectRoleB];

  const cleanup = [
    `DELETE FROM sessions;`,
    `DELETE FROM role_permissions WHERE role_id IN (${roleIds.map(sqlEscape).join(', ')});`,
    `DELETE FROM membership_roles WHERE membership_id IN (${sqlEscape(membershipA)}, ${sqlEscape(membershipB)});`,
    `DELETE FROM group_membership_roles WHERE group_membership_id = ${sqlEscape(groupMembership)};`,
    `DELETE FROM user_group_memberships WHERE id = ${sqlEscape(groupMembership)};`,
    `DELETE FROM user_company_memberships WHERE id IN (${sqlEscape(membershipA)}, ${sqlEscape(membershipB)});`,
    `DELETE FROM group_companies WHERE group_id = ${sqlEscape(groupId)};`,
    `DELETE FROM roles WHERE id IN (${roleIds.map(sqlEscape).join(', ')});`,
    `DELETE FROM projects WHERE id IN (${sqlEscape(projectA)}, ${sqlEscape(projectB)});`,
    `DELETE FROM companies WHERE id IN (${sqlEscape(companyA)}, ${sqlEscape(companyB)});`,
    `DELETE FROM groups WHERE id = ${sqlEscape(groupId)};`,
  ];

  runWrangler(['d1', 'migrations', 'apply', 'longdao-dev', '--local'], { stdio: 'ignore' });
  runWrangler(['d1', 'execute', 'longdao-dev', '--local', '--file', 'scripts/seed-auth.sql', '--yes'], { stdio: 'ignore' });
  execFileSync(process.execPath, ['scripts/create-local-auth-user.mjs'], {
    cwd,
    env: { ...process.env, LOCAL_AUTH_PASSWORD: password },
    stdio: 'ignore',
  });

  const q = [
    cleanup.join(''),
    `INSERT INTO groups (id, code, name, status) VALUES (${sqlEscape(groupId)}, ${sqlEscape(`ctx-group-${suffix}`)}, '上下文集团', 'active');`,
    `INSERT INTO companies (id, code, name, status, project_isolation_enabled) VALUES
      (${sqlEscape(companyA)}, ${sqlEscape(`ctx-company-a-${suffix}`)}, '上下文公司 A', 'active', 0),
      (${sqlEscape(companyB)}, ${sqlEscape(`ctx-company-b-${suffix}`)}, '上下文公司 B', 'active', 1);`,
    `INSERT INTO group_companies (group_id, company_id) VALUES (${sqlEscape(groupId)}, ${sqlEscape(companyA)}), (${sqlEscape(groupId)}, ${sqlEscape(companyB)});`,
    `INSERT INTO user_company_memberships (id, user_id, company_id, status) VALUES
      (${sqlEscape(membershipA)}, 'user_dev_admin', ${sqlEscape(companyA)}, 'active'),
      (${sqlEscape(membershipB)}, 'user_dev_admin', ${sqlEscape(companyB)}, 'active');`,
    `INSERT INTO user_group_memberships (id, user_id, group_id, status) VALUES
      (${sqlEscape(groupMembership)}, 'user_dev_admin', ${sqlEscape(groupId)}, 'active');`,
    `INSERT INTO projects (id, company_id, code, name, status) VALUES
      (${sqlEscape(projectA)}, ${sqlEscape(companyA)}, ${sqlEscape(`ctx-project-a-${suffix}`)}, '上下文项目 A', 'active'),
      (${sqlEscape(projectB)}, ${sqlEscape(companyB)}, ${sqlEscape(`ctx-project-b-${suffix}`)}, '上下文项目 B', 'active');`,
    `INSERT INTO roles (id, code, name, scope, status, is_system, company_id) VALUES
      (${sqlEscape(companyRoleA1)}, ${sqlEscape(`ctx_company_a_reader_${suffix}`)}, '公司 A 读取角色', 'company', 'active', 0, ${sqlEscape(companyA)}),
      (${sqlEscape(companyRoleA2)}, ${sqlEscape(`ctx_company_a_finance_${suffix}`)}, '公司 A 财务角色', 'company', 'active', 0, ${sqlEscape(companyA)}),
      (${sqlEscape(companyRoleB)}, ${sqlEscape(`ctx_company_b_operator_${suffix}`)}, '公司 B 运营角色', 'company', 'active', 0, ${sqlEscape(companyB)});`,
    `INSERT INTO roles (id, code, name, scope, status, is_system, group_id) VALUES
      (${sqlEscape(groupRole)}, ${sqlEscape(`ctx_group_reader_${suffix}`)}, '集团读取角色', 'group', 'active', 0, ${sqlEscape(groupId)});`,
    `INSERT INTO roles (id, code, name, scope, status, is_system, company_id, project_id) VALUES
      (${sqlEscape(projectRoleA)}, ${sqlEscape(`ctx_project_a_operator_${suffix}`)}, '项目 A 角色', 'project', 'active', 0, ${sqlEscape(companyA)}, ${sqlEscape(projectA)}),
      (${sqlEscape(projectRoleB)}, ${sqlEscape(`ctx_project_b_operator_${suffix}`)}, '项目 B 角色', 'project', 'active', 0, ${sqlEscape(companyB)}, ${sqlEscape(projectB)});`,
    `INSERT INTO role_permissions (role_id, permission_id) VALUES
      (${sqlEscape(companyRoleA1)}, 'perm_product_read'),
      (${sqlEscape(companyRoleA2)}, 'perm_finance_read'),
      (${sqlEscape(companyRoleB)}, 'perm_video_read'),
      (${sqlEscape(groupRole)}, 'perm_audit_read'),
      (${sqlEscape(projectRoleA)}, 'perm_campaign_create'),
      (${sqlEscape(projectRoleB)}, 'perm_product_select');`,
    `INSERT INTO membership_roles (id, membership_id, role_id, project_id) VALUES
      (${sqlEscape(`ctx_assignment_a1_${suffix}`)}, ${sqlEscape(membershipA)}, ${sqlEscape(companyRoleA1)}, NULL),
      (${sqlEscape(`ctx_assignment_a2_${suffix}`)}, ${sqlEscape(membershipA)}, ${sqlEscape(companyRoleA2)}, NULL),
      (${sqlEscape(`ctx_assignment_b_${suffix}`)}, ${sqlEscape(membershipB)}, ${sqlEscape(companyRoleB)}, NULL),
      (${sqlEscape(`ctx_assignment_pa_${suffix}`)}, ${sqlEscape(membershipA)}, ${sqlEscape(projectRoleA)}, ${sqlEscape(projectA)}),
      (${sqlEscape(`ctx_assignment_wrong_${suffix}`)}, ${sqlEscape(membershipA)}, ${sqlEscape(projectRoleB)}, ${sqlEscape(projectB)});`,
    `INSERT INTO group_membership_roles (group_membership_id, role_id) VALUES
      (${sqlEscape(groupMembership)}, ${sqlEscape(groupRole)});`,
  ].join('');
  execute(q);

  const { server, output } = await startServer();
  try {
    const login = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'dev_admin', password }),
    });
    assert.equal(login.status, 200);
    const cookie = cookieFrom(login);

    const contextAResponse = await fetch(`http://127.0.0.1:${port}/api/auth/context`, { headers: { cookie } });
    assert.equal(contextAResponse.status, 200);
    const contextA = (await readJson(contextAResponse)).data;
    assert.equal(contextA.activeWorkspace.type, 'company');
    assert.equal(contextA.activeWorkspace.id, companyA);
    assert.equal(contextA.membership.id, membershipA);
    assert.deepEqual(contextA.roles.map((role) => role.id).sort(), [companyRoleA1, companyRoleA2].sort());
    assert.deepEqual(contextA.permissions.map((permission) => permission.code).sort(), ['finance:read', 'product:read']);
    assert.equal(contextA.scope, 'company');

    const projectSwitch = await fetch(`http://127.0.0.1:${port}/api/auth/workspace/switch`, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceType: 'project', workspaceId: projectA }),
    });
    assert.equal(projectSwitch.status, 200);
    const projectContext = (await readJson(await fetch(`http://127.0.0.1:${port}/api/auth/context`, { headers: { cookie } }))).data;
    assert.equal(projectContext.activeWorkspace.id, projectA);
    assert.deepEqual(projectContext.roles.map((role) => role.id), [projectRoleA]);
    assert.deepEqual(projectContext.permissions.map((permission) => permission.code), ['campaign:create']);
    assert.equal(projectContext.permissions.some((permission) => permission.code === 'finance:read'), false);

    const groupSwitch = await fetch(`http://127.0.0.1:${port}/api/auth/workspace/switch`, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceType: 'group', workspaceId: groupId }),
    });
    assert.equal(groupSwitch.status, 200);
    const groupContext = (await readJson(await fetch(`http://127.0.0.1:${port}/api/auth/context`, { headers: { cookie } }))).data;
    assert.equal(groupContext.scope, 'group');
    assert.deepEqual(groupContext.roles.map((role) => role.id), [groupRole]);
    assert.deepEqual(groupContext.permissions.map((permission) => permission.code), ['audit:read']);

    const companyBSwitch = await fetch(`http://127.0.0.1:${port}/api/auth/workspace/switch`, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceType: 'company', workspaceId: companyB }),
    });
    assert.equal(companyBSwitch.status, 200);
    const contextB = (await readJson(await fetch(`http://127.0.0.1:${port}/api/auth/context`, { headers: { cookie } }))).data;
    assert.equal(contextB.activeWorkspace.id, companyB);
    assert.deepEqual(contextB.roles.map((role) => role.id), [companyRoleB]);
    assert.deepEqual(contextB.permissions.map((permission) => permission.code), ['video:read']);
    assert.equal(contextB.permissions.some((permission) => permission.code === 'finance:read'), false);
    assert.equal(contextB.roles.some((role) => role.id === companyRoleA1), false);

    execute(`UPDATE roles SET status = 'disabled' WHERE id = ${sqlEscape(companyRoleB)};`);
    const disabledRoleContext = (await readJson(await fetch(`http://127.0.0.1:${port}/api/auth/context`, { headers: { cookie } }))).data;
    assert.deepEqual(disabledRoleContext.roles, []);
    assert.deepEqual(disabledRoleContext.permissions, []);

    execute(`UPDATE user_company_memberships SET status = 'suspended' WHERE id = ${sqlEscape(membershipB)};`);
    const suspendedMembershipContext = (await readJson(await fetch(`http://127.0.0.1:${port}/api/auth/context`, { headers: { cookie } }))).data;
    assert.equal(suspendedMembershipContext.activeWorkspace.id, companyA);
    assert.equal(suspendedMembershipContext.activeWorkspace.type, 'company');
    assert.equal(suspendedMembershipContext.membership.id, membershipA);
    assert.equal(suspendedMembershipContext.roles.some((role) => role.id === companyRoleB), false);

    execute(`UPDATE user_company_memberships SET status = 'revoked' WHERE id = ${sqlEscape(membershipA)};`);
    execute(`UPDATE user_group_memberships SET status = 'suspended' WHERE id = ${sqlEscape(groupMembership)};`);
    const noMembershipContext = (await readJson(await fetch(`http://127.0.0.1:${port}/api/auth/context`, { headers: { cookie } }))).data;
    assert.equal(noMembershipContext.activeWorkspace, null);
    assert.equal(noMembershipContext.membership, null);
    assert.deepEqual(noMembershipContext.roles, []);
    assert.deepEqual(noMembershipContext.permissions, []);

    const unauthorized = await fetch(`http://127.0.0.1:${port}/api/auth/context`);
    assert.equal(unauthorized.status, 401);
  } catch (error) {
    throw new Error(`${error.message}\nServer output:\n${output()}`);
  } finally {
    server.kill();
    await new Promise((resolve) => server.once('exit', resolve));
    for (const statement of cleanup) execute(statement);
  }
});
