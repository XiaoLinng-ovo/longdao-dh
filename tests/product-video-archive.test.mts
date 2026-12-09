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
test('opt-in import matches a leading complete ID followed by an underscore and title', async () => {
  const root = await mkdtemp(join(tmpdir(), 'longdao-archive-id-title-'));
  try {
    const id = '7600000000000000001';
    const titleFile = join(root, `${id}_连衣裙 2026.MP4`);
    const duplicate = join(root, `${id}.mp4`);
    for (const path of [titleFile, duplicate, join(root, '7600000000000000002_.mp4'),
      join(root, 'title_7600000000000000003.mp4'), join(root, '7600000000000000004_标题.mp4.crdownload'),
      join(root, '7600000000000000005-标题.mp4'), join(root, '123456789_标题.mp4')]) {
      await writeFile(path, 'scanner fixture only');
    }
    assert.deepEqual((await scanLocalVideos(root)).get(id), [duplicate]);
    const found = await scanLocalVideos(root, 'id-title');
    assert.deepEqual([...found.keys()], [id]);
    assert.deepEqual(new Set(found.get(id)), new Set([duplicate, titleFile]));
    assert.throws(() => selectLocalVideo(found.get(id)), /多个本地文件/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('archive guards reject missing actor and invalid limits before accessing the database', async () => {
  await assert.rejects(() => syncProductVideoArchive({ workspaceId: 'unused', root: 'unused', upload: true }), /操作人/);
  for (const limit of [0, -1, NaN, 1.5]) await assert.rejects(() => syncProductVideoArchive({ workspaceId: 'unused', root: 'unused', limit }), /正整数/);
});
