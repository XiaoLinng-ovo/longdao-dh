import { spawn } from 'node:child_process';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const loopback = new Set(['127.0.0.1', 'localhost', '[::1]']);
export function localDatabaseUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('A local DATABASE_URL is required; integration skips are not accepted.'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !loopback.has(url.hostname) || url.search || url.hash) {
    throw new Error('DATABASE_URL must use loopback PostgreSQL without query parameters or fragments.');
  }
  // Test helpers create and remove their own random databases, not business data.
  url.pathname = '/postgres';
  return url.href;
}
export function localUiOrigin(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('A local RECREATION_UI_URL is required.'); }
  if (!loopback.has(url.hostname) || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('RECREATION_UI_URL must be a loopback HTTP origin.');
  }
  return url.origin;
}
export function testEnvironment(source) {
  const allowed = new Set(['path', 'pathext', 'systemroot', 'windir', 'comspec', 'temp', 'tmp', 'tmpdir', 'home', 'userprofile', 'localappdata', 'appdata', 'lang', 'lc_all', 'playwright_browsers_path']);
  return { ...Object.fromEntries(Object.entries(source).filter(([key]) => allowed.has(key.toLowerCase()))), NODE_ENV: 'test', CI: '1', NO_COLOR: '1' };
}
export function assertTestCounts(counts) {
  for (const key of ['tests', 'passed', 'failed', 'cancelled', 'skipped', 'todo']) {
    if (!Number.isInteger(counts?.[key]) || counts[key] < 0) throw new Error('Missing or invalid test totals.');
  }
  if (!counts.tests || counts.tests !== counts.passed || counts.failed || counts.cancelled || counts.skipped || counts.todo) {
    throw new Error('Tests must all pass without cancellations, skips, or TODOs.');
  }
  return counts;
}
export function verificationReport(stages) {
  return {
    scope: 'custom-recreation-local-regression',
    technicalStatus: stages.length && stages.every(stage => stage.status === 'passed') ? 'passed' : 'incomplete',
    realModelQuality: { status: 'not-run', required: ['authorized reference assets', 'explicit paid-call approval', 'human review of scripts and rendered videos'] },
    deployment: 'not-verified',
    stages,
  };
}

const units = [
  'tests/recreation-policy.test.mts', 'tests/recreation-options.test.mts', 'tests/recreation-options-render.test.mts',
  'tests/original-plans.test.mts', 'tests/ai-original.test.mts',
  'tests/fission-adaptation-summary.test.mts', 'tests/fission-reference.test.mts',
  'tests/fission-facts.test.mts', 'tests/fission-product-reference.test.mts', 'tests/billing.test.mts',
  'tests/original-storage-preflight.test.mts',
  'tests/seedance-official-policy.test.mts', 'tests/video-duration-policy.test.mts',
  'tests/original-production.test.mts', 'tests/original-production-draft.test.mts',
  'tests/storyboard-edit-sync.test.mts',
  'tests/original-generation-clips.test.mts', 'tests/original-media-timing-policy.test.mts',
  'tests/original-native-timing.test.mts', 'tests/original-native-audio.test.mts', 'tests/original-timing.test.mts',
  'tests/original-audio-integrity.test.mts', 'tests/original-assembly-integrity.test.mts',
  'tests/original-boundary-frames.test.mts', 'tests/original-media-cancellation.test.mts', 'tests/task-failure-logs.test.mts',
];
const integrations = [
  'tests/recreation-session.integration.test.mts', 'tests/recreation-policy.integration.test.mts', 'tests/recreation-options.integration.test.mts',
  'tests/fission-adaptation-summary.integration.test.mts', 'tests/fission-batch-access.integration.test.mts',
  'tests/fission-batches.integration.test.mts', 'tests/fission-storyboard-regeneration.integration.test.mts',
  'tests/fission-video-config.integration.test.mts', 'tests/fission-creative.integration.test.mts',
  'tests/fission-batches-render.integration.test.mts', 'tests/billing.integration.test.mts',
  'tests/original-shot-recovery.integration.test.mts', 'tests/original-native-storyboard.integration.test.mts',
  'tests/original-shot-duration.integration.test.mts', 'tests/original-boundary-checkpoint.integration.test.mts',
  'tests/original-generation-clips.integration.test.mts', 'tests/original-fast-cut.integration.test.mts',
];

export async function verify() {
  const startedAt = new Date().toISOString();
  const output = join(root, 'artifacts', 'recreation-verification', new Date().toISOString().replaceAll(/[:.]/g, '-'));
  await mkdir(output, { recursive: true });
  const stages = ['preflight', 'gate-tests', 'typecheck', 'web-tests', 'server-units', 'server-integrations', 'web-build', 'server-build', 'browser-fixtures', 'browser-session', 'browser-preparation'].map(name => ({ name, status: 'not-run' }));
  let env, config, database, origin, current;
  const secrets = [];
  const redact = text => secrets.reduce((value, secret) => value.replaceAll(secret, '[REDACTED]'), text).replace(/postgres(?:ql)?:[/][/][^\s"']+/g, '[REDACTED_DATABASE_URL]');
  const execute = (command, args) => new Promise((accept, reject) => {
    const child = spawn(command, args, { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    child.stdout.on('data', data => chunks.push(data));
    child.stderr.on('data', data => chunks.push(data));
    child.on('error', reject);
    child.on('close', async code => {
      try {
        const log = redact(Buffer.concat(chunks).toString());
        await writeFile(join(output, current.name + '.log'), log);
        if (code !== 0) throw new Error(`Command failed (exit ${code}); see ${current.name}.log`);
        accept();
      } catch (error) { reject(error); }
    });
  });
  const node = args => execute(process.execPath, args);
  const nodeTests = async (name, files) => {
    const summary = join(output, name + '.jsonl');
    await node(['--import', 'tsx', '--test', '--test-concurrency=1', '--test-reporter=spec', '--test-reporter=./scripts/recreation-test-reporter.mjs', '--test-reporter-destination=stdout', '--test-reporter-destination=' + summary, ...files]);
    const summaries = (await readFile(summary, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    const aggregate = summaries.at(-1);
    if (!aggregate?.success) throw new Error('Node test summary did not report success.');
    current.counts = assertTestCounts(aggregate.counts);
  };
  const actions = {
    preflight: async () => {
      let local = {};
      try { local = parseEnv(await readFile(join(root, '.env'), 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      config = { ...local, ...process.env };
      database = localDatabaseUrl(config.DATABASE_URL);
      origin = localUiOrigin(config.RECREATION_UI_URL ?? 'http://127.0.0.1:5173');
      secrets.push(database, config.DATABASE_URL, new URL(database).password, decodeURIComponent(new URL(database).password));
      secrets.splice(0, secrets.length, ...secrets.filter(Boolean).sort((a, b) => b.length - a.length));
      env = { ...testEnvironment(process.env), DATABASE_URL: database, RECREATION_UI_URL: origin, RECREATION_REPORT_DIR: output };
      for (const key of ['FFMPEG_PATH', 'FFPROBE_PATH']) if (config[key]) env[key] = config[key];
      const response = await fetch(origin + '/recreation', { signal: AbortSignal.timeout(5000), redirect: 'error' });
      if (!response.ok) throw new Error('Local web server is unavailable. Start dev:web on a free port and set RECREATION_UI_URL.');
      if (!process.env.npm_execpath) throw new Error('Run this check with npm run verify:recreation.');
    },
    'gate-tests': () => nodeTests('gate-tests', ['tests/recreation-verification.test.mjs']),
    typecheck: () => node([process.env.npm_execpath, 'run', 'typecheck']),
    'web-tests': async () => {
      const report = join(output, 'web-tests.json');
      await node([require.resolve('vitest/vitest.mjs'), 'run', '--root', 'apps/web', '--maxWorkers=4', '--reporter=default', '--reporter=json', '--outputFile=' + report]);
      const data = JSON.parse(await readFile(report, 'utf8'));
      if (!data.success) throw new Error('Vitest did not report success.');
      current.counts = assertTestCounts({ tests: data.numTotalTests, passed: data.numPassedTests, failed: data.numFailedTests, skipped: data.numPendingTests, todo: data.numTodoTests, cancelled: 0 });
    },
    'server-units': () => nodeTests('server-units', units),
    'server-integrations': () => nodeTests('server-integrations', integrations),
    'web-build': () => node([join(dirname(require.resolve('vite/package.json')), 'bin/vite.js'), 'build', 'apps/web', '--outDir', join(output, 'web-build')]),
    'server-build': () => node([join(dirname(require.resolve('typescript/package.json')), 'bin/tsc'), '-p', 'apps/server/tsconfig.json', '--outDir', join(output, 'server-build')]),
    'browser-fixtures': async () => {
      env.RECREATION_FIXTURE_DIR = output;
      await execute(env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=white:s=320x320', '-frames:v', '1', join(output, 'fixture.png')]);
      await execute(env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x568:rate=12', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(output, 'fixture.mp4')]);
    },
    'browser-session': () => node(['tests/recreation-session.browser.mjs']),
    'browser-preparation': () => node(['tests/recreation-preparation.browser.mjs']),
  };
  try {
    for (current of stages) {
      console.log('[recreation] running ' + current.name);
      const start = Date.now();
      await actions[current.name]();
      current.durationMs = Date.now() - start;
      current.status = 'passed';
      console.log('[recreation] passed ' + current.name);
    }
  } catch (error) {
    current.status = 'failed';
    current.error = redact(error.message);
    console.error('[recreation] ' + current.error);
  }
  const report = { startedAt, finishedAt: new Date().toISOString(), ...verificationReport(stages) };
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log('[recreation] report: ' + join(output, 'report.json'));
  console.log('[recreation] real-model quality: NOT RUN; deployment: NOT VERIFIED');
  return report.technicalStatus === 'passed' ? 0 : 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = await verify();
}
