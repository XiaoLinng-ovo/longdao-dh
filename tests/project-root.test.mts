import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { projectPath } from '../apps/server/src/infrastructure/project-root.ts';

test('runtime paths retain the development root and honor a managed release root', () => {
  const previous = process.env.APP_PROJECT_ROOT;
  try {
    delete process.env.APP_PROJECT_ROOT;
    const root = fileURLToPath(new URL('../', import.meta.url));
    assert.equal(projectPath('scripts/ensure-local-minio.mjs'), resolve(root, 'scripts/ensure-local-minio.mjs'));
    process.env.APP_PROJECT_ROOT = resolve(root, '.local/runtime-fixture');
    assert.equal(projectPath('packages/contracts/data/buyin-hot-videos.json'), resolve(root, '.local/runtime-fixture/packages/contracts/data/buyin-hot-videos.json'));
    assert.equal(projectPath(), resolve(root, '.local/runtime-fixture'));
  } finally {
    if (previous === undefined) delete process.env.APP_PROJECT_ROOT;
    else process.env.APP_PROJECT_ROOT = previous;
  }
});
