import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.js';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.js';
import { createSession } from '../apps/server/src/infrastructure/session.js';
import { getPlatformSmtpConfig, getPlatformSmtpStatus } from '../apps/server/src/modules/settings/smtp.js';
import { inspectAccountLifecycleMail } from '../scripts/account-lifecycle-release-check.mts';
import { useTestEmailVerificationSecret } from './registration-email-verification-test-helper.mts';
import { billingTestDatabase } from './billing-test-database.mts';

async function smtpSink() {
  const messages: string[] = [];
  const sockets = new Set<Socket>();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.setEncoding('utf8');
    socket.write('220 localhost ESMTP test\r\n');
    let buffer = '', body = '', data = false;
    socket.on('data', chunk => {
      buffer += chunk;
      let end: number;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end).replace(/\r$/, '');
        buffer = buffer.slice(end + 1);
        if (data) {
          if (line === '.') { messages.push(body); body = ''; data = false; socket.write('250 queued\r\n'); }
          else body += line + '\r\n';
        } else if (line.startsWith('EHLO')) socket.write('250-localhost\r\n250 AUTH PLAIN\r\n');
        else if (line.startsWith('AUTH')) socket.write('235 authenticated\r\n');
        else if (line === 'DATA') { data = true; socket.write('354 continue\r\n'); }
        else if (line === 'QUIT') socket.end('221 bye\r\n');
        else socket.write('250 ok\r\n');
      }
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return { messages, port: (server.address() as AddressInfo).port, async close() {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
  } };
}

test('SMTP administration persists protected settings and verifies real SMTP delivery', { skip: !process.env.DATABASE_URL, timeout: 120000 }, async t => {
  const dispose = await billingTestDatabase();
  const restoreSecret = useTestEmailVerificationSecret();
  const keys = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'SMTP_FROM_NAME', 'SMTP_REPLY_TO', 'REDIS_URL', 'BILLING_REQUIRE_ACCOUNT'] as const;
  const previous = new Map(keys.map(key => [key, process.env[key]]));
  const sink = await smtpSink();
  const environmentPassword = randomUUID(), replacementPassword = randomUUID();
  delete process.env.REDIS_URL;
  process.env.BILLING_REQUIRE_ACCOUNT = 'false';
  Object.assign(process.env, { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(sink.port), SMTP_SECURE: 'false', SMTP_USER: 'sender@example.com', SMTP_PASS: environmentPassword, SMTP_FROM: 'sender@example.com', SMTP_FROM_NAME: 'Environment sender', SMTP_REPLY_TO: 'reply@example.com' });
  const app = buildApp();
  app.log.level = 'error';
  async function fixture(role: string, accountOnly = false) {
    const id = randomUUID(), workspaceId = randomUUID(), organizationId = randomUUID();
    await withTransaction(async client => {
      await client.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'SMTP test']);
      await client.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspaceId, organizationId, 'SMTP test']);
      await client.query('INSERT INTO users(id,email,display_name,password_hash) VALUES($1,$2,$3,$4)', [id, id + '@smtp.test', 'SMTP test', 'unused']);
      if (!accountOnly) await client.query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)', [id, workspaceId, role]);
      if (role === 'platform_admin') await client.query('INSERT INTO platform_administrators(user_id) VALUES($1)', [id]);
    });
    return (await createSession(id, accountOnly ? null : workspaceId)).token;
  }
  try {
    const admin = await fixture('platform_admin'), member = await fixture('brand_operator');
    const accountOnly = await fixture('platform_admin', true);
    async function call(token: string | null, method: 'GET' | 'PUT' | 'POST', path = '', payload?: unknown, expected = 200) {
      const result = await app.inject({ method, url: '/api/v1/settings/smtp' + path, headers: token ? { authorization: 'Bearer ' + token } : {}, ...(payload === undefined ? {} : { payload }) });
      assert.equal(result.statusCode, expected, result.body);
      return result.json().data;
    }
    const input = { host: '127.0.0.1', port: sink.port, secure: false, username: 'sender@example.com', sender: 'sender@example.com', senderName: 'Longdao sender', replyTo: 'reply@example.com', password: '' };
    await t.test('restricts read, save, verify and send to administrators', async () => {
      for (const token of [null, member]) {
        const status = token ? 403 : 401;
        await call(token, 'GET', '', undefined, status);
        await call(token, 'PUT', '', input, status);
        await call(token, 'POST', '/verify', {}, status);
        await call(token, 'POST', '/test', { to: 'test@example.com' }, status);
      }
    });
    await t.test('platform administrators can maintain global SMTP without a tenant membership', async () => {
      const status = await call(accountOnly, 'GET');
      assert.equal(status.source, 'environment');
    });
    await t.test('imports the environment secret when the first save leaves password blank', async () => {
      const before = await call(admin, 'GET');
      assert.equal(before.source, 'environment');
      assert.deepEqual(before.password, { configured: true, masked: '********' });
      const saved = await call(admin, 'PUT', '', input);
      assert.equal(saved.source, 'settings');
      assert.equal(saved.senderName, input.senderName);
      assert.equal((await getPlatformSmtpConfig()).password, environmentPassword);
      assert.ok(!JSON.stringify(saved).includes(environmentPassword));
      const row = (await query('SELECT password_ciphertext FROM platform_smtp_settings'))!.rows[0];
      assert.ok(row.password_ciphertext);
      assert.notEqual(row.password_ciphertext, environmentPassword);
      const log = (await query("SELECT resource_id FROM audit_logs WHERE action='settings.smtp.update'"))!.rows;
      assert.equal(log.length, 1);
      assert.equal(log[0].resource_id, null);
    });
    await t.test('does not overwrite existing text fields or encrypted password with whitespace', async () => {
      await call(admin, 'PUT', '', { ...input, password: replacementPassword });
      const saved = await call(admin, 'PUT', '', { ...input, host: ' ', username: '', sender: '', senderName: ' ', replyTo: '', password: '   ' });
      assert.equal(saved.host, input.host);
      assert.equal(saved.username, input.username);
      assert.equal(saved.sender, input.sender);
      assert.equal(saved.senderName, input.senderName);
      assert.equal(saved.replyTo, input.replyTo);
      assert.deepEqual(saved.password, { configured: true, masked: '********' });
      assert.equal((await getPlatformSmtpConfig()).password, replacementPassword);
    });
    await t.test('read-only preflight recognizes saved SMTP with all environment SMTP values absent', async () => {
      for (const key of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'SMTP_FROM_NAME', 'SMTP_REPLY_TO']) delete process.env[key];
      const report = await inspectAccountLifecycleMail();
      assert.equal(report.smtp.source, 'settings');
      assert.equal(report.smtp.configuration.complete, true);
      assert.equal(report.status, 'configuration-check-passed');
      assert.equal(report.connectionTestPerformed, false);
      assert.equal(report.deliveryTestPerformed, false);
      assert.equal(report.smtp.checks.connection, null);
      assert.equal(report.smtp.checks.testEmail, null);
      assert.ok(!JSON.stringify(report).includes('replacement-secret-456'));
      assert.ok(!JSON.stringify(report).includes('sender@example.com'));
    });
    await t.test('verifies a connection without sending a message', async () => {
      const before = sink.messages.length;
      assert.equal((await call(admin, 'POST', '/verify', {})).ok, true);
      assert.equal(sink.messages.length, before);
      const status = await call(admin, 'GET');
      assert.equal(status.checks.connection.status, 'passed');
      assert.ok(status.checks.connection.checkedAt);
      assert.equal(status.checks.testEmail, null);
    });
    await t.test('sends a message with the persisted sender name and reply-to', async () => {
      await call(admin, 'POST', '/test', { to: 'test@example.com' });
      assert.equal(sink.messages.length, 1);
      assert.match(sink.messages[0], /From: Longdao sender <sender@example.com>/);
      assert.match(sink.messages[0], /Reply-To: reply@example.com/);
      assert.match(sink.messages[0], /To: test@example.com/);
      assert.equal((await call(admin, 'GET')).checks.testEmail.status, 'passed');
      const diagnostics = JSON.stringify((await query('SELECT * FROM platform_smtp_diagnostics'))!.rows);
      assert.ok(!diagnostics.includes('test@example.com'));
      assert.ok(!diagnostics.includes('replacement-secret-456'));
    });
    await t.test('saving a new configuration invalidates tests even if the SMTP credentials are unchanged', async () => {
      const saved = await call(admin, 'PUT', '', { ...input, senderName: 'Updated sender' });
      assert.equal(saved.configuration.complete, true);
      assert.equal(saved.checks.connection, null);
      assert.equal(saved.checks.testEmail, null);
    });
    await t.test('account-only administrators can save, verify and send without a tenant subscription', async () => {
      await call(accountOnly, 'PUT', '', { ...input, senderName: 'Independent administrator' });
      assert.equal((await call(accountOnly, 'POST', '/verify', {})).ok, true);
      assert.equal((await call(accountOnly, 'POST', '/test', { to: 'test@example.com' })).ok, true);
      const audits = (await query("SELECT workspace_id FROM audit_logs WHERE action='settings.smtp.update' ORDER BY created_at DESC LIMIT 1"))!.rows;
      assert.equal(audits[0].workspace_id, null);
    });
    await t.test('rejects invalid recipients and reports connection failures', async () => {
      await call(admin, 'POST', '/test', { to: 'invalid' }, 400);
      await sink.close();
      await call(admin, 'POST', '/verify', {}, 503);
      await call(admin, 'POST', '/test', { to: 'test@example.com' }, 503);
      const status = await call(admin, 'GET');
      assert.equal(status.checks.connection.status, 'failed');
      assert.equal(status.checks.testEmail.status, 'failed');
      assert.equal(status.checks.connection.errorCode, 'SMTP_VERIFY_FAILED');
      assert.equal(status.checks.testEmail.errorCode, 'SMTP_TEST_FAILED');
    });
    await t.test('unreadable stored credentials are reported without leaking ciphertext or transport details', async () => {
      const original = (await query('SELECT password_ciphertext FROM platform_smtp_settings'))!.rows[0].password_ciphertext;
      await query("UPDATE platform_smtp_settings SET password_ciphertext='invalid-ciphertext'");
      const status = await getPlatformSmtpStatus();
      assert.equal(status.configuration.complete, false);
      assert.equal(status.configuration.passwordReadable, false);
      assert.deepEqual(status.configuration.issues, ['SMTP_PASSWORD_UNREADABLE']);
      assert.equal(status.checks.connection, null);
      const response = await app.inject({ method: 'POST', url: '/api/v1/settings/smtp/verify', headers: { authorization: 'Bearer ' + admin }, payload: {} });
      assert.equal(response.statusCode, 503);
      assert.ok(!response.body.includes('ciphertext'));
      assert.ok(!response.body.includes('authenticate data'));
      await query('UPDATE platform_smtp_settings SET password_ciphertext=$1', [original]);
    });
    await t.test('a missing diagnostics migration is distinct from missing SMTP and never sends mail', async () => {
      await query('DROP TABLE platform_smtp_diagnostics');
      const report = await inspectAccountLifecycleMail();
      assert.equal(report.smtp.configuration.complete, true);
      assert.deepEqual(report.blockers, ['SMTP_DIAGNOSTICS_MIGRATION_REQUIRED']);
      const before = sink.messages.length;
      await call(admin, 'POST', '/test', { to: 'test@example.com' }, 503);
      assert.equal(sink.messages.length, before);
    });
  } finally {
    await app.close();
    restoreSecret();
    if (sink) await sink.close();
    for (const key of keys) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await dispose();
  }
});
