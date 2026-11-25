import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { verifyOriginalAssembly, OriginalAssemblyError } from '../apps/server/src/infrastructure/original-assembly-integrity.ts';

test('decoded assembly verification checks rendered frames and timestamps', { timeout: 120000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'longdao-assembly-test-'));
  const run = (args: string[]) => execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-y', ...args], {
    cwd: dir, windowsHide: true, timeout: 30000, maxBuffer: 4 * 1024 * 1024,
  });
  const concatenate = async (names: string[], output = 'output.mp4') => {
    await writeFile(join(dir, 'segments.txt'), names.map(name => `file '${name}'`).join('\n'));
    run(['-f', 'concat', '-safe', '1', '-i', 'segments.txt', '-c', 'copy', output]);
  };
  const input = () => ({ width: 64, height: 96, outputPath: join(dir, 'output.mp4'),
    segments: [{ path: join(dir, 'first.mp4'), durationSeconds: 2 }, { path: join(dir, 'second.mp4'), durationSeconds: 1 }] });
  const rejects = async (output: string, message: RegExp) => {
    await assert.rejects(() => verifyOriginalAssembly({ ...input(), outputPath: join(dir, output) }), (error: unknown) => {
      assert.ok(error instanceof OriginalAssemblyError);
      assert.equal(error.code, 'VIDEO_ASSEMBLY_INVALID');
      assert.match(error.message, message);
      assert.match(error.message, /停止发布/);
      return true;
    });
  };
  try {
    run(['-f', 'lavfi', '-i', 'testsrc2=s=64x96:r=24:d=2', '-f', 'lavfi', '-i', 'sine=duration=2',
      '-vf', "drawbox=x=0:y=0:w=iw:h=ih:color=blue:t=fill:enable='eq(n,47)'", '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-t', '2', 'first.mp4']);
    run(['-f', 'lavfi', '-i', 'color=c=red:s=64x96:r=24:d=1', '-f', 'lavfi', '-i', 'sine=duration=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-t', '1', 'second.mp4']);
    await concatenate(['first.mp4', 'second.mp4']);
    await t.test('accepts exact stream-copy joins including AAC start offset and actual endpoints', async () => {
      let progress = 0;
      const report = await verifyOriginalAssembly({ ...input(), onProgress: async () => { progress++; } });
      assert.equal(progress, 3);
      assert.equal(report.status, 'verified');
      assert.equal(report.scope, 'rendered-video-frames-and-timing');
      assert.equal(report.continuity, 'not-assessed', 'pixel integrity is not semantic continuity');
      assert.equal(report.frameCount, 72);
      assert.equal(report.videoDurationSeconds, 3);
      assert.equal(report.plannedDurationSeconds, 3);
      assert.equal(report.timelineQuantizationSeconds, 0);
      assert.ok(report.videoStartSeconds >= 0 && report.videoStartSeconds < 0.05);
      assert.deepEqual(report.segments.map(segment => segment.frameCount), [48, 24]);
      assert.equal(report.joins[0].previous.frameIndex, 47);
      assert.equal(report.joins[0].next.frameIndex, 48);
      assert.equal(report.joins[0].next.timestampSeconds, 2);
      assert.ok(Math.abs(report.joins[0].intervalSeconds - 1 / 24) < 0.00001);
      assert.notEqual(report.joins[0].previous.pixelSha256, report.joins[0].next.pixelSha256);
      assert.equal((await verifyOriginalAssembly(input())).joins[0].previous.pixelSha256, report.joins[0].previous.pixelSha256);
    });
    await t.test('rejects reordered segments despite identical duration and frame count', async () => {
      await concatenate(['second.mp4', 'first.mp4'], 'reversed.mp4');
      await rejects('reversed.mp4', /内容或顺序/);
    });
    await t.test('rejects missing and duplicated frames after timestamps are normalized', async () => {
      for (const [name, filter] of [['missing', 'select=not(eq(n\\,12)),setpts=N/24/TB'], ['duplicate', 'tpad=stop_mode=clone:stop=1']]) {
        run(['-i', 'output.mp4', '-map', '0:v:0', '-vf', filter, '-fps_mode', 'passthrough', '-c:v', 'libx264', name + '.mp4']);
        await rejects(name + '.mp4', /帧数不一致/);
      }
    });
    await t.test('rejects a timestamp gap even when every frame is retained', async () => {
      run(['-i', 'output.mp4', '-map', '0:v:0', '-vf', 'setpts=PTS+gte(N\\,48)*0.5/TB',
        '-fps_mode', 'passthrough', '-c:v', 'libx264', 'gap.mp4']);
      await rejects('gap.mp4', /帧间隙/);
    });
    await t.test('rejects modified pixels, dimensions and segment duration', async () => {
      run(['-i', 'output.mp4', '-map', '0:v:0', '-vf', 'hflip', '-c:v', 'libx264', 'changed.mp4']);
      await rejects('changed.mp4', /内容或顺序/);
      await assert.rejects(() => verifyOriginalAssembly({ ...input(), width: 128 }), /画面尺寸/);
      const changed = input(); changed.segments[0].durationSeconds = 3;
      await assert.rejects(() => verifyOriginalAssembly(changed), /解码时长不符/);
    });
    await t.test('rejects unreadable media and remote playlists', async () => {
      await writeFile(join(dir, 'bad.mp4'), 'not video');
      await rejects('bad.mp4', /本地解码/);
      await writeFile(join(dir, 'playlist.mp4'), '#EXTM3U\nhttps://example.invalid/remote.mp4');
      await rejects('playlist.mp4', /本地解码/);
      await rejects('absent.mp4', /本地解码/);
    });
    await t.test('preserves progress and cancellation errors', async () => {
      const sentinel = new Error('cancelled');
      await assert.rejects(() => verifyOriginalAssembly({ ...input(), onProgress: async () => { throw sentinel; } }), error => error === sentinel);
    });
    await t.test('supports fractional legacy speech-length output and single segments', async () => {
      run(['-f', 'lavfi', '-i', 'color=c=green:s=64x96:r=24:d=0.5', '-c:v', 'libx264', 'legacy.mp4']);
      const report = await verifyOriginalAssembly({ ...input(), segments: [{ path: join(dir, 'legacy.mp4'), durationSeconds: 0.5 }], outputPath: join(dir, 'legacy.mp4') });
      assert.equal(report.frameCount, 12); assert.deepEqual(report.joins, []);
      await concatenate(['legacy.mp4', 'legacy.mp4', 'legacy.mp4'], 'legacy-three.mp4');
      const fractional = await verifyOriginalAssembly({ ...input(),
        segments: Array.from({ length: 3 }, () => ({ path: join(dir, 'legacy.mp4'), durationSeconds: 0.52 })),
        outputPath: join(dir, 'legacy-three.mp4') });
      assert.equal(fractional.frameCount, 36);
      assert.equal(fractional.videoDurationSeconds, 1.5);
      assert.equal(fractional.plannedDurationSeconds, 1.56);
      assert.equal(fractional.timelineQuantizationSeconds, -0.06, 'retain and disclose legacy fractional-frame quantization, not an actual PTS gap');
    });
    await t.test('validates 45 segments and 180 seconds without accumulating timestamp drift', async () => {
      run(['-f', 'lavfi', '-i', 'color=c=green:s=64x96:r=24:d=4', '-f', 'lavfi', '-i', 'sine=duration=4',
        '-c:v', 'libx264', '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-t', '4', 'four.mp4']);
      await concatenate(Array.from({ length: 45 }, () => 'four.mp4'), 'long.mp4');
      const report = await verifyOriginalAssembly({ ...input(), outputPath: join(dir, 'long.mp4'),
        segments: Array.from({ length: 45 }, () => ({ path: join(dir, 'four.mp4'), durationSeconds: 4 })) });
      assert.equal(report.frameCount, 4320); assert.equal(report.joins.length, 44);
      assert.equal(report.joins.at(-1)!.next.timestampSeconds, 176);
    });
    await t.test('rejects invalid plans before reading files', async () => {
      for (const segments of [[], [{ path: 'missing.mp4', durationSeconds: NaN }],
        Array.from({ length: 46 }, () => ({ path: 'missing.mp4', durationSeconds: 4 }))]) {
        await assert.rejects(() => verifyOriginalAssembly({ ...input(), segments }), /分段数量或目标时长/);
      }
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
