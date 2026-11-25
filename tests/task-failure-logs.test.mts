import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, readdir, rm, writeFile, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TaskFailureFiles } from '../apps/server/src/infrastructure/task-failure-files.ts';
import { redactFailureText, taskFailureRecord, sanitizeFailureRecord } from '../apps/server/src/infrastructure/task-failure-record.ts';

const record = () => taskFailureRecord({ source: 'fixture', taskId: 'fixture-task', error: new Error('HTTP 502'),
  details: { stage: 'submit', httpStatus: 502, upstreamRequestId: 'request-123', prompt: 'private-prompt',
    rawResponse: 'private-response', apiKey: 'private-key', referenceImage: 'private-image' } });

test('failure diagnostics redact secrets and retain only allowlisted diagnostic fields', () => {
  const input = 'HTTP 502 Bearer private-auth sk-privatekey https://host/path?token=secret mail@example.com data:image/png;base64,private-image';
  const safe = redactFailureText(input);
  for (const secret of ['private-auth', 'privatekey', 'host/path', 'mail@example.com', 'private-image']) assert.ok(!safe.includes(secret), safe);
  for (const key of ['api_key', 'access_token', 'password', 'cookie', 'prompt', 'transcript']) {
    assert.ok(!redactFailureText(`${key}=private-value`).includes('private-value'));
  }
  const result = sanitizeFailureRecord({ ...record(), details: { ...record().details,
    shots: [{ variantIndex: 1, shotIndex: 2, providerJobId: 'job-1', assetId: null, prompt: 'private-prompt' }] } });
  assert.equal(result.errorMessage, 'HTTP 502');
  assert.equal(result.details.stage, 'submit');
  assert.equal(result.details.upstreamRequestId, 'request-123');
  assert.equal(result.details.httpStatus, 502);
  const override = taskFailureRecord({ source: 'fixture', taskId: 'fixture-task',
    error: Object.assign(new Error('HTTP 503'), { httpStatus: 503 }), details: { httpStatus: 502 } });
  assert.equal(override.details.httpStatus, 503);
  assert.deepEqual(result.details.shots, [{ variantIndex: 1, shotIndex: 2, providerJobId: 'job-1', assetId: null }]);
  assert.ok(!JSON.stringify(result).includes('private-'));
});

test('native diagnostics retain hashes and categories but omit private speech and OCR text from shared logs',()=>{
  const result=taskFailureRecord({source:'generation:native-media',taskId:'fixture',error:new Error('Mismatch'),details:{
    mismatchKind:'extra-content',reviewRequired:true,expectedTextSha256:'expected-hash',actualTextSha256:'actual-hash',
    generatedAssetId:'cached-asset',sourceSha256:'source-hash',detectedTextCount:1,ocrModel:'rapidocr-zh',
    expectedText:'private-script',actualText:'private-transcript',transcriptSegmentsJson:'private-segments',detectedTextJson:'private-ocr',
  }});
  assert.equal(result.details.mismatchKind,'extra-content');assert.equal(result.details.generatedAssetId,'cached-asset');
  assert.equal(result.details.detectedTextCount,1);assert.ok(!JSON.stringify(result).includes('private-'));
});

test('concurrent file appends rotate without losing records', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'task-failure-files-'));
  try {
    const files = new TaskFailureFiles({ directory, maxFileBytes: 900, maxTotalBytes: 100_000, retentionDays: 30 });
    const records = Array.from({ length: 20 }, record);
    await Promise.all(records.map(value => files.append(value)));
    const names = await readdir(directory);
    assert.ok(names.length > 1);
    const lines: unknown[] = [];
    for (const name of names) {
      assert.ok((await stat(join(directory, name))).size <= 900);
      lines.push(...(await readFile(join(directory, name), 'utf8')).trim().split('\n').map(line => JSON.parse(line)));
    }
    assert.equal(lines.length, 20);
    assert.deepEqual(new Set(lines.map((line: any) => line.id)), new Set(records.map(value => value.id)));
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('file retention enforces size and age and preserves unrelated files', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'task-failure-retention-'));
  try {
    const stale = join(directory, 'task-failures-2000-01-01-000001.log');
    await writeFile(stale, 'old'); await utimes(stale, 0, 0);
    await writeFile(join(directory, 'unrelated.log'), 'keep');
    const files = new TaskFailureFiles({ directory, maxFileBytes: 800, maxTotalBytes: 1600, retentionDays: 1 });
    for (let index = 0; index < 20; index++) await files.append(record());
    assert.equal(await readFile(join(directory, 'unrelated.log'), 'utf8'), 'keep');
    const names = (await readdir(directory)).filter(name => name.startsWith('task-failures-'));
    assert.ok(!names.includes('task-failures-2000-01-01-000001.log'));
    assert.ok((await Promise.all(names.map(async name => (await stat(join(directory, name))).size))).reduce((a, b) => a + b, 0) <= 1600);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('a file write error does not poison subsequent appends', async () => {
  const root = await mkdtemp(join(tmpdir(), 'task-failure-recovery-'));
  const directory = join(root, 'blocked');
  try {
    await writeFile(directory, 'not a directory');
    const files = new TaskFailureFiles({ directory, maxFileBytes: 5000, maxTotalBytes: 10000, retentionDays: 30 });
    await assert.rejects(() => files.append(record()));
    await rm(directory);
    await files.append(record());
    assert.equal((await readdir(directory)).length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});
