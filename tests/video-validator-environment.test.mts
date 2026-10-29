import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createVideoEnvironmentVerifier, VideoToolError } from '../apps/server/src/infrastructure/video-validator-environment.ts';
import { verifyIngestEnvironment } from '../apps/server/src/infrastructure/video-ingest.ts';

const tools = { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' };

test('concurrent requests share both version probes and success stays cached for five minutes', async () => {
  let now = 1000, calls = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const verify = createVideoEnvironmentVerifier({ now: () => now, run: async (_binary, args, timeout) => {
    calls++; assert.deepEqual(args, ['-version']); assert.equal(timeout, 15000); await gate; return 'version';
  } });
  const pending = Array.from({ length: 20 }, () => verify(tools));
  assert.equal(calls, 2);
  release(); await Promise.all(pending);
  await verify(tools); assert.equal(calls, 2);
  now += 299999; await verify(tools); assert.equal(calls, 2);
  now += 1; await verify(tools); assert.equal(calls, 4);
});

test('a cold-start timeout retries only the timed-out tool with a bounded longer deadline', async () => {
  const calls: { binary: string; timeout: number }[] = [];
  const verify = createVideoEnvironmentVerifier({ run: async (binary, _args, timeout) => {
    calls.push({ binary, timeout });
    if (binary === 'ffprobe' && timeout === 15000) throw new VideoToolError('VIDEO_TOOL_TIMEOUT', binary);
    return 'version';
  } });
  await verify(tools);
  assert.deepEqual(calls, [{ binary: 'ffmpeg', timeout: 15000 }, { binary: 'ffprobe', timeout: 15000 }, { binary: 'ffprobe', timeout: 30000 }]);
  await verify(tools); assert.equal(calls.length, 3);
});

test('persistent timeout is never accepted as healthy and failures can recover on the next request', async () => {
  let unavailable = true, calls = 0;
  const verify = createVideoEnvironmentVerifier({ run: async binary => {
    calls++; if (unavailable) throw new VideoToolError('VIDEO_TOOL_TIMEOUT', binary); return 'version';
  } });
  await assert.rejects(() => verify(tools), error => error instanceof VideoToolError && error.code === 'VIDEO_TOOL_TIMEOUT');
  assert.equal(calls, 4);
  unavailable = false;
  await verify(tools); assert.equal(calls, 6);
  await verify(tools); assert.equal(calls, 6);
});

test('missing executables fail without retrying and do not become cached successes', async () => {
  let calls = 0;
  const verify = createVideoEnvironmentVerifier({ run: async binary => {
    calls++; throw new VideoToolError('VIDEO_TOOL_UNAVAILABLE', binary);
  } });
  for (let attempt = 0; attempt < 2; attempt++) await assert.rejects(() => verify(tools), error => error instanceof VideoToolError && error.code === 'VIDEO_TOOL_UNAVAILABLE');
  assert.equal(calls, 4);
});

test('configuration changes invalidate cached success', async () => {
  let calls = 0;
  const verify = createVideoEnvironmentVerifier({ run: async () => { calls++; return 'version'; } });
  await verify(tools);
  await verify({ ...tools, ffprobe: 'C:/tools/ffprobe.exe' });
  assert.equal(calls, 4);
  await verify(tools); assert.equal(calls, 6);
});

test('all checks finish before a failed in-flight entry is released', async () => {
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const verify = createVideoEnvironmentVerifier({ run: async binary => {
    calls++;
    if (binary === 'ffmpeg') throw new VideoToolError('VIDEO_TOOL_UNAVAILABLE', binary);
    await gate; return 'version';
  } });
  const first = verify(tools), second = verify(tools);
  const rejected = Promise.all([assert.rejects(first), assert.rejects(second)]);
  assert.equal(calls, 2);
  release(); await rejected;
  assert.equal(calls, 2);
});

test('real missing path is diagnosed separately from an executable timeout', async () => {
  const original = process.env.FFPROBE_PATH;
  process.env.FFPROBE_PATH = 'D:/nonexistent-longdao-fixture/ffprobe.exe';
  try {
    await assert.rejects(verifyIngestEnvironment, error => error instanceof VideoToolError && error.code === 'VIDEO_TOOL_UNAVAILABLE' && error.tool === 'ffprobe.exe');
  } finally {
    if (original === undefined) delete process.env.FFPROBE_PATH;
    else process.env.FFPROBE_PATH = original;
  }
  await verifyIngestEnvironment();
});
