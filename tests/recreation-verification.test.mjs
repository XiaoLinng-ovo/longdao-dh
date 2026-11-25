import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { localDatabaseUrl, localUiOrigin, testEnvironment, assertTestCounts, verificationReport } from '../scripts/verify-recreation.mjs';
import reporter from '../scripts/recreation-test-reporter.mjs';

const passed = { tests: 2, passed: 2, failed: 0, cancelled: 0, skipped: 0, todo: 0 };

test('database guard accepts only local PostgreSQL and selects the admin database', () => {
  assert.equal(new URL(localDatabaseUrl('postgresql://user:password@127.0.0.1:5432/business')).pathname, '/postgres');
  assert.equal(new URL(localDatabaseUrl('postgres://user@[::1]/business')).hostname, '[::1]');
});

for (const value of [undefined, '', 'not-a-url', 'postgres://user:private@db.example/business', 'https://localhost/db', 'postgres://localhost/db?host=db.example', 'postgres://localhost/db#fragment']) {
  test('rejects absent, remote, or overridden database configuration: ' + String(value).replace('private', 'REDACTED'), () => {
    assert.throws(() => localDatabaseUrl(value), error => !error.message.includes('private'));
  });
}

test('browser guard refuses remote origins and embedded credentials', () => {
  assert.equal(localUiOrigin('http://localhost:5173'), 'http://localhost:5173');
  for (const value of ['https://live.example', 'http://user:secret@127.0.0.1', 'http://localhost/recreation', 'http://localhost?next=live']) {
    assert.throws(() => localUiOrigin(value));
  }
});

test('child environments do not inherit service keys, Redis, PG overrides, or Node preloads', () => {
  assert.deepEqual(testEnvironment({ Path: 'tools', TEMP: 'scratch', HOME: 'home', OPENAI_API_KEY: 'secret', ALIPAY_PRIVATE_KEY: 'secret', REDIS_URL: 'redis://live', DATABASE_URL: 'postgres://live', PGHOST: 'live', NODE_OPTIONS: '--import live', NODE_ENV: 'production' }),
    { Path: 'tools', TEMP: 'scratch', HOME: 'home', NODE_ENV: 'test', CI: '1', NO_COLOR: '1' });
});

test('test totals reject empty, missing, failed, cancelled, skipped and TODO results', () => {
  assert.deepEqual(assertTestCounts(passed), passed);
  assert.throws(() => assertTestCounts(undefined));
  assert.throws(() => assertTestCounts({ ...passed, tests: 0, passed: 0 }));
  for (const key of ['failed', 'cancelled', 'skipped', 'todo']) {
    assert.throws(() => assertTestCounts({ ...passed, [key]: 1 }));
  }
  assert.throws(() => assertTestCounts({ ...passed, todo: undefined }));
  assert.throws(() => assertTestCounts({ ...passed, passed: 1 }));
});

test('technical pass never implies real quality or deployment acceptance', () => {
  for (const stages of [[], [{ status: 'passed' }], [{ status: 'passed' }, { status: 'failed' }], [{ status: 'not-run' }]]) {
    const report = verificationReport(stages);
    assert.equal(report.technicalStatus, stages.length && stages.every(stage => stage.status === 'passed') ? 'passed' : 'incomplete');
    assert.equal(report.realModelQuality.status, 'not-run');
    assert.equal(report.deployment, 'not-verified');
  }
});

test('reporter writes aggregate structured totals, not diagnostics or per-file summaries', async () => {
  async function* events() {
    yield { type: 'test:diagnostic', data: { message: 'not a summary' } };
    yield { type: 'test:summary', data: { file: 'child.mjs', counts: passed } };
    yield { type: 'test:summary', data: { success: true, counts: passed } };
  }
  const output = [];
  for await (const line of reporter(events())) output.push(JSON.parse(line));
  assert.deepEqual(output, [{ success: true, counts: passed }]);
});

test('missing database fails the command and leaves later stages explicitly not run', async () => {
  const result = spawnSync(process.execPath, ['scripts/verify-recreation.mjs'], {
    cwd: new URL('../', import.meta.url), env: { ...process.env, DATABASE_URL: '' }, encoding: 'utf8', windowsHide: true, timeout: 10000,
  });
  assert.equal(result.status, 1, result.stderr);
  const line = result.stdout.split(/\r?\n/).find(line => line.startsWith('[recreation] report: '));
  assert.ok(line);
  const report = JSON.parse(await readFile(line.slice('[recreation] report: '.length), 'utf8'));
  assert.equal(report.technicalStatus, 'incomplete');
  assert.equal(report.stages[0].status, 'failed');
  assert.ok(report.stages.slice(1).every(stage => stage.status === 'not-run'));
});
