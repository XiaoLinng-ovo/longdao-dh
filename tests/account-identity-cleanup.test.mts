import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanAuditIdentity } from '../apps/server/src/modules/account-identity-cleanup.ts';
import { privateRequestLog, privateErrorLog } from '../apps/server/src/infrastructure/private-log-serializers.ts';
import { taskFailureRecord } from '../apps/server/src/infrastructure/task-failure-record.ts';
import Fastify from 'fastify';

test('audit cleanup is path- and subject-specific, retaining unrelated business JSON', () => {
  const value = { actorEmail: 'actor@fixture.test', email: 'target@fixture.test', reason: 'retain business evidence',
    before: { email: 'target@fixture.test', status: 'active' }, after: { phone: '12345', status: 'suspended' },
    actor: { id: 'actor', displayName: 'Actor', role: 'admin' },
    target: { id: 'target', email: 'target@fixture.test' },
    business: { email: 'supplier@fixture.test' } };
  const actor = cleanAuditIdentity(value, 'actor', true, false);
  assert.equal(actor.actorEmail, undefined); assert.equal(actor.email, value.email);
  assert.deepEqual(actor.actor, { id: 'actor', role: 'admin' });
  assert.deepEqual(actor.target, value.target); assert.deepEqual(actor.before, value.before);
  const target = cleanAuditIdentity(value, 'target', false, true);
  assert.equal(target.email, undefined); assert.equal(target.actorEmail, value.actorEmail);
  assert.deepEqual(target.before, { status: 'active' }); assert.deepEqual(target.after, { status: 'suspended' });
  assert.deepEqual(target.target, { id: 'target' }); assert.deepEqual(target.business, value.business);
  assert.equal(target.reason, value.reason); assert.equal(value.email, 'target@fixture.test');
  for (const unstructured of [null, ['business evidence'], 'business evidence']) {
    assert.equal(cleanAuditIdentity(unstructured as any,'target',true,true),unstructured);
  }
});

test('request and error logs omit query, IP, bodies, raw database detail and credentials', () => {
  assert.deepEqual(privateRequestLog({ method: 'GET', url: '/api/search?email=private@fixture.test&code=123456' }),
    { method: 'GET', url: '/api/search' });
  const error = Object.assign(new Error('duplicate private@fixture.test'), {
    code: '23505', detail: 'password=private-password', recipient: 'private@fixture.test' });
  const safe = privateErrorLog(error);
  assert.equal(safe.code, '23505'); assert.ok(!JSON.stringify(safe).includes('private@fixture.test'));
  assert.ok(!JSON.stringify(safe).includes('private-password')); assert.equal(privateErrorLog({}).stack, '');
});

test('file diagnostics redact verification codes and labelled identity values', () => {
  for (const label of ['verificationCode', 'verification_code', 'otp', 'phone', 'displayName']) {
    const record = taskFailureRecord({ source: 'fixture', taskId: 'job', error: new Error(label + '=private-value'),
      details: { email: 'private@fixture.test', phone: '12345', stage: 'submit' } });
    assert.ok(!JSON.stringify(record).includes('private-value')); assert.equal(record.details.email, undefined);
    assert.equal(record.details.stage, 'submit');
  }
});

test('real HTTP log lines keep fixed messages and omit private request and exception data', async () => {
  const lines: string[] = [];
  const app = Fastify({ logger: { stream: { write(line: string) { lines.push(line); } },
    serializers: { req: privateRequestLog, err: privateErrorLog } } });
  app.get('/fixture', async () => { throw Object.assign(new Error('private@fixture.test'), { detail: 'private-detail' }); });
  app.setErrorHandler((error, request, reply) => {
    request.log.error({err:error},'Request failed'); reply.code(500).send({error:'FIXTURE'});
  });
  try {
    const response = await app.inject('/fixture?email=private@fixture.test&verificationCode=123456');
    assert.equal(response.statusCode,500);
    const output = lines.join('');
    for (const secret of ['private@fixture.test','123456','private-detail','remoteAddress']) assert.ok(!output.includes(secret),output);
    const error = lines.map(line=>JSON.parse(line)).find(line=>line.err);
    assert.equal(error.msg,'Request failed'); assert.ok(error.err.message.includes('[REDACTED_EMAIL]'));
  } finally { await app.close(); }
});
