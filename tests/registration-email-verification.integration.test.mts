import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.js';
import { query } from '../apps/server/src/infrastructure/postgres.js';
import { billingTestDatabase } from './billing-test-database.mts';
import { createRegistrationVerificationCode } from './registration-email-verification-test-helper.mts';

type SmtpMessage = { raw: string };

async function startSmtpSink() {
  const messages: SmtpMessage[] = [];
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.setEncoding('utf8');
    socket.on('close', () => sockets.delete(socket));
    socket.write('220 localhost ESMTP test-sink\r\n');

    let buffer = '';
    let dataMode = false;
    let message = '';
    const processLine = (line: string) => {
      if (dataMode) {
        if (line === '.') {
          messages.push({ raw: message });
          message = '';
          dataMode = false;
          socket.write('250 2.0.0 queued\r\n');
        } else {
          message += `${line}\r\n`;
        }
        return;
      }

      const command = line.toUpperCase();
      if (command.startsWith('EHLO')) {
        socket.write('250-localhost\r\n250-PIPELINING\r\n250-8BITMIME\r\n250 SIZE 10485760\r\n');
      } else if (command.startsWith('HELO')) {
        socket.write('250 localhost\r\n');
      } else if (command.startsWith('MAIL FROM:') || command.startsWith('RCPT TO:') || command === 'RSET' || command === 'NOOP') {
        socket.write('250 2.1.0 ok\r\n');
      } else if (command === 'DATA') {
        dataMode = true;
        socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
      } else if (command === 'QUIT') {
        socket.end('221 2.0.0 bye\r\n');
      } else {
        socket.write('250 2.0.0 ok\r\n');
      }
    };

    socket.on('data', (chunk: string) => {
      buffer += chunk;
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        processLine(line);
        newline = buffer.indexOf('\n');
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  return {
    port: (server.address() as AddressInfo).port,
    messages,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function registrationCodeFromMessage(message: SmtpMessage) {
  let readingHeaders = true;
  const bodyLines: string[] = [];
  for (const line of message.raw.replace(/\r\n/g, '\n').split('\n')) {
    if (line.startsWith('--')) {
      readingHeaders = true;
      continue;
    }
    if (readingHeaders) {
      if (line === '') readingHeaders = false;
      continue;
    }
    bodyLines.push(line);
  }

  const body = bodyLines.join('\n').replace(/=\n/g, '');
  const match = body.match(/(?:^|[^0-9])([0-9]{6})(?![0-9])/m);
  assert.ok(match, `SMTP message did not contain a six-digit code:\n${message.raw}`);
  return match[1];
}

function invitationHash(code: string) {
  return createHash('sha256').update(code).digest('hex');
}

test('registration requires an emailed verification code and honors invitation policy', {
  skip: !process.env.DATABASE_URL,
  timeout: 120000,
}, async (t) => {
  const dispose = await billingTestDatabase();
  const managedEnvironment = [
    'SMTP_HOST',
    'SMTP_PORT',
    'SMTP_SECURE',
    'SMTP_USER',
    'SMTP_PASS',
    'SMTP_FROM',
    'SMTP_REPLY_TO',
    'EMAIL_VERIFICATION_SECRET',
    'EMAIL_VERIFICATION_PREVIOUS_SECRET',
    'EMAIL_VERIFICATION_PREVIOUS_SECRET_UNTIL',
    'EMAIL_CODE_TTL_SECONDS',
    'EMAIL_CODE_RESEND_SECONDS',
    'EMAIL_CODE_MAX_ATTEMPTS',
    'EMAIL_CODE_IP_WINDOW_SECONDS',
    'EMAIL_CODE_IP_LIMIT',
    'BILLING_INVITE_ONLY',
  ] as const;
  const previousEnvironment = new Map(managedEnvironment.map((key) => [key, process.env[key]]));
  const sink = await startSmtpSink();
  const app = buildApp();
  app.log.level = 'silent';

  const restoreEnvironment = () => {
    for (const key of managedEnvironment) {
      const previous = previousEnvironment.get(key);
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
  };
  const configureSmtp = () => {
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = String(sink.port);
    process.env.SMTP_SECURE = 'false';
    process.env.SMTP_FROM = 'no-reply@longdao.test';
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
    delete process.env.SMTP_REPLY_TO;
  };
  const clearSmtp = () => {
    for (const key of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'SMTP_REPLY_TO']) {
      delete process.env[key];
    }
  };
  const inject = async (
    method: 'POST',
    url: string,
    payload: Record<string, unknown>,
    remoteAddress = '127.0.0.1',
    headers: Record<string, string> = {},
  ) => app.inject({ method, url, payload, remoteAddress, headers });
  const email = (name: string) => `${name}.${randomUUID()}@registration.test`;
  const registrationPayload = (address: string, code: string, invitationCode?: string) => ({
    email: address,
    password: 'registration-password',
    verificationCode: code,
    ...(invitationCode ? { invitationCode } : {}),
  });

  try {
    process.env.EMAIL_VERIFICATION_SECRET = 'registration-integration-test-secret';
    process.env.EMAIL_CODE_TTL_SECONDS = '600';
    process.env.EMAIL_CODE_RESEND_SECONDS = '10';
    process.env.EMAIL_CODE_MAX_ATTEMPTS = '5';
    process.env.EMAIL_CODE_IP_WINDOW_SECONDS = '3600';
    process.env.EMAIL_CODE_IP_LIMIT = '1000';
    process.env.BILLING_INVITE_ONLY = 'false';
    clearSmtp();

    await t.test('rejects code delivery when SMTP is not configured', async () => {
      const response = await inject('POST', '/api/auth/register/email-code', { email: email('unconfigured') });
      assert.equal(response.statusCode, 503, response.body);
      assert.equal(response.json().error.code, 'EMAIL_SERVICE_NOT_CONFIGURED');
    });

    configureSmtp();

    await t.test('rejects registration without a previously issued code', async () => {
      const address = email('missing');
      const response = await inject('POST', '/api/auth/register', registrationPayload(address, '123456'));
      assert.equal(response.statusCode, 400, response.body);
      assert.equal(response.json().error.code, 'EMAIL_VERIFICATION_REQUIRED');
    });

    await t.test('persists invalid attempts and consumes a valid code exactly once', async () => {
      const address = email('attempts');
      await createRegistrationVerificationCode(address, { code: '123456' });

      const wrong = await inject('POST', '/api/auth/register', registrationPayload(address, '000000'));
      assert.equal(wrong.statusCode, 400, wrong.body);
      assert.equal(wrong.json().error.code, 'INVALID_EMAIL_VERIFICATION_CODE');
      assert.match(wrong.json().error.message, /还可尝试 4 次/);

      const saved = await query<{ attempts: number; consumedAt: Date | null }>(
        `SELECT attempts, consumed_at AS "consumedAt"
           FROM registration_email_verification_codes
          WHERE email = $1
          ORDER BY created_at DESC
          LIMIT 1`,
        [address],
      );
      assert.equal(saved!.rows[0].attempts, 1);
      assert.equal(saved!.rows[0].consumedAt, null);

      const payload = registrationPayload(address, '123456');
      const registered = await inject('POST', '/api/auth/register', payload);
      assert.equal(registered.statusCode, 200, registered.body);
      const consumed = await query<{ consumedAt: Date | null }>(
        `SELECT consumed_at AS "consumedAt"
           FROM registration_email_verification_codes
          WHERE email = $1
          ORDER BY created_at DESC
          LIMIT 1`,
        [address],
      );
      assert.ok(consumed!.rows[0].consumedAt);

      const replay = await inject('POST', '/api/auth/register', payload);
      assert.equal(replay.statusCode, 409, replay.body);
      assert.equal(replay.json().error.code, 'EMAIL_ALREADY_EXISTS');
    });

    await t.test('rejects expired codes and codes that exhausted their attempts', async () => {
      const expiredAddress = email('expired');
      await createRegistrationVerificationCode(expiredAddress, { code: '234567', expiresInSeconds: -1 });
      const expired = await inject('POST', '/api/auth/register', registrationPayload(expiredAddress, '234567'));
      assert.equal(expired.statusCode, 400, expired.body);
      assert.equal(expired.json().error.code, 'EMAIL_VERIFICATION_CODE_EXPIRED');

      const exhaustedAddress = email('exhausted');
      await createRegistrationVerificationCode(exhaustedAddress, { code: '345678', attempts: 5 });
      const exhausted = await inject('POST', '/api/auth/register', registrationPayload(exhaustedAddress, '345678'));
      assert.equal(exhausted.statusCode, 429, exhausted.body);
      assert.equal(exhausted.json().error.code, 'EMAIL_VERIFICATION_TOO_MANY_ATTEMPTS');
    });

    await t.test('creates only one account for concurrent submissions of the same code', async () => {
      const address = email('concurrent');
      await createRegistrationVerificationCode(address, { code: '456789' });
      const payload = registrationPayload(address, '456789');
      const responses = await Promise.all([
        inject('POST', '/api/auth/register', payload),
        inject('POST', '/api/auth/register', payload),
      ]);
      const statuses = responses.map((response) => response.statusCode).sort();
      assert.equal(statuses.filter((status) => status === 200).length, 1);
      assert.ok(statuses.every((status) => status === 200 || status === 400 || status === 409));
      const users = await query<{ count: number }>('SELECT count(*)::int AS count FROM users WHERE lower(email) = lower($1)', [address]);
      assert.equal(users!.rows[0].count, 1);
    });

    await t.test('sends a six-digit code through SMTP and stores only its HMAC digest', async () => {
      const address = email('smtp');
      const response = await inject('POST', '/api/auth/register/email-code', { email: address });
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(response.json().data.sent, true);
      const message = sink.messages.at(-1);
      assert.ok(message);
      const code = registrationCodeFromMessage(message);
      assert.match(code, /^[0-9]{6}$/);

      const saved = await query<{ codeHash: string }>(
        `SELECT code_hash AS "codeHash"
           FROM registration_email_verification_codes
          WHERE email = $1
          ORDER BY created_at DESC
          LIMIT 1`,
        [address],
      );
      assert.notEqual(saved!.rows[0].codeHash, code);
      assert.equal(saved!.rows[0].codeHash.length, 64);

      const registered = await inject('POST', '/api/auth/register', registrationPayload(address, code));
      assert.equal(registered.statusCode, 200, registered.body);
    });

    await t.test('rate-limits code delivery by trusted proxy client IP', async () => {
      process.env.EMAIL_CODE_IP_LIMIT = '1';
      const remoteAddress = '127.0.0.1';
      const clientAddress = '203.0.113.201';
      const forwardedHeaders = { 'cf-connecting-ip': clientAddress };
      const firstAddress = email('ip-first');
      const first = await inject('POST', '/api/auth/register/email-code', { email: firstAddress }, remoteAddress, forwardedHeaders);
      assert.equal(first.statusCode, 200, first.body);
      const second = await inject('POST', '/api/auth/register/email-code', { email: email('ip-second') }, remoteAddress, forwardedHeaders);
      assert.equal(second.statusCode, 429, second.body);
      assert.equal(second.json().error.code, 'EMAIL_CODE_RATE_LIMITED');
      assert.ok(Number(second.headers['retry-after']) > 0);

      const saved = await query<{ requestIp: string }>(
        `SELECT request_ip AS "requestIp"
           FROM registration_email_verification_codes
          WHERE email = $1
          ORDER BY created_at DESC
          LIMIT 1`,
        [firstAddress],
      );
      assert.equal(saved!.rows[0].requestIp, clientAddress);

      const untrusted = await inject(
        'POST',
        '/api/auth/register/email-code',
        { email: email('ip-untrusted') },
        '198.51.100.7',
        forwardedHeaders,
      );
      assert.equal(untrusted.statusCode, 200, untrusted.body);
      process.env.EMAIL_CODE_IP_LIMIT = '1000';
    });

    await t.test('keeps public signup open and honors optional legacy invitation binding', async () => {
      process.env.BILLING_INVITE_ONLY = 'true';
      const creatorId = randomUUID();
      await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [creatorId, email('invite-creator'), 'Invite creator']);
      const createInvitation = async (address: string, code: string) => {
        const id = randomUUID();
        await query(
          `INSERT INTO billing_invitations(id,email,token_hash,created_by,expires_at)
           VALUES($1,$2,$3,$4,now()+interval '1 hour')`,
          [id, address, invitationHash(code), creatorId],
        );
        return id;
      };

      const missingAddress = email('invite-missing');
      const missing = await inject('POST', '/api/auth/register/email-code', { email: missingAddress });
      assert.equal(missing.statusCode, 200, missing.body);

      const invalidAddress = email('invite-invalid');
      const invalid = await inject('POST', '/api/auth/register/email-code', { email: invalidAddress, invitationCode: 'NOT-VALID' });
      assert.equal(invalid.statusCode, 400, invalid.body);
      assert.equal(invalid.json().error.code, 'INVALID_REGISTRATION_INVITATION');

      const address = email('invite-bound');
      const firstInvitationCode = 'INVITE-FIRST';
      const secondInvitationCode = 'INVITE-SECOND';
      const firstInvitationId = await createInvitation(address, firstInvitationCode);
      const secondInvitationId = await createInvitation(address, secondInvitationCode);
      const issued = await inject('POST', '/api/auth/register/email-code', { email: address, invitationCode: firstInvitationCode });
      assert.equal(issued.statusCode, 200, issued.body);
      const issuedCode = registrationCodeFromMessage(sink.messages.at(-1)!);

      const mismatched = await inject(
        'POST',
        '/api/auth/register',
        registrationPayload(address, issuedCode, secondInvitationCode),
      );
      assert.equal(mismatched.statusCode, 400, mismatched.body);
      assert.equal(mismatched.json().error.code, 'INVALID_REGISTRATION_INVITATION');

      await query(
        `UPDATE registration_email_verification_codes
            SET sent_at = now() - interval '11 seconds'
          WHERE email = $1`,
        [address],
      );

      const reissued = await inject('POST', '/api/auth/register/email-code', { email: address, invitationCode: secondInvitationCode });
      assert.equal(reissued.statusCode, 200, reissued.body);
      const reissuedCode = registrationCodeFromMessage(sink.messages.at(-1)!);
      const registered = await inject(
        'POST',
        '/api/auth/register',
        registrationPayload(address, reissuedCode, secondInvitationCode),
      );
      assert.equal(registered.statusCode, 200, registered.body);

      const invitations = await query<{ id: string; usedAt: Date | null }>(
        'SELECT id, used_at AS "usedAt" FROM billing_invitations WHERE id = ANY($1::uuid[]) ORDER BY id',
        [[firstInvitationId, secondInvitationId]],
      );
      const byId = new Map(invitations!.rows.map((row) => [row.id, row.usedAt]));
      assert.equal(byId.get(firstInvitationId), null);
      assert.ok(byId.get(secondInvitationId));

      const reusedAddress = email('invite-reused');
      const reused = await inject('POST', '/api/auth/register/email-code', {
        email: reusedAddress,
        invitationCode: secondInvitationCode,
      });
      assert.equal(reused.statusCode, 400, reused.body);
      assert.equal(reused.json().error.code, 'INVALID_REGISTRATION_INVITATION');
    });
    await t.test('an already issued code survives an explicit bounded key rotation and is still one-use', async () => {
      const oldKey = process.env.EMAIL_VERIFICATION_SECRET!;
      const address = email('key-rotation');
      const code = await createRegistrationVerificationCode(address);
      process.env.EMAIL_VERIFICATION_SECRET = 'new-dedicated-registration-rotation-test-secret';
      process.env.EMAIL_VERIFICATION_PREVIOUS_SECRET = oldKey;
      process.env.EMAIL_VERIFICATION_PREVIOUS_SECRET_UNTIL = new Date(Date.now() + 3_600_000).toISOString();
      try {
        const response = await inject('POST', '/api/auth/register', registrationPayload(address, code));
        assert.equal(response.statusCode, 200, response.body);
        const saved = (await query('SELECT consumed_at FROM registration_email_verification_codes WHERE email=$1', [address]))!.rows[0];
        assert.ok(saved.consumed_at);
        const repeated = await inject('POST', '/api/auth/register', registrationPayload(address, code));
        assert.notEqual(repeated.statusCode, 200);
      } finally {
        process.env.EMAIL_VERIFICATION_SECRET = oldKey;
        delete process.env.EMAIL_VERIFICATION_PREVIOUS_SECRET;
        delete process.env.EMAIL_VERIFICATION_PREVIOUS_SECRET_UNTIL;
      }
    });
  } finally {
    await app.close();
    await sink.close();
    await dispose();
    restoreEnvironment();
  }
});
