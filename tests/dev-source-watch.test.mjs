import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changedSourcePaths, readSourceSnapshot } from '../scripts/dev.mjs';

function fixture(run) {
  const directory = mkdtempSync(join(tmpdir(), 'dev-source-'));
  try {
    mkdirSync(join(directory, 'apps/server/src'), { recursive: true });
    const source = join(directory, 'apps/server/src/index.ts');
    writeFileSync(source, 'export const value = 1;');
    run(directory, source);
  } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('reads, timestamp changes and identical saves do not request a restart', () => fixture((root, file) => {
  const before = readSourceSnapshot(root);
  readFileSync(file);
  utimesSync(file, new Date(), new Date(Date.now() + 10000));
  assert.deepEqual(changedSourcePaths(before, readSourceSnapshot(root)), []);
  writeFileSync(file, 'export const value = 1;');
  assert.deepEqual(changedSourcePaths(before, readSourceSnapshot(root)), []);
}));

test('content changes are detected even with unchanged size and timestamps', () => fixture((root, file) => {
  const before = readSourceSnapshot(root), stat = statSync(file);
  writeFileSync(file, 'export const value = 2;');
  utimesSync(file, stat.atime, stat.mtime);
  assert.deepEqual(changedSourcePaths(before, readSourceSnapshot(root)), ['apps/server/src/index.ts']);
}));

test('additions, renames and deletions are detected', () => fixture((root, file) => {
  let before = readSourceSnapshot(root);
  renameSync(file, join(root, 'apps/server/src/renamed.ts'));
  assert.deepEqual(changedSourcePaths(before, readSourceSnapshot(root)), ['apps/server/src/index.ts', 'apps/server/src/renamed.ts']);
  before = readSourceSnapshot(root);
  rmSync(join(root, 'apps/server/src/renamed.ts'));
  writeFileSync(join(root, 'apps/server/src/added.ts'), 'export {};');
  assert.deepEqual(changedSourcePaths(before, readSourceSnapshot(root)), ['apps/server/src/added.ts', 'apps/server/src/renamed.ts']);
}));

test('shared configuration code and bootstrap are watched, legacy env and frontend are not', () => fixture((root) => {
  const before = readSourceSnapshot(root);
  for (const directory of ['packages/contracts', 'packages/domain', 'packages/runtime-config', 'apps/web/src']) {
    mkdirSync(join(root, directory), { recursive: true });
    writeFileSync(join(root, directory, 'index.ts'), 'export {};');
  }
  writeFileSync(join(root, '.env'), 'PORT=4000');
  mkdirSync(join(root, '.local/bootstrap'), { recursive: true });
  writeFileSync(join(root, '.local/bootstrap/connection.json'), '{}');
  assert.deepEqual(changedSourcePaths(before, readSourceSnapshot(root)), ['.local/bootstrap/connection.json', 'packages/contracts/index.ts', 'packages/domain/index.ts', 'packages/runtime-config/index.ts']);
}));

test('snapshot taken after draining absorbs intermediate edits', () => fixture((root, file) => {
  const before = readSourceSnapshot(root);
  writeFileSync(file, 'export const value = 2;');
  assert.equal(changedSourcePaths(before, readSourceSnapshot(root)).length, 1);
  writeFileSync(file, 'export const value = 3;');
  const loaded = readSourceSnapshot(root);
  assert.deepEqual(changedSourcePaths(loaded, readSourceSnapshot(root)), []);
  writeFileSync(file, 'export const value = 4;');
  assert.deepEqual(changedSourcePaths(loaded, readSourceSnapshot(root)), ['apps/server/src/index.ts']);
}));
