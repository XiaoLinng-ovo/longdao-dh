import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRelease } from '../scripts/production-artifacts.mjs';

const exec = promisify(execFile);
const projectRoot = fileURLToPath(new URL('../', import.meta.url));

test('logon recovery plan stays read-only and rejects mismatched or blocked gates', { skip: process.platform !== 'win32', timeout: 120000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'autostart-plan-'));
  try {
    const server = join(directory, 'server'), web = join(directory, 'build-plan');
    await mkdir(server); await mkdir(web);
    await writeFile(join(server, 'index.js'), 'export {};');
    await writeFile(join(web, 'index.html'), '<h1>Plan fixture</h1>');
    const release = await createRelease({ sourceServerDir: server, sourceWebDir: web,
      destination: join(directory, 'release'), id: 'autostart-plan-fixture', projectRoot });
    const gatePath = join(directory, 'gate.json');
    // Test-only approval; it never authorizes a real deployment or task installation.
    const gate = { status: 'passed', release: release.id, releaseDigest: release.digest,
      blockers: [], checkedAt: new Date().toISOString() };
    const plan = () => exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', join(projectRoot, 'scripts/production-autostart.ps1'), '-Mode', 'Plan',
      '-Manifest', release.manifestPath, '-Gate', gatePath, '-NodePath', process.execPath],
    { cwd: projectRoot, windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024 });
    await writeFile(gatePath, JSON.stringify(gate));
    const report = JSON.parse((await plan()).stdout);
    assert.equal(report.installed, false); assert.equal(report.started, false);
    assert.equal(report.trigger, 'Current-user logon');
    for (const change of [{ release: 'other-release' }, { blockers: ['STORAGE_OBJECTS_NOT_HEALTHY'] },
      { status: 'blocked' }, { blockers: undefined }]) {
      await writeFile(gatePath, JSON.stringify({ ...gate, ...change }));
      await assert.rejects(plan(), error => error.stderr?.includes('FRESH_MATCHING_RELEASE_GATE_REQUIRED'));
    }
  } finally { await rm(directory, { recursive: true }); }
});
