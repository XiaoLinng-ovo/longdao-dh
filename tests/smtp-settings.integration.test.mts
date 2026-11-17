import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.js';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.js';
import { createSession } from '../apps/server/src/infrastructure/session.js';
import { getPlatformSmtpConfig } from '../apps/server/src/modules/settings/smtp.js';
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
  const keys = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'SMTP_FROM_NAME', 'SMTP_REPLY_TO', 'REDIS_URL', 'BILLING_REQUIRE_ACCOUNT'] as const;
  const previous = new Map(keys.map(key => [key, process.env[key]]));
  const sink = await smtpSink();
  delete process.env.REDIS_URL;
  process.env.BILLING_REQUIRE_ACCOUNT = 'false';
  Object.assign(process.env, { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(sink.port), SMTP_SECURE: 'false', SMTP_USER: 'sender@example.com', SMTP_PASS: 'environment-secret-123', SMTP_FROM: 'sender@example.com', SMTP_FROM_NAME: 'Environment sender', SMTP_REPLY_TO: 'reply@example.com' });
  const app = buildApp();
  app.log.level = 'error';
  async function fixture(role: string) {
    const id = randomUUID(), workspaceId = randomUUID(), organizationId = randomUUID();
    await withTransaction(async client => {
      await client.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'SMTP test']);
      await client.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspaceId, organizationId, 'SMTP test']);
      await client.query('INSERT INTO users(id,email,display_name,password_hash) VALUES($1,$2,$3,$4)', [id, id + '@smtp.test', 'SMTP test', 'unused']);
      await client.query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)', [id, workspaceId, role]);
    });
    return (await createSession(id, workspaceId)).token;
  }
  try {
    const admin = await fixture('platform_admin'), member = await fixture('brand_operator');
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
    await t.test('imports the environment secret when the first save leaves password blank', async () => {
      const before = await call(admin, 'GET');
      assert.equal(before.source, 'environment');
      assert.deepEqual(before.password, { configured: true, masked: '********' });
      const saved = await call(admin, 'PUT', '', input);
      assert.equal(saved.source, 'settings');
      assert.equal(saved.senderName, input.senderName);
      assert.equal((await getPlatformSmtpConfig()).password, 'environment-secret-123');
      assert.ok(!JSON.stringify(saved).includes('environment-secret-123'));
      const row = (await query('SELECT password_ciphertext FROM platform_smtp_settings'))!.rows[0];
      assert.ok(row.password_ciphertext);
      assert.notEqual(row.password_ciphertext, 'environment-secret-123');
      const log = (await query("SELECT resource_id FROM audit_logs WHERE action='settings.smtp.update'"))!.rows;
      assert.equal(log.length, 1);
      assert.equal(log[0].resource_id, null);
    });
    await t.test('does not overwrite existing text fields or encrypted password with whitespace', async () => {
      await call(admin, 'PUT', '', { ...input, password: 'replacement-secret-456' });
      const saved = await call(admin, 'PUT', '', { ...input, host: ' ', username: '', sender: '', senderName: ' ', replyTo: '', password: '   ' });
      assert.equal(saved.host, input.host);
      assert.equal(saved.username, input.username);
      assert.equal(saved.sender, input.sender);
      assert.equal(saved.senderName, input.senderName);
      assert.equal(saved.replyTo, input.replyTo);
      assert.deepEqual(saved.password, { configured: true, masked: '********' });
      assert.equal((await getPlatformSmtpConfig()).password, 'replacement-secret-456');
    });
    await t.test('verifies a connection without sending a message', async () => {
      const before = sink.messages.length;
      assert.equal((await call(admin, 'POST', '/verify', {})).ok, true);
      assert.equal(sink.messages.length, before);
    });
    await t.test('sends a message with the persisted sender name and reply-to', async () => {
      await call(admin, 'POST', '/test', { to: 'test@example.com' });
      assert.equal(sink.messages.length, 1);
      assert.match(sink.messages[0], /From: Longdao sender <sender@example.com>/);
      assert.match(sink.messages[0], /Reply-To: reply@example.com/);
      assert.match(sink.messages[0], /To: test@example.com/);
    });
    await t.test('rejects invalid recipients and reports connection failures', async () => {
      await call(admin, 'POST', '/test', { to: 'invalid' }, 400);
      await sink.close();
      await call(admin, 'POST', '/verify', {}, 503);
      await call(admin, 'POST', '/test', { to: 'test@example.com' }, 503);
    });
  } finally {
    await app.close();
    if (sink) await sink.close();
    for (const key of keys) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await dispose();
  }
});
