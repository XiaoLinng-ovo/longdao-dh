import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const builds = resolve(root, '.local/public-web-builds');
mkdirSync(builds, { recursive: true });
const output = mkdtempSync(resolve(builds, 'build-'));
const vite = resolve(root, 'node_modules/vite/bin/vite.js');
const result = spawnSync(process.execPath, [vite, 'build', '--outDir', output, '--emptyOutDir'], {
  cwd: resolve(root, 'apps/web'),
  env: { ...process.env, VITE_API_MODE: 'server', VITE_API_BASE_URL: 'same-origin', VITE_PUBLIC_WEB_BUILD_ID: output.split(/[\\/]/).at(-1) },
  stdio: 'inherit',
});
if (result.error) throw result.error;
if (result.status === 0) {
  const manifest = resolve(root, '.local/public-web-active.json');
  const next = manifest + '.' + process.pid + '.tmp';
  const previous = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')).dist : null;
  writeFileSync(next, JSON.stringify({ dist: output, previous }) + '\n');
  renameSync(next, manifest);
  console.log('Public build ready:', output);
}
process.exitCode = result.status ?? 1;
