import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { buyinCollectorRoot, projectPath } from '../apps/server/src/infrastructure/project-root.ts';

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

test('collector paths recover only the missing legacy sibling directory', async () => {
  const temporary = await mkdtemp(resolve(tmpdir(), 'buyin-root-'));
  const previous = process.env.BUYIN_RUNTIME_ROOT;
  const directory = '\u722c\u53d6\u6296\u97f3\u767e\u5e94';
  const runtime = resolve(temporary, 'application');
  const bundled = resolve(runtime, directory);
  const legacy = resolve(temporary, directory);
  try {
    process.env.BUYIN_RUNTIME_ROOT = runtime;
    await mkdir(bundled, { recursive: true });
    await writeFile(resolve(bundled, 'buyin_hot_video.py'), '# fixture\n');
    assert.equal(await buyinCollectorRoot(join('..', directory)), bundled);
    assert.equal(await buyinCollectorRoot(legacy), bundled);
    assert.equal(await buyinCollectorRoot(join('.', directory)), bundled);
    assert.equal(await buyinCollectorRoot('./custom-missing'), resolve(runtime, 'custom-missing'));
    await assert.rejects(buyinCollectorRoot(' '), /BUYIN_COLLECTOR_ROOT_MISSING/);

    await mkdir(legacy);
    await writeFile(resolve(legacy, 'buyin_hot_video.py'), '# external fixture\n');
    assert.equal(await buyinCollectorRoot(legacy), legacy);
    await rm(resolve(legacy, 'buyin_hot_video.py'));
    await rm(resolve(bundled, 'buyin_hot_video.py'));
    assert.equal(await buyinCollectorRoot(legacy), legacy);
  } finally {
    if (previous === undefined) delete process.env.BUYIN_RUNTIME_ROOT;
    else process.env.BUYIN_RUNTIME_ROOT = previous;
    await rm(temporary, { recursive: true, force: true });
  }
});
