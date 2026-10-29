import { test } from 'node:test';
import assert from 'node:assert/strict';

import { renderSceneImage, renderProductVideo } from '../apps/server/src/infrastructure/media-renderer.ts';
import { buildMediaMetadata, buildObjectKey, fissionVariantToScene, productVideoToScenes, sanitizeObjectSegment } from '../apps/server/src/workers/media-plan.ts';

test('媒体渲染：生成真实 720x1280 PNG 且字节数不为 0', async () => {
  const media = await renderSceneImage({
    scene: { headline: '轻盈防晒霜 SPF50+ 实测', subline: '夏季户外真实测评', bullets: ['高倍防晒不假白', '清爽不油腻'], publishCopy: '点击查看同款' },
  });
  assert.equal(media.mimeType, 'image/png');
  assert.equal(media.width, 720);
  assert.equal(media.height, 1280);
  assert.ok(media.byteSize > 1000, `expected real png bytes, got ${media.byteSize}`);
  // PNG magic number，证明是真实图片而非占位字符串
  assert.deepEqual([...media.buffer.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
});

test('媒体渲染：ffmpeg 合成真实 MP4 并返回时长与封面', async () => {
  const media = await renderProductVideo({
    scenes: [
      { headline: '真实商品视频', subline: '第一幕', bullets: ['卖点一'], publishCopy: '发布文案' },
      { headline: '使用场景', subline: '第二幕', bullets: ['卖点二'], publishCopy: '发布文案' },
    ],
    options: { seconds: 3, fps: 12, width: 360, height: 640 },
  });
  assert.equal(media.mimeType, 'video/mp4');
  assert.ok(media.byteSize > 1000, `expected real mp4 bytes, got ${media.byteSize}`);
  assert.ok(media.durationSeconds >= 2.5);
  assert.ok(media.poster && media.poster.byteLength > 1000);
  // ISO BMFF 的 ftyp box 位于偏移 4
  assert.equal(media.buffer.subarray(4, 8).toString('ascii'), 'ftyp');
});

test('five-second trial videos keep the exact frame budget across many scenes', async () => {
  const media = await renderProductVideo({
    scenes: Array.from({ length: 7 }, (_, index) => ({ headline: 'Scene ' + index, subline: 'Trial', bullets: [], publishCopy: '' })),
    options: { seconds: 5, fps: 12, width: 180, height: 320 }, exactDuration: true,
  });
  assert.equal(media.durationSeconds, 5);
  assert.ok(media.byteSize > 1000);
});

test('媒体计划：对象键稳定且不会路径穿越', () => {
  assert.equal(buildObjectKey({ kind: 'batch-fission', taskId: 'task 1/../../x', sequence: 2, extension: 'mp4' }), 'generated/batch-fission/task-1-x/02.mp4');
  assert.equal(buildObjectKey({ kind: 'product-video', taskId: 'abc', extension: 'mp4' }), 'generated/product-video/abc/output.mp4');
  assert.equal(sanitizeObjectSegment('../../etc/passwd'), 'etc-passwd');
});

test('媒体计划：裂变与商品视频都能生成非空场景', () => {
  const scene = fissionVariantToScene({ scriptHooks: ['钩子A'], spokenScript: '口播', publishCopy: '发布文案', copyrightHint: '版权提示' }, 0, '商品标题');
  assert.equal(scene.headline, '钩子A');
  assert.equal(scene.subline, '商品标题');
  assert.ok(scene.bullets.length > 0);

  const scenes = productVideoToScenes({
    title: '商品视频',
    durationSeconds: 20,
    scriptHooks: ['钩子'],
    spokenScript: '口播脚本',
    publishCopy: '发布文案',
    shots: [{ index: 1, timeRange: '0-3s', visual: '特写镜头' }],
  }, '商品标题');
  assert.ok(scenes.length >= 3);
  assert.ok(scenes.every((item) => item.headline.length > 0));
});

test('媒体计划：落库元数据包含真实渲染标记', () => {
  const metadata = buildMediaMetadata({ source: 'product-video', generationTaskId: 't1', provider: 'openai-compatible', model: 'gpt-4o-mini', renderedBy: 'ffmpeg+sharp' });
  assert.equal(metadata.mediaKind, 'rendered');
  assert.equal(metadata.renderedBy, 'ffmpeg+sharp');
  assert.equal(metadata.generationTaskId, 't1');
});
