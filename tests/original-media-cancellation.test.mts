import assert from 'node:assert/strict';
import childProcess, { execFileSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtemp, readFile, writeFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { verifyOriginalAssembly, OriginalAssemblyError } from '../apps/server/src/infrastructure/original-assembly-integrity.ts';
import { verifyOriginalAudio, assembleOriginalAudio, OriginalAudioError } from '../apps/server/src/infrastructure/original-audio-integrity.ts';
import { renderOriginalScenes } from '../apps/server/src/infrastructure/original-renderer.ts';
import { extractOriginalBoundaryFrames } from '../apps/server/src/infrastructure/original-boundary-frames.ts';
import { withMediaTaskProgress } from '../apps/server/src/infrastructure/media-task-progress.ts';
import { inspectNativeBytes, OriginalNativeMediaError } from '../apps/server/src/infrastructure/original-native-media.ts';

test('original local rendering stops active work without integrity errors or later paid calls', { timeout: 30000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'longdao-original-stop-'));
  const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
  const run = (args: string[]) => execFileSync(ffmpeg, ['-v', 'error', '-y', ...args], { cwd: dir, windowsHide: true, timeout: 30000 });
  let marker = '', renderDir = '', blocked = 0;
  let shouldBlock = (_args: readonly string[]): boolean => false;
  const spawn = childProcess.spawn;
  // Replace only the selected local decode/encode with a real, slow, killable child.
  t.mock.method(childProcess, 'spawn', (binary: string, args: readonly string[], options: object) => {
    if ((binary === ffmpeg || binary === (process.env.FFPROBE_PATH || 'ffprobe')) && shouldBlock(args)) {
      blocked++;
      renderDir = (options as { cwd?: string }).cwd ?? dirname(args.find(arg => arg.endsWith('scene.mp4')) ?? '');
      return spawn(process.execPath, ['-e', "require('node:fs').writeFileSync(process.argv[1],String(process.pid));setInterval(()=>{},1000)", marker], options);
    }
    return spawn(binary, args, options);
  });
  syncBuiltinESMExports();
  const cancelled = Object.assign(new Error('task stopped while processing media'), { code: 'TASK_STOPPED' });
  const onProgress = async () => {
    try { await access(marker); } catch { return; }
    throw cancelled;
  };
  const checkStopped = async (operation: () => Promise<unknown>) => {
    blocked = 0;
    await assert.rejects(operation, error => {
      assert.equal(error, cancelled, 'preserve the original progress error object and code');
      assert.ok(!(error instanceof OriginalAssemblyError));
      assert.ok(!(error instanceof OriginalAudioError));
      assert.ok(!(error instanceof OriginalNativeMediaError));
      return true;
    });
    assert.equal(blocked, 1, 'do not start another local operation after cancellation');
    const pid = Number(await readFile(marker, 'utf8'));
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, 'wait for child exit before rejecting');
  };
  try {
    run(['-f', 'lavfi', '-i', 'color=c=green:s=64x64:r=24:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', 'clip.mp4']);
    run(['-f', 'lavfi', '-i', 'sine=sample_rate=48000:duration=4', '-ac', '2', '-c:a', 'pcm_s16le', '-f', 's16le', 'voice.pcm']);
    const audioPlan = await assembleOriginalAudio({ segments: [{ path: join(dir, 'voice.pcm'), sampleCount: 4 * 48000 }], outputPath: join(dir, 'all.pcm') });
    run(['-f', 's16le', '-ar', '48000', '-ac', '2', '-i', 'all.pcm', '-c:a', 'aac', 'voice.m4a']);
    await t.test('pre-aborted boundary extraction preserves the error before validating or spawning', async () => {
      const controller = new AbortController(); controller.abort(cancelled);
      await assert.rejects(() => extractOriginalBoundaryFrames(Buffer.alloc(0), 4, controller.signal), error => error === cancelled);
    });
    for (const [phase, flag] of [['probe', '-show_streams'], ['timestamps', '-show_frames'], ['png', 'endpoint-%d.png']]) {
      await t.test(`cancels active boundary ${phase} and removes endpoint files`, async () => {
        marker = join(dir, 'boundary-' + phase + '.pid');
        shouldBlock = args => args.includes(flag);
        const bytes = await readFile(join(dir, 'clip.mp4'));
        await checkStopped(() => withMediaTaskProgress(onProgress, signal => extractOriginalBoundaryFrames(bytes, 4, signal)));
        assert.ok(renderDir.includes('longdao-boundaries-'));
        await assert.rejects(() => access(renderDir), { code: 'ENOENT' });
      });
    }
    run(['-i', 'clip.mp4', '-f', 's16le', '-ar', '48000', '-ac', '2', '-i', 'voice.pcm', '-c:v', 'copy', '-c:a', 'aac', 'native.mp4']);
    for (const [phase, flag] of [['probe', '-show_streams'], ['timestamps', '-show_frames'], ['decode', 'source.pcm']]) {
      await t.test('cancels native ' + phase + ' without wrapping cancellation or leaking files', async () => {
        marker = join(dir, 'native-' + phase + '.pid');
        shouldBlock = args => args.some(arg => arg === flag || arg.endsWith('/' + flag) || arg.endsWith('\\' + flag));
        const bytes = await readFile(join(dir, 'native.mp4'));
        await checkStopped(() => withMediaTaskProgress(onProgress, signal => inspectNativeBytes(bytes, 1, signal)));
        assert.ok(renderDir.includes('longdao-native-preflight-'));
        await assert.rejects(() => access(renderDir), { code: 'ENOENT' });
      });
    }
    for (const phase of ['segment', 'output']) {
      await t.test(`cancels active ${phase} frame verification without misclassifying damage`, async () => {
        marker = join(dir, phase + '.pid');
        const path = join(dir, phase === 'segment' ? 'clip.mp4' : 'output.mp4');
        await writeFile(join(dir, 'output.mp4'), await readFile(join(dir, 'clip.mp4')));
        shouldBlock = args => args.includes('framehash') && args.includes(path);
        await checkStopped(() => verifyOriginalAssembly({ width: 64, height: 64, outputPath: join(dir, 'output.mp4'),
          segments: [{ path: join(dir, 'clip.mp4'), durationSeconds: 4 }], onProgress }));
      });
    }
    await t.test('cancels active AAC sample verification without misclassifying damage', async () => {
      marker = join(dir, 'audio.pid');
      shouldBlock = args => args.includes('framehash');
      await checkStopped(() => verifyOriginalAudio({ path: join(dir, 'voice.m4a'), plan: audioPlan, onProgress }));
    });
    await t.test('renderer stops before the next speech/video call and removes its private directory', async () => {
      marker = join(dir, 'render.pid');
      shouldBlock = args => args.includes('segment-0.mp4');
      const wav = run(['-f', 'lavfi', '-i', 'sine=duration=0.5', '-f', 'wav', 'pipe:1']);
      const clip = await readFile(join(dir, 'clip.mp4'));
      let speechCalls = 0, videoCalls = 0, segmentCompletions = 0;
      const server = createServer((req, res) => { speechCalls++; req.resume(); res.end(wav); });
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      try {
        const shot = { index: 1, durationSeconds: 4, visual: 'Cup', videoPrompt: 'Cup rotating', voiceover: 'Cup', sellingPoint: 'Cup', factIds: [1] };
        await checkStopped(() => renderOriginalScenes({ shots: [shot, { ...shot, index: 2 }], size: '64x64', durationSeconds: 8,
          speech: { configId: 'fixture', baseUrl: 'http://127.0.0.1:' + (server.address() as { port: number }).port, apiKey: 'fixture', transcriptionModel: 'fixture', speechModel: 'fixture', voice: 'fixture' },
          onProgress, onStepCompleted: async step => { if (step === 'segment') segmentCompletions++; },
          generate: async () => { videoCalls++; return { bytes: clip, providerJobId: 'existing-paid-job', generatedAssetId: 'existing-paid-asset' }; },
        }));
        assert.equal(speechCalls, 2); assert.equal(videoCalls, 1); assert.equal(segmentCompletions, 0);
        assert.ok(renderDir.includes('longdao-original-'));
        await assert.rejects(() => access(renderDir), { code: 'ENOENT' });
      } finally {
        server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
      }
    });
  } finally {
    t.mock.restoreAll(); syncBuiltinESMExports();
    await rm(dir, { recursive: true, force: true });
  }
});
