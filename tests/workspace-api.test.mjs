import { execFileSync, spawn } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

const cwd = process.cwd();
const port = 8791;
const password = process.env.LOCAL_AUTH_PASSWORD;
if (!password) throw new Error('LOCAL_AUTH_PASSWORD is required for workspace integration tests.');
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

async function json(response) {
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

test('workspace list, default, switch, and authorization rules', async () => {
  const suffix = crypto.randomUUID().replaceAll('-', '');
  const groupId = `group_${suffix}`;
  const companyA = `company_a_${suffix}`;
  const companyB = `company_b_${suffix}`;
  const companyC = `company_c_${suffix}`;
  const membershipA = `membership_a_${suffix}`;
  const membershipB = `membership_b_${suffix}`;
  const membershipC = `membership_c_${suffix}`;
  const groupMembership = `group_membership_${suffix}`;
  const projectB = `project_b_${suffix}`;
  const projectOther = `project_other_${suffix}`;
  const q = [
    `DELETE FROM sessions;`,
    `INSERT INTO groups (id, code, name, status) VALUES (${sqlEscape(groupId)}, ${sqlEscape(`group-${suffix}`)}, '集团 X', 'active');`,
    `INSERT INTO companies (id, code, name, status, project_isolation_enabled) VALUES
      (${sqlEscape(companyA)}, ${sqlEscape(`company-a-${suffix}`)}, '公司 A', 'active', 0),
      (${sqlEscape(companyB)}, ${sqlEscape(`company-b-${suffix}`)}, '公司 B', 'active', 1),
      (${sqlEscape(companyC)}, ${sqlEscape(`company-c-${suffix}`)}, '公司 C', 'active', 0);`,
    `INSERT INTO group_companies (group_id, company_id) VALUES (${sqlEscape(groupId)}, ${sqlEscape(companyA)}), (${sqlEscape(groupId)}, ${sqlEscape(companyB)});`,
    `INSERT INTO user_company_memberships (id, user_id, company_id, status) VALUES
      (${sqlEscape(membershipA)}, 'user_dev_admin', ${sqlEscape(companyA)}, 'active'),
      (${sqlEscape(membershipB)}, 'user_dev_admin', ${sqlEscape(companyB)}, 'active'),
      (${sqlEscape(membershipC)}, 'user_dev_admin', ${sqlEscape(companyC)}, 'suspended');`,
    `INSERT INTO user_group_memberships (id, user_id, group_id, status) VALUES (${sqlEscape(groupMembership)}, 'user_dev_admin', ${sqlEscape(groupId)}, 'active');`,
    `INSERT INTO projects (id, company_id, code, name, status) VALUES
      (${sqlEscape(projectB)}, ${sqlEscape(companyB)}, ${sqlEscape(`project-b-${suffix}`)}, '项目 B', 'active'),
      (${sqlEscape(projectOther)}, ${sqlEscape(companyC)}, ${sqlEscape(`project-other-${suffix}`)}, '项目 Other', 'active');`,
  ].join('');

  runWrangler(['d1', 'migrations', 'apply', 'longdao-dev', '--local'], { stdio: 'ignore' });
  runWrangler(['d1', 'execute', 'longdao-dev', '--local', '--file', 'scripts/seed-auth.sql', '--yes'], { stdio: 'ignore' });
  execFileSync(process.execPath, ['scripts/create-local-auth-user.mjs'], { cwd, env: { ...process.env, LOCAL_AUTH_PASSWORD: password }, stdio: 'ignore' });
  execute(q);

  const { server, output } = await startServer();
  try {
    const login = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'dev_admin', password }),
    });
    assert.equal(login.status, 200);
    const cookie = cookieFrom(login);

    const list = await fetch(`http://127.0.0.1:${port}/api/auth/workspaces`, { headers: { cookie } });
    assert.equal(list.status, 200);
    const listBody = await json(list);
    const workspaces = listBody.data.workspaces;
    assert.deepEqual(workspaces.filter((w) => w.type === 'company').map((w) => w.id).sort(), [companyA, companyB]);
    assert.equal(workspaces.some((w) => w.id === companyC), false);
    assert.equal(workspaces.some((w) => w.type === 'group' && w.id === groupId), true);
    assert.equal(workspaces.some((w) => w.type === 'project' && w.id === projectB), true);
    assert.equal(workspaces.some((w) => w.id === projectOther), false);

    const defaultResponse = await fetch(`http://127.0.0.1:${port}/api/auth/workspace`, { headers: { cookie } });
    assert.equal(defaultResponse.status, 200);
    assert.equal((await json(defaultResponse)).data.workspace.id, companyA);

    const crossCompany = await fetch(`http://127.0.0.1:${port}/api/auth/workspace/switch`, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceType: 'company', workspaceId: companyC }),
    });
    assert.equal(crossCompany.status, 404);

    const platform = await fetch(`http://127.0.0.1:${port}/api/auth/workspace/switch`, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceType: 'platform', workspaceId: 'platform' }),
    });
    assert.equal(platform.status, 403);

    const badProject = await fetch(`http://127.0.0.1:${port}/api/auth/workspace/switch`, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceType: 'project', workspaceId: projectOther }),
    });
    assert.equal(badProject.status, 404);

    const switchB = await fetch(`http://127.0.0.1:${port}/api/auth/workspace/switch`, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceType: 'project', workspaceId: projectB }),
    });
    assert.equal(switchB.status, 200);
    assert.equal((await json(switchB)).data.workspace.id, projectB);

    const me = await fetch(`http://127.0.0.1:${port}/api/auth/me`, { headers: { cookie } });
    assert.equal(me.status, 200);
    assert.equal((await json(me)).data.activeWorkspace.id, projectB);

    execute(`UPDATE user_company_memberships SET status = 'suspended' WHERE id = ${sqlEscape(membershipB)};`);
    const invalidated = await fetch(`http://127.0.0.1:${port}/api/auth/workspace`, { headers: { cookie } });
    assert.equal(invalidated.status, 200);
    assert.equal((await json(invalidated)).data.workspace.id, companyA);

    const noSession = await fetch(`http://127.0.0.1:${port}/api/auth/workspaces`);
    assert.equal(noSession.status, 401);
  } catch (error) {
    throw new Error(`${error.message}\nServer output:\n${output()}`);
  } finally {
    server.kill();
    await new Promise((resolve) => server.once('exit', resolve));
    execute([
      `DELETE FROM sessions;`,
      `DELETE FROM projects WHERE id IN (${sqlEscape(projectB)}, ${sqlEscape(projectOther)});`,
      `DELETE FROM user_group_memberships WHERE id = ${sqlEscape(groupMembership)};`,
      `DELETE FROM user_company_memberships WHERE id IN (${sqlEscape(membershipA)}, ${sqlEscape(membershipB)}, ${sqlEscape(membershipC)});`,
      `DELETE FROM group_companies WHERE group_id = ${sqlEscape(groupId)};`,
      `DELETE FROM companies WHERE id IN (${sqlEscape(companyA)}, ${sqlEscape(companyB)}, ${sqlEscape(companyC)});`,
      `DELETE FROM groups WHERE id = ${sqlEscape(groupId)};`,
    ].join(''));
  }
});
