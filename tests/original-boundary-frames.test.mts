import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import sharp from 'sharp';
import { assertOriginalBoundarySource, extractOriginalBoundaryFrames } from '../apps/server/src/infrastructure/original-boundary-frames.ts';

const ffmpeg = (args: string[]) => execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', ...args], {
  windowsHide: true, timeout: 30000, maxBuffer: 4 * 1024 * 1024,
});
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

export function boundaryFixture() {
  return ffmpeg(['-f', 'lavfi', '-i', 'color=c=red:s=64x96:r=10:d=4',
    '-vf', "drawbox=x=0:y=0:w=iw:h=ih:color=blue:t=fill:enable='eq(n,39)'", '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1']);
}

test('boundary extraction selects the actual final decoded frame, not a near-end sample', { timeout: 30000 }, async () => {
  const bytes = boundaryFixture();
  const result = await extractOriginalBoundaryFrames(bytes, 4);
  const { manifest } = result;
  assert.equal(manifest.version, 'decoded-endpoints-v1');
  assert.equal(manifest.sourceSha256, sha256(bytes));
  assert.equal(manifest.frameCount, 40);
  assert.equal(manifest.width, 64);
  assert.equal(manifest.height, 96);
  assert.equal(manifest.first.frameIndex, 0);
  assert.equal(manifest.last.frameIndex, 39);
  assert.equal(manifest.first.timestampSeconds, 0);
  assert.equal(manifest.last.timestampSeconds, 3.9);
  assert.equal(manifest.first.pngSha256, sha256(result.firstFrame));
  assert.equal(manifest.last.pngSha256, sha256(result.lastFrame));
  const first = await sharp(result.firstFrame).raw().toBuffer();
  const last = await sharp(result.lastFrame).raw().toBuffer();
  assert.ok(first[0] > 200 && first[2] < 30, 'first frame is red');
  assert.ok(last[2] > 200 && last[0] < 30, 'only the actual final frame is blue');
  assertOriginalBoundarySource(bytes, manifest);
  assert.deepEqual((await extractOriginalBoundaryFrames(bytes, 4)).manifest, manifest, 'extraction is reproducible locally');
  assert.throws(() => assertOriginalBoundarySource(Buffer.concat([bytes, Buffer.from('changed')]), manifest), { code: 'VIDEO_SHOT_CONTENT_CHANGED' });
  for (const invalid of [null, {}, { ...manifest, version: 'future' }, { ...manifest, sourceSha256: 'bad' },
    { ...manifest, frameCount: 0 }, { ...manifest, width: 5000 }, { ...manifest, durationSeconds: Infinity },
    { ...manifest, first: { ...manifest.first, frameIndex: 1 } }, { ...manifest, last: { ...manifest.last, frameIndex: 40 } },
    { ...manifest, last: { ...manifest.last, timestampSeconds: 100 } }, { ...manifest, first: null }]) {
    assert.throws(() => assertOriginalBoundarySource(bytes, invalid), { code: 'VIDEO_SHOT_BOUNDARY_INVALID' });
  }
});

test('variable frame timestamps are preserved without CFR assumptions', { timeout: 30000 }, async () => {
  const bytes = ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=64x64:r=10:d=2', '-vf', 'setpts=if(lt(N\\,10)\\,PTS\\,PTS+1/TB)',
    '-fps_mode', 'vfr', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1']);
  const { manifest } = await extractOriginalBoundaryFrames(bytes, 3);
  assert.equal(manifest.frameCount, 20);
  assert.equal(manifest.last.frameIndex, 19);
  assert.equal(manifest.last.timestampSeconds, 2.9);
});

test('a single decoded frame has the same first and last endpoint', { timeout: 30000 }, async () => {
  const bytes = ffmpeg(['-f', 'lavfi', '-i', 'color=c=green:s=64x64:r=1/4:d=4', '-frames:v', '1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1']);
  const result = await extractOriginalBoundaryFrames(bytes, 4);
  assert.equal(result.manifest.frameCount, 1);
  assert.equal(result.manifest.last.frameIndex, 0);
  assert.equal(result.manifest.last.timestampSeconds, 0);
  assert.deepEqual(result.firstFrame, result.lastFrame);
});

test('invalid, remote-playlist and wrong-duration inputs never produce boundary manifests', { timeout: 30000 }, async () => {
  await assert.rejects(() => extractOriginalBoundaryFrames(Buffer.alloc(0), 4), /为空/);
  await assert.rejects(() => extractOriginalBoundaryFrames(Buffer.from('bad'), 13), /1 至 12/);
  await assert.rejects(() => extractOriginalBoundaryFrames(Buffer.from('not-video'), 4), /处理失败/);
  await assert.rejects(() => extractOriginalBoundaryFrames(Buffer.from('#EXTM3U\nhttps://example.invalid/private'), 4), /处理失败/);
  await assert.rejects(() => extractOriginalBoundaryFrames(boundaryFixture(), 5), /请求 5 秒，实际 4 秒/);
});
