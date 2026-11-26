import { createHash, createHmac, hkdfSync, timingSafeEqual, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, realpath, rename, unlink } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { HttpError } from './http.js';
import { projectPath } from './project-root.js';

export type ClosureEvent = { sequence: number; userId: string; jobId: string; kind: 'requested' | 'closed'; at: string; previous: string; hash: string };
const keyDerivation = 'settings-hkdf-sha256-v1' as const;
type LegacyLedgerBody = { version: 1; id: string; events: ClosureEvent[] };
type DerivedLedgerBody = { version: 2; id: string; keyDerivation: typeof keyDerivation; events: ClosureEvent[] };
export type ClosureLedger = (LegacyLedgerBody | DerivedLedgerBody) & { signature: string };
export const emptyLedgerHead = '0'.repeat(64);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const hex = /^[0-9a-f]{64}$/;
const maxBytes = 32 * 1024 * 1024;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const signature = (value: unknown, key: string | Buffer) => createHmac('sha256', key).update(JSON.stringify(value)).digest('hex');
const exact = (value: object, keys: string[]) => Object.keys(value).sort().join(',') === [...keys].sort().join(',');

export function ledgerFailure(): never {
  throw new HttpError(503, 'ACCOUNT_CLOSURE_LEDGER_UNAVAILABLE', '账号安全记录暂不可用，请稍后重试或联系平台管理员');
}

export function closureLedgerConfigured() {
  return process.env.NODE_ENV === 'production' || process.env.ACCOUNT_CLOSURE_LEDGER_REQUIRED === 'true'
    || Boolean(process.env.ACCOUNT_CLOSURE_LEDGER_DIR || process.env.ACCOUNT_CLOSURE_LEDGER_ID || process.env.ACCOUNT_CLOSURE_LEDGER_SECRET);
}

function config() {
  const directory = process.env.ACCOUNT_CLOSURE_LEDGER_DIR?.trim();
  const id = process.env.ACCOUNT_CLOSURE_LEDGER_ID?.trim();
  if (!directory || !isAbsolute(directory) || !id || !uuid.test(id)) ledgerFailure();
  return { directory: resolve(directory), id };
}

function legacyKey() {
  const key = process.env.ACCOUNT_CLOSURE_LEDGER_SECRET?.trim();
  if (!key || !/^[A-Za-z0-9_-]{43,}$/.test(key)
    || Buffer.from(key, 'base64url').length < 32
    || ['SETTINGS_ENCRYPTION_KEY', 'EMAIL_VERIFICATION_SECRET', 'EMAIL_VERIFICATION_PREVIOUS_SECRET', 'SMTP_PASS'].some(name => process.env[name]?.trim() === key)) ledgerFailure();
  return key;
}

function derivedKey(id: string) {
  const master = process.env.SETTINGS_ENCRYPTION_KEY?.trim();
  if (!master || Buffer.byteLength(master) < 32 || Buffer.byteLength(master) > 4096
    || master === 'longdao-local-development-settings-key' || /^(.)\1+$/u.test(master)
    || ['EMAIL_VERIFICATION_SECRET', 'EMAIL_VERIFICATION_PREVIOUS_SECRET', 'SMTP_PASS'].some(name => process.env[name]?.trim() === master)) ledgerFailure();
  // These inputs are a versioned storage contract: changing any requires an explicit ledger migration.
  return Buffer.from(hkdfSync('sha256', Buffer.from(master, 'utf8'),
    Buffer.from('longdao:account-closure-ledger:salt:v1:' + id, 'utf8'),
    Buffer.from('longdao:account-closure-ledger:hmac-sha256:v1', 'utf8'), 32));
}

function signingKey(body: LegacyLedgerBody | DerivedLedgerBody) {
  return body.version === 1 ? legacyKey() : derivedKey(body.id);
}

async function safeDirectory(create = false) {
  const settings = config();
  const project = await realpath(projectPath());
  if (create) {
    // Check the real parent before creating anything; keep this outside release/database backup roots.
    const parent = await realpath(resolve(settings.directory, '..'));
    if (!outside(project, join(parent, settings.directory.split(/[\\/]/).at(-1)!))) ledgerFailure();
    await mkdir(settings.directory, { mode: 0o700 });
  }
  const directory = await realpath(settings.directory);
  if ((await lstat(settings.directory)).isSymbolicLink() || !outside(project, directory)) ledgerFailure();
  return { ...settings, directory };
}

function outside(parent: string, target: string) {
  const path = relative(parent, target);
  return Boolean(path) && (path === '..' || path.startsWith('..\\') || path.startsWith('../') || isAbsolute(path));
}

function verify(value: any, id: string): ClosureLedger {
  if (!value || typeof value !== 'object' || ![1, 2].includes(value.version)
    || !exact(value, value.version === 1 ? ['version', 'id', 'events', 'signature'] : ['version', 'id', 'keyDerivation', 'events', 'signature'])
    || (value.version === 2 && value.keyDerivation !== keyDerivation)
    || value.id !== id || !Array.isArray(value.events) || !hex.test(value.signature)) ledgerFailure();
  let previous = emptyLedgerHead;
  const seen = new Set<string>();
  const jobs = new Map<string, string>();
  for (const [index, event] of value.events.entries()) {
    if (!event || !exact(event, ['sequence', 'userId', 'jobId', 'kind', 'at', 'previous', 'hash'])
      || event.sequence !== index + 1 || !uuid.test(event.userId) || !uuid.test(event.jobId)
      || !['requested', 'closed'].includes(event.kind) || typeof event.at !== 'string'
      || !Number.isFinite(Date.parse(event.at)) || new Date(event.at).toISOString() !== event.at
      || event.previous !== previous || !hex.test(event.hash)) ledgerFailure();
    const { hash, ...body } = event;
    if (digest(body) !== hash || seen.has(event.userId + ':' + event.kind)
      || (jobs.has(event.userId) && jobs.get(event.userId) !== event.jobId)
      || (event.kind === 'requested' && seen.has(event.userId + ':closed'))) ledgerFailure();
    seen.add(event.userId + ':' + event.kind);
    jobs.set(event.userId, event.jobId);
    previous = hash;
  }
  const body: LegacyLedgerBody | DerivedLedgerBody = value.version === 1
    ? { version: 1, id, events: value.events }
    : { version: 2, id, keyDerivation, events: value.events };
  const expected = signature(body, signingKey(body));
  if (!timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(value.signature, 'hex'))) ledgerFailure();
  return value;
}

async function read(settings: Awaited<ReturnType<typeof safeDirectory>>) {
  const file = join(settings.directory, 'closures.json');
  const stat = await lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) ledgerFailure();
  const text = await readFile(file, 'utf8');
  if (Buffer.byteLength(text) > maxBytes) ledgerFailure();
  return verify(JSON.parse(text), settings.id);
}

export async function readClosureLedger(): Promise<ClosureLedger | null> {
  if (!closureLedgerConfigured()) return null;
  try { return await read(await safeDirectory()); } catch { return ledgerFailure(); }
}

async function persist(settings: Awaited<ReturnType<typeof safeDirectory>>, events: ClosureEvent[], version: 1 | 2 = 2): Promise<ClosureLedger> {
  const body: LegacyLedgerBody | DerivedLedgerBody = version === 1
    ? { version: 1, id: settings.id, events }
    : { version: 2, id: settings.id, keyDerivation, events };
  const value = { ...body, signature: signature(body, signingKey(body)) };
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text) > maxBytes) ledgerFailure();
  const temp = join(settings.directory, '.write-' + randomUUID());
  try {
    const file = await open(temp, 'wx', 0o600);
    try { await file.writeFile(text); await file.sync(); } finally { await file.close(); }
    await rename(temp, join(settings.directory, 'closures.json'));
    // Windows does not expose directory fsync; independent durable volume/backups remain an operational gate.
    try {
      const directory = await open(settings.directory, 'r');
      try { await directory.sync(); } finally { await directory.close(); }
    } catch (error) {
      if (process.platform !== 'win32' || !['EPERM', 'EISDIR', 'EINVAL', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    }
    return value;
  } finally { await unlink(temp).catch(() => undefined); }
}

export async function initializeClosureLedger() {
  try {
    // Validate before creating a directory so a misconfigured initialization can be retried.
    derivedKey(config().id);
    const settings = await safeDirectory(true);
    return await persist(settings, []);
  } catch { return ledgerFailure(); }
}

// Call only under the database lifecycle advisory lock. A stale filesystem lock fails closed.
export async function appendClosureEvent(userId: string, jobId: string, kind: ClosureEvent['kind']) {
  if (!closureLedgerConfigured()) return null;
  try {
    if (!uuid.test(userId) || !uuid.test(jobId) || !['requested', 'closed'].includes(kind)) ledgerFailure();
    const settings = await safeDirectory();
    const lockPath = join(settings.directory, '.writer.lock');
    const lock = await open(lockPath, 'wx', 0o600);
    try {
      const current = await read(settings);
      if (current.events.some(event => event.userId === userId && event.jobId !== jobId)) ledgerFailure();
      const existing = current.events.find(event => event.userId === userId && event.kind === kind);
      if (existing) {
        if (existing.jobId !== jobId) ledgerFailure();
        return current;
      }
      if (kind === 'requested' && current.events.some(event => event.userId === userId && event.kind === 'closed')) ledgerFailure();
      const event = { sequence: current.events.length + 1, userId, jobId, kind, at: new Date().toISOString(), previous: current.events.at(-1)?.hash ?? emptyLedgerHead };
      return await persist(settings, [...current.events, { ...event, hash: digest(event) }], current.version);
    } finally { await lock.close(); await unlink(lockPath); }
  } catch { return ledgerFailure(); }
}
