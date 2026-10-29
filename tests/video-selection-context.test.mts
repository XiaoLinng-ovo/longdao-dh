import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSelectionVideoContext } from '../apps/server/src/modules/video-selection-context.ts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';

function dependencies(rows: unknown[]) {
  const calls: { sql: string; values: unknown[] }[] = [];
  return { calls, query: (async (sql: string, values: unknown[]) => { calls.push({ sql, values }); return { rows }; }) as typeof query };
}
const row = { id: 'platform-uuid', externalId: 'doubao-baiying:hash', title: '耳机', categoryPath: ['3C数码', '耳机'], sourceProductId: '123', productUrl: null, titleCount: '1' };

test('resolves selected imported hashes and UUIDs in the authenticated workspace, deduplicating input', async () => {
  const db = dependencies([row]);
  const result = await loadSelectionVideoContext('workspace-a', ['doubao-baiying:hash', 'platform-uuid', 'doubao-baiying:hash'], db);
  assert.equal(result.length, 2);
  assert.equal(result[0].productId, 'platform-uuid');
  assert.equal(result[0].sourceProductId, '123');
  assert.equal(result[0].allowTitleMatch, true);
  assert.deepEqual(db.calls[0].values, ['workspace-a', ['doubao-baiying:hash', 'platform-uuid']]);
  assert.match(db.calls[0].sql, /p.workspace_id = \$1 AND p.status = 'active'/);
});

test('rejects missing, inactive, or foreign-workspace products instead of broadening matching', async () => {
  await assert.rejects(loadSelectionVideoContext('workspace-b', ['doubao-baiying:hash'], dependencies([])), { code: 'PRODUCT_SELECTION_PRODUCT_NOT_FOUND' });
});

test('duplicate titles prevent title-based candidates and duplicate external IDs fail closed', async () => {
  const result = await loadSelectionVideoContext('workspace-a', ['doubao-baiying:hash'], dependencies([{ ...row, titleCount: '2' }]));
  assert.equal(result[0].allowTitleMatch, false);
  await assert.rejects(loadSelectionVideoContext('workspace-a', ['doubao-baiying:hash'], dependencies([row, { ...row, id: 'another-id' }])), { code: 'PRODUCT_SELECTION_PRODUCT_NOT_FOUND' });
});

test('empty selection does not perform a database query', async () => {
  const db = dependencies([]);
  assert.deepEqual(await loadSelectionVideoContext('workspace-a', [], db), []);
  assert.equal(db.calls.length, 0);
});
