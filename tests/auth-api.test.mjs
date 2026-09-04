import { execFileSync, spawn } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

const cwd = process.cwd();
const port = 8790;
const password = process.env.LOCAL_AUTH_PASSWORD;
if (!password) throw new Error('LOCAL_AUTH_PASSWORD is required for auth integration tests.');
const wrangler = join(cwd, 'node_modules', 'wrangler', 'bin', 'wrangler.js');

function runWrangler(args, options = {}) {
  return execFileSync(process.execPath, [wrangler, '--config', 'apps/api/wrangler.toml', ...args], { cwd, ...options });
}

function parseD1Json(output) {
  const parsed = JSON.parse(output);
  return parsed[0].results;
}

function cookieFrom(response) {
  const header = response.headers.get('set-cookie');
  assert.ok(header, 'expected Set-Cookie header');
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

test('authentication lifecycle works against local D1', async () => {
  runWrangler(['d1', 'migrations', 'apply', 'longdao-dev', '--local'], { stdio: 'ignore' });
  runWrangler(['d1', 'execute', 'longdao-dev', '--local', '--file', 'scripts/seed-auth.sql', '--yes'], { stdio: 'ignore' });
  runWrangler(['d1', 'execute', 'longdao-dev', '--local', '--command', `DELETE FROM sessions; DELETE FROM user_roles WHERE user_id = 'user_dev_disabled'; DELETE FROM users WHERE id = 'user_dev_disabled';`, '--yes'], { stdio: 'ignore' });
  execFileSync(process.execPath, ['scripts/create-local-auth-user.mjs'], {
    cwd,
    env: { ...process.env, LOCAL_AUTH_PASSWORD: password },
    stdio: 'ignore',
  });
  runWrangler(['d1', 'execute', 'longdao-dev', '--local', '--command', `INSERT INTO users (id, organization_id, username, password_hash, display_name, status) SELECT 'user_dev_disabled', organization_id, 'dev_disabled', password_hash, '禁用用户', 'disabled' FROM users WHERE id = 'user_dev_admin';`, '--yes'], { stdio: 'ignore' });
  runWrangler(['d1', 'execute', 'longdao-dev', '--local', '--command', `INSERT OR IGNORE INTO user_roles (user_id, role_id, organization_id) SELECT 'user_dev_disabled', role_id, organization_id FROM user_roles WHERE user_id = 'user_dev_admin';`, '--yes'], { stdio: 'ignore' });

  const { server, output } = await startServer();
  try {
    const health = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(health.status, 200);
    assert.equal((await readJson(health)).data.database, 'connected');

    const before = parseD1Json(runWrangler(['d1', 'execute', 'longdao-dev', '--local', '--command', 'SELECT COUNT(*) AS count FROM sessions', '--json'], { encoding: 'utf8' }))[0].count;
    const badPassword = await fetch(`http://127.0.0.1:${port}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'dev_admin', password: 'wrong' }) });
    const missingUser = await fetch(`http://127.0.0.1:${port}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'not_exists', password: 'wrong' }) });
    assert.equal(badPassword.status, 401);
    assert.equal(missingUser.status, 401);
    assert.equal((await readJson(badPassword)).code, (await readJson(missingUser)).code);
    const after = parseD1Json(runWrangler(['d1', 'execute', 'longdao-dev', '--local', '--command', 'SELECT COUNT(*) AS count FROM sessions', '--json'], { encoding: 'utf8' }))[0].count;
    assert.equal(after, before);

    const disabled = await fetch(`http://127.0.0.1:${port}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'dev_disabled', password }) });
    assert.equal(disabled.status, 401);
    assert.equal((await readJson(disabled)).code, 'AUTH_INVALID_CREDENTIALS');

    const noSession = await fetch(`http://127.0.0.1:${port}/api/auth/me`);
    assert.equal(noSession.status, 401);

    const login = await fetch(`http://127.0.0.1:${port}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'dev_admin', password }) });
    assert.equal(login.status, 200);
    const loginBody = await readJson(login);
    const loginText = JSON.stringify(loginBody);
    assert.equal(loginBody.data.user.username, 'dev_admin');
    assert.doesNotMatch(loginText, /password_hash|session_hash|sessionToken|session_token/);
    const cookie = cookieFrom(login);
    const sessionToken = cookie.split('=', 2)[1];
    assert.ok(sessionToken.length > 30);
    assert.equal(loginText.includes(sessionToken), false);
    const cookieHeader = login.headers.get('set-cookie') ?? '';
    assert.match(cookieHeader, /HttpOnly/i);
    assert.match(cookieHeader, /SameSite=Lax/i);

    const countAfterLogin = parseD1Json(runWrangler(['d1', 'execute', 'longdao-dev', '--local', '--command', 'SELECT COUNT(*) AS count FROM sessions', '--json'], { encoding: 'utf8' }))[0].count;
    assert.equal(countAfterLogin, 1);

    const me = await fetch(`http://127.0.0.1:${port}/api/auth/me`, { headers: { cookie } });
    assert.equal(me.status, 200);
    const meBody = await readJson(me);
    assert.equal(meBody.data.user.displayName, '开发管理员');
    assert.doesNotMatch(JSON.stringify(meBody), /password_hash|session_hash|sessionToken|session_token/);

    const logout = await fetch(`http://127.0.0.1:${port}/api/auth/logout`, { method: 'POST', headers: { cookie } });
    assert.equal(logout.status, 200);
    assert.match(logout.headers.get('set-cookie') ?? '', /longdao_session=;/);
    const afterLogout = await fetch(`http://127.0.0.1:${port}/api/auth/me`, { headers: { cookie } });
    assert.equal(afterLogout.status, 401);

    const sessionRows = parseD1Json(runWrangler(['d1', 'execute', 'longdao-dev', '--local', '--command', 'SELECT revoked_at, session_hash FROM sessions', '--json'], { encoding: 'utf8' }));
    assert.equal(sessionRows.length, 1);
    assert.ok(sessionRows[0].revoked_at);
    assert.notEqual(sessionRows[0].session_hash, sessionToken);

    const idempotentLogout = await fetch(`http://127.0.0.1:${port}/api/auth/logout`, { method: 'POST' });
    assert.equal(idempotentLogout.status, 200);

    const loginAgain = await fetch(`http://127.0.0.1:${port}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'dev_admin', password }) });
    assert.equal(loginAgain.status, 200);
    const cookieAgain = cookieFrom(loginAgain);
    runWrangler(['d1', 'execute', 'longdao-dev', '--local', '--command', `UPDATE sessions SET expires_at = '2000-01-01T00:00:00.000Z' WHERE revoked_at IS NULL`, '--yes'], { stdio: 'ignore' });
    const expiredMe = await fetch(`http://127.0.0.1:${port}/api/auth/me`, { headers: { cookie: cookieAgain } });
    assert.equal(expiredMe.status, 401);
  } catch (error) {
    throw new Error(`${error.message}\nServer output:\n${output()}`);
  } finally {
    server.kill();
    await new Promise((resolve) => server.once('exit', resolve));
  }
});


