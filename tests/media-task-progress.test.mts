import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { mediaTool } from '../apps/server/src/infrastructure/speech-media.ts';
import { withMediaTaskProgress } from '../apps/server/src/infrastructure/media-task-progress.ts';

const waitScript = "require('node:fs').writeFileSync(process.argv[1],String(process.pid));setInterval(()=>{},1000)";
async function waitForPid(path: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try { return Number(await readFile(path, 'utf8')); } catch { await sleep(20); }
  }
  throw new Error('Fixture child did not start');
}
const exited = (pid: number) => assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });

test('media subprocess preserves cancellation and waits for exit', { timeout: 15000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'longdao-media-stop-'));
  try {
    const stopped = new Error('task stopped'), controller = new AbortController();
    controller.abort(stopped);
    await assert.rejects(() => mediaTool('must-not-spawn', [], undefined, 30000, controller.signal), error => error === stopped);
    const active = new AbortController(), marker = join(dir, 'pid');
    const running = mediaTool(process.execPath, ['-e', waitScript, marker], dir, 30000, active.signal);
    const rejected = assert.rejects(running, error => error === stopped);
    const pid = await waitForPid(marker);
    active.abort(stopped);
    await rejected;
    exited(pid);
    const success = await mediaTool(process.execPath, ['-e', "process.stdout.write('ok')"]);
    assert.equal(success.toString(), 'ok');
    await assert.rejects(() => mediaTool(process.execPath, ['-e', 'setInterval(()=>{},1000)'], undefined, 100), /超时/);
    await assert.rejects(() => mediaTool(process.execPath, ['-e', 'process.stdout.write(Buffer.alloc(9*1024*1024))']), /输出过大/);
    await assert.rejects(() => mediaTool('missing-media-fixture-executable', []), /FFmpeg 和 FFprobe/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('task polling is serialized and stops its child without changing the error', { timeout: 15000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'longdao-media-poll-'));
  let checks = 0, active = 0, maximum = 0;
  const stopped = Object.assign(new Error('progress database unavailable'), { code: 'PROGRESS_DB_FAILED' });
  try {
    await assert.rejects(() => withMediaTaskProgress(async () => {
      checks++; active++; maximum = Math.max(maximum, active);
      try {
        if (checks === 2) await sleep(1200);
        if (checks === 3) throw stopped;
      } finally { active--; }
    }, signal => mediaTool(process.execPath, ['-e', waitScript, join(dir, 'pid')], dir, 30000, signal)), error => error === stopped);
    assert.equal(maximum, 1);
    assert.equal(checks, 3);
    exited(Number(await readFile(join(dir, 'pid'), 'utf8')));
    await sleep(1100);
    assert.equal(checks, 3, 'no polling after the operation exits');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('progress failures before starting never launch work; success clears polling', async () => {
  const stopped = new Error('cancelled');
  await assert.rejects(() => withMediaTaskProgress(async () => { throw stopped; }, async () => {
    assert.fail('must not start work after cancellation');
  }), error => error === stopped);
  let checks = 0;
  assert.equal(await withMediaTaskProgress(async () => { checks++; }, async () => 42), 42);
  assert.equal(await withMediaTaskProgress(undefined, async signal => { assert.equal(signal, undefined); return 7; }), 7);
  await sleep(1100);
  assert.equal(checks, 1);
});

test('waits for an in-flight progress failure even if media work completes first', { timeout: 10000 }, async () => {
  const stopped = new Error('cancelled during final progress check');
  let checks = 0;
  let finish!: () => void;
  const mediaFinished = new Promise<void>(resolve => { finish = resolve; });
  await assert.rejects(() => withMediaTaskProgress(async () => {
    if (++checks === 2) { finish(); await sleep(100); throw stopped; }
  }, async () => { await mediaFinished; return 'must not publish'; }), error => error === stopped);
  assert.equal(checks, 2);
});

test('interrupts a real-time FFmpeg job before its full thirty-second duration', { timeout: 10000 }, async () => {
  const stopped = new Error('stop real FFmpeg');
  let checks = 0;
  await assert.rejects(() => withMediaTaskProgress(async () => {
    if (++checks === 2) throw stopped;
  }, signal => mediaTool(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-re', '-f', 'lavfi', '-i',
    'color=s=64x64:r=24:d=30', '-f', 'null', '-'], undefined, 35000, signal)), error => error === stopped);
  assert.equal(checks, 2);
});
