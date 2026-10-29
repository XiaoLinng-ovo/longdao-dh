import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { archiveChild, scanLocalVideos, selectLocalVideo, syncProductVideoArchive } from '../apps/server/src/modules/product-video-archive.ts';

test('archive paths stay under the selected root and conflicting files need an explicit version', () => {
  assert.equal(archiveChild('incoming/archive', '3815009478923911216', '7600000000000000001.mp4'), resolve('incoming/archive/3815009478923911216/7600000000000000001.mp4'));
  for (const part of ['..', '../outside', '.', '../../escape.mp4']) assert.throws(() => archiveChild('incoming/archive', part));
  assert.equal(selectLocalVideo(undefined), undefined);
  assert.equal(selectLocalVideo(['a', 'a']), 'a');
  assert.throws(() => selectLocalVideo(['a', 'b']), /多个本地文件/);
});
test('local dysync directories match exact video ID filenames, never titles or unrelated numbers', async () => {
  const root = await mkdtemp(join(tmpdir(), 'longdao-archive-scan-'));
  try {
    await mkdir(join(root, 'author'));
    for (const name of ['7600000000000000001.mp4', '7600000000000000002.MOV', 'title.mp4', 'title-7600000000000000003.mp4', '7600000000000000004.jpg']) {
      await writeFile(join(root, 'author', name), 'scanner fixture only');
    }
    const result = await scanLocalVideos(root);
    assert.deepEqual([...result.keys()].sort(), ['7600000000000000001', '7600000000000000002']);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('archive guards reject missing actor and invalid limits before accessing the database', async () => {
  await assert.rejects(() => syncProductVideoArchive({ workspaceId: 'unused', root: 'unused', upload: true }), /操作人/);
  for (const limit of [0, -1, NaN, 1.5]) await assert.rejects(() => syncProductVideoArchive({ workspaceId: 'unused', root: 'unused', limit }), /正整数/);
});
