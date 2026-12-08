import { existsSync, mkdirSync, openSync, closeSync } from 'node:fs';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout } from 'node:timers/promises';
import { S3Client, HeadBucketCommand } from '@aws-sdk/client-s3';
import { loadLocalEnv } from './load-local-env.mjs';
import { isManagedMinioProcess } from './local-minio-process.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const binary = join(root, '.local', 'minio', 'minio.exe');
const data = join(root, '.local', 'minio', 'data');
await loadLocalEnv(root);
const { STORAGE_ENDPOINT, STORAGE_ACCESS_KEY, STORAGE_SECRET_KEY, STORAGE_BUCKET } = process.env;
if (process.env.STORAGE_PROVIDER !== 'minio' || STORAGE_ENDPOINT !== 'http://127.0.0.1:9000') {
  throw new Error('This launcher only manages local MinIO at http://127.0.0.1:9000.');
}
if (!STORAGE_ACCESS_KEY || !STORAGE_SECRET_KEY || !STORAGE_BUCKET) {
  throw new Error('Configure storage credentials and bucket in PostgreSQL before starting MinIO.');
}
const s3 = new S3Client({ endpoint: STORAGE_ENDPOINT, region: process.env.STORAGE_REGION || 'us-east-1',
  forcePathStyle: true, maxAttempts: 1,
  credentials: { accessKeyId: STORAGE_ACCESS_KEY, secretAccessKey: STORAGE_SECRET_KEY } });
async function verifyAccess() {
  await s3.send(new HeadBucketCommand({ Bucket: STORAGE_BUCKET }), { abortSignal: AbortSignal.timeout(2000) });
}
async function isRunning() {
  try { return (await fetch(STORAGE_ENDPOINT + '/minio/health/live', { signal: AbortSignal.timeout(1500) })).ok; }
  catch { return false; }
}
async function repairManagedCredentials(error) {
  if (!process.argv.includes('--repair-managed') || process.platform !== 'win32' || error?.$metadata?.httpStatusCode !== 403) return false;
  if (!existsSync(binary) || !existsSync(join(data, STORAGE_BUCKET))) return false;
  const run = promisify(execFile);
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '[Console]::OutputEncoding=[Text.UTF8Encoding]::new(); $ErrorActionPreference="Stop"; $owner=(Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 9000 -State Listen).OwningProcess; Get-CimInstance Win32_Process -Filter "ProcessId=$owner" | Select-Object ProcessId,ExecutablePath,CommandLine,@{Name="CreationTicks";Expression={$_.CreationDate.Ticks.ToString()}} | ConvertTo-Json -Compress'], { windowsHide: true, timeout: 10000 });
  const current = JSON.parse(stdout.trim());
  if (!isManagedMinioProcess(current, binary, data)) return false;
  await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '$ErrorActionPreference="Stop"; $p=Get-CimInstance Win32_Process -Filter "ProcessId=$env:LD_MINIO_PID"; if (!$p -or $p.ExecutablePath -ne $env:LD_MINIO_EXE -or $p.CommandLine -ne $env:LD_MINIO_COMMAND -or $p.CreationDate.Ticks.ToString() -ne $env:LD_MINIO_CREATED) { throw "MinIO process changed; refusing to stop it" }; Stop-Process -Id $p.ProcessId -ErrorAction Stop'], {
    windowsHide: true, timeout: 10000,
    env: { ...process.env, LD_MINIO_PID: String(current.ProcessId), LD_MINIO_EXE: current.ExecutablePath,
      LD_MINIO_COMMAND: current.CommandLine, LD_MINIO_CREATED: current.CreationTicks },
  });
  for (let attempt = 0; attempt < 40; attempt++) {
    if (!await isRunning()) return true;
    await setTimeout(250);
  }
  throw new Error('Managed MinIO did not stop; refusing to start another instance.');
}
try {
  let ready = false;
  if (await isRunning()) {
    try { await verifyAccess(); ready = true; }
    catch (error) {
      if (!await repairManagedCredentials(error)) throw new Error('MinIO is running but the configured bucket is inaccessible. Check startup credentials/data directory; no files were changed.');
      console.log('Restarting managed MinIO with platform credentials; preserving the existing data directory.');
    }
  }
  if (ready) console.log('Local MinIO is ready; configured bucket access verified.');
  else {
    if (!existsSync(binary) || !existsSync(join(data, STORAGE_BUCKET))) {
      throw new Error('Expected MinIO binary/data bucket not found. Refusing to start with an empty or different data directory.');
    }
    const runtime = join(root, '.local', 'runtime');
    mkdirSync(runtime, { recursive: true });
    const out = openSync(join(runtime, 'minio.stdout.log'), 'a');
    const err = openSync(join(runtime, 'minio.stderr.log'), 'a');
    let child;
    try {
      child = spawn(binary, ['server', data, '--address', '127.0.0.1:9000', '--console-address', '127.0.0.1:9001'], {
        cwd: root, detached: true, windowsHide: true, stdio: ['ignore', out, err],
        env: { ...process.env, MINIO_ROOT_USER: STORAGE_ACCESS_KEY, MINIO_ROOT_PASSWORD: STORAGE_SECRET_KEY },
      });
      await once(child, 'spawn');
      child.unref();
    } finally { closeSync(out); closeSync(err); }
    for (let attempt = 0; attempt < 40; attempt++) {
      try { await verifyAccess(); ready = true; break; } catch { /* Wait for service startup. */ }
      if (child.exitCode !== null) break;
      await setTimeout(250);
    }
    if (!ready) throw new Error('MinIO bucket access failed after startup; check .local/runtime/minio.stderr.log.');
    console.log('Local MinIO started with platform credentials and the existing data directory; bucket access verified.');
  }
} finally { s3.destroy(); }

