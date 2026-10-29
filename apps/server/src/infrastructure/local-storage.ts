import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const launcher = fileURLToPath(new URL('../../../../scripts/ensure-local-minio.mjs', import.meta.url));
let recovery: Promise<boolean> | undefined;
let lastAttempt = 0;

export function isManagedLocalStorage(): boolean {
  return process.platform === 'win32' && process.env.STORAGE_PROVIDER === 'minio'
    && process.env.STORAGE_ENDPOINT === 'http://127.0.0.1:9000'
    && process.env.LOCAL_STORAGE_AUTO_START !== 'false';
}

/** Share recovery across failed requests; never manage remote or unrelated storage. */
export async function ensureLocalObjectStorage(): Promise<boolean> {
  if (!isManagedLocalStorage()) return false;
  if (recovery) return recovery;
  if (Date.now() - lastAttempt < 5000) return false;
  lastAttempt = Date.now();
  recovery = run(process.execPath, [launcher, '--repair-managed'], {
    windowsHide: true, timeout: 30000, env: process.env,
  }).then(() => true).finally(() => { recovery = undefined; });
  return recovery;
}

export async function withLocalStorageRecovery<T>(operation: () => Promise<T>, recover = ensureLocalObjectStorage): Promise<T> {
  try { return await operation(); }
  catch (error) {
    const failure = error as { $metadata?: { httpStatusCode?: number }; code?: string; name?: string };
    const status = failure.$metadata?.httpStatusCode;
    const retryable = status === 403 || (status !== undefined && status >= 500)
      || ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE'].includes(failure.code ?? '')
      || failure.name === 'TimeoutError';
    if (!retryable || !await recover()) throw error;
    return operation();
  }
}
