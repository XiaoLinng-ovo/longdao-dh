import { spawn, type ChildProcess } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { buyinCollectorRoot, buyinRuntimePath } from '../infrastructure/project-root.js';
import { createInterface } from 'node:readline';
import { requireBuyinCategory } from './buyin-categories.js';
import { commitBuyinProduct, recordSkippedBuyinProduct } from './buyin-product-delivery.js';
import { archiveCollectedPluginVideos, reconcileCollectedPluginVideos } from './product-video-archive.js';
import { archiveVideoDiagnostic, collectorVideoDiagnostic, unconfirmedVideoDiagnostic, type PluginVideoDiagnostic } from './buyin-video-diagnostics.js';
import type { PoolClient } from 'pg';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { redactFailureText } from '../infrastructure/task-failure-record.js';
import { buyinMonitor, parseBuyinMonitorLine } from './buyin-monitor.js';
import { recordMonitor } from '../infrastructure/platform-monitor.js';
import { buyinBrowserLogins } from './buyin-browser-login.js';
import { acquireDedicatedBrowser, dedicatedBrowserBusy, pluginBrowserEndpoint, buyinPluginDownloadsEnabled, readPluginExtensionId } from './buyin-plugin-browser.js';
export { pluginBrowserEndpoint } from './buyin-plugin-browser.js';

const ACTIVE_STATUSES = ['queued', 'running', 'importing', 'paused'] as const;
const INTERRUPTED_STATUSES = ['queued', 'running', 'importing'] as const;
const MAX_LOG_LENGTH = 16_000;
const DEFAULT_TIMEOUT_MS = 90 * 60_000;
const PLUGIN_RECONCILE_CONCURRENCY = 2;
const activeCollectorChildren = new Map<string, ChildProcess>();
const activeCollectionExecutions = new Map<string, Promise<void>>();
const pausedCollectionRuns = new Set<string>();

export type BuyinCollectionStatus = 'queued' | 'running' | 'importing' | 'paused' | 'succeeded' | 'partial' | 'failed' | 'cancelled';
export type BuyinCollectionSourceMode = 'official_api' | 'browser_legacy';
export type BuyinCollectionTimeRange = '3' | '4';
export type BuyinCollectionConfig = {
  deliveryMode?: 'per-product-v1';
  industries: string;
  subcategories: string;
  productsPerTarget: number;
  videosPerProduct: number;
  creatorLevel: string;
  timeRanges: BuyinCollectionTimeRange[];
  sort: '1' | '2';
  refreshList: boolean;
};

export const DEFAULT_BUYIN_COLLECTION_CONFIG: BuyinCollectionConfig = {
  industries: 'all',
  subcategories: 'all',
  productsPerTarget: 20,
  videosPerProduct: 20,
  creatorLevel: '3',
  timeRanges: ['3', '4'],
  sort: '2',
  refreshList: true,
};

type RunRow = {
  id: string;
  workspaceId: string;
  requestedBy: string | null;
  triggerSource: 'manual' | 'schedule';
  sourceMode: BuyinCollectionSourceMode;
  connectionId: string | null;
  authorizationSubjectId: string | null;
  status: BuyinCollectionStatus;
  config: BuyinCollectionConfig;
  outputDirectory: string | null;
  exitCode: number | null;
  importSummary: Record<string, unknown> | null;
  errorMessage: string | null;
  logExcerpt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

type ScheduleRow = {
  workspaceId: string;
  enabled: boolean;
  dailyHour: number;
  config: BuyinCollectionConfig;
  nextRunAt: string | null;
  updatedAt: string;
};

type RunDatabaseRow = Omit<RunRow, 'config' | 'importSummary'> & {
  config: unknown;
  importSummary: unknown;
};

type ScheduleDatabaseRow = Omit<ScheduleRow, 'config'> & { config: unknown };



type BuyinVideoArchiveConfig = {
  enabled: boolean;
  browserQueue: boolean;
  root: string;
  localRoot?: string;
  dysyncUrl?: string;
  download: boolean;
  limit?: number;
  confirmedRights: boolean;
  serviceUserId?: string;
};

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function asBoundedInteger(value: unknown, fallback: number, minimum: number, maximum: number) {
  return typeof value === 'number' && Number.isInteger(value) && value >= minimum && value <= maximum ? value : fallback;
}

function asLimitedText(value: unknown, fallback: string, maximum = 200) {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= maximum ? value.trim() : fallback;
}

export function normalizeBuyinCollectionConfig(value: unknown): BuyinCollectionConfig {
  const input = asObject(value);
  const requestedRanges = Array.isArray(input.timeRanges)
    ? input.timeRanges.filter((item): item is BuyinCollectionTimeRange => item === '3' || item === '4')
    : [];
  const legacyTimeRange = input.timeRange === '3' || input.timeRange === '4' ? input.timeRange : undefined;
  const selectedRanges: BuyinCollectionTimeRange[] = requestedRanges.length
    ? requestedRanges
    : legacyTimeRange
      ? [legacyTimeRange]
      : DEFAULT_BUYIN_COLLECTION_CONFIG.timeRanges;
  const timeRanges: BuyinCollectionTimeRange[] = [...new Set(selectedRanges)];
  const sort = input.sort === '1' || input.sort === '2' ? input.sort : DEFAULT_BUYIN_COLLECTION_CONFIG.sort;
  return {
    ...(input.deliveryMode === 'per-product-v1' ? { deliveryMode: 'per-product-v1' as const } : {}),
    industries: asLimitedText(input.industries, DEFAULT_BUYIN_COLLECTION_CONFIG.industries),
    subcategories: asLimitedText(input.subcategories, DEFAULT_BUYIN_COLLECTION_CONFIG.subcategories),
    productsPerTarget: asBoundedInteger(input.productsPerTarget, DEFAULT_BUYIN_COLLECTION_CONFIG.productsPerTarget, 1, 100),
    videosPerProduct: asBoundedInteger(input.videosPerProduct, DEFAULT_BUYIN_COLLECTION_CONFIG.videosPerProduct, 1, 100),
    creatorLevel: asLimitedText(input.creatorLevel, DEFAULT_BUYIN_COLLECTION_CONFIG.creatorLevel, 20),
    timeRanges,
    sort,
    refreshList: typeof input.refreshList === 'boolean' ? input.refreshList : DEFAULT_BUYIN_COLLECTION_CONFIG.refreshList,
  };
}






function runFromRow(row: RunDatabaseRow): RunRow {
  return { ...row, config: normalizeBuyinCollectionConfig(row.config), importSummary: row.importSummary ? asObject(row.importSummary) : null };
}

function scheduleFromRow(row: ScheduleDatabaseRow): ScheduleRow {
  return { ...row, config: normalizeBuyinCollectionConfig(row.config) };
}

function collectorEnabled() {
  return process.env.BUYIN_COLLECTOR_ENABLED?.trim().toLowerCase() === 'true';
}

function collectorRunsRoot() {
  return resolve(process.env.BUYIN_COLLECTOR_RUNS_DIR?.trim() || 'incoming/buyin-collector');
}

function collectorTimeoutMs() {
  const value = Number(process.env.BUYIN_COLLECTOR_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS);
  return Number.isFinite(value) && value >= 60_000 && value <= 12 * 60 * 60_000 ? value : DEFAULT_TIMEOUT_MS;
}

function pluginUploadTimeoutMs() {
  const value = Number(process.env.BUYIN_COLLECTOR_UPLOAD_TIMEOUT_MS);
  return Number.isInteger(value) && value >= 1_000 && value <= 600_000 ? value : 120_000;
}

export function readBuyinVideoArchiveConfig(environment: NodeJS.ProcessEnv = process.env): BuyinVideoArchiveConfig {
  return {
    enabled: environmentFlag(environment.BUYIN_COLLECTOR_VIDEO_ARCHIVE_ENABLED),
    browserQueue: environmentFlag(environment.BUYIN_COLLECTOR_VIDEO_ARCHIVE_BROWSER_QUEUE),
    root: resolve(environment.BUYIN_COLLECTOR_VIDEO_ARCHIVE_ROOT?.trim() || 'incoming/buyin-media'),
    localRoot: environment.BUYIN_COLLECTOR_VIDEO_ARCHIVE_LOCAL_ROOT?.trim() || undefined,
    dysyncUrl: environment.BUYIN_COLLECTOR_VIDEO_ARCHIVE_DYSYNC_URL?.trim() || undefined,
    download: environmentFlag(environment.BUYIN_COLLECTOR_VIDEO_ARCHIVE_DOWNLOAD),
    limit: environmentPositiveInteger(environment.BUYIN_COLLECTOR_VIDEO_ARCHIVE_LIMIT),
    confirmedRights: environmentFlag(environment.BUYIN_COLLECTOR_VIDEO_ARCHIVE_CONFIRMED_RIGHTS),
    serviceUserId: environment.BUYIN_COLLECTOR_VIDEO_ARCHIVE_USER_ID?.trim() || undefined,
  };
}

function environmentFlag(value: string | undefined) { return value?.trim().toLowerCase() === 'true'; }
function environmentPositiveInteger(value: string | undefined) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : undefined;
}



async function assertCollectorAvailable(outputDirectory = collectorRunsRoot()) {
  if (!collectorEnabled()) throw new Error('BUYIN_COLLECTOR_DISABLED');
  const root = await buyinCollectorRoot();
  const files = [join(root, 'buyin_hot_video.py'), buyinRuntimePath('scripts', 'buyin-single-product-collector.py')];
  if (process.env.BUYIN_COLLECTOR_REQUIRE_WEB_LOGIN !== 'false') files.push(buyinRuntimePath('scripts', 'buyin-browser-login.py'));
  for (const file of files) {
    try {
      if (!(await stat(file)).isFile()) throw new Error();
      await access(file, constants.R_OK);
    } catch { throw new Error('BUYIN_COLLECTOR_FILES_UNAVAILABLE'); }
  }
  try {
    await mkdir(outputDirectory, { recursive: true });
    const probe = await mkdtemp(join(outputDirectory, '.write-check-'));
    await rm(probe, { recursive: true });
  } catch { throw new Error('BUYIN_COLLECTOR_OUTPUT_NOT_WRITABLE'); }
  return root;
}



export function nextShanghaiRun(dailyHour: number, now = new Date()) {
  const china = new Date(now.getTime() + 8 * 60 * 60_000);
  let result = new Date(Date.UTC(china.getUTCFullYear(), china.getUTCMonth(), china.getUTCDate(), dailyHour - 8));
  if (result.getTime() <= now.getTime()) result = new Date(result.getTime() + 24 * 60 * 60_000);
  return result;
}

function shanghaiDate(value: string) {
  return new Date(new Date(value).getTime() + 8 * 60 * 60_000).toISOString().slice(0, 10);
}

async function getRun(runId: string) {
  const result = await query<RunDatabaseRow>(`SELECT id, workspace_id AS "workspaceId", requested_by AS "requestedBy", trigger_source AS "triggerSource",
      source_mode AS "sourceMode", connection_id AS "connectionId", authorization_subject_id AS "authorizationSubjectId", status,
      config, output_directory AS "outputDirectory", exit_code AS "exitCode", import_summary AS "importSummary", error_message AS "errorMessage",
      log_excerpt AS "logExcerpt", started_at AS "startedAt", finished_at AS "finishedAt", created_at AS "createdAt", updated_at AS "updatedAt"
    FROM buyin_collection_runs WHERE id=$1`, [runId]);
  return result?.rows[0] ? runFromRow(result.rows[0]) : undefined;
}

async function updateRun(runId: string, fields: { status?: BuyinCollectionStatus; outputDirectory?: string | null; exitCode?: number | null; importSummary?: Record<string, unknown>; errorMessage?: string | null; logExcerpt?: string; started?: boolean; finished?: boolean }) {
  if (pausedCollectionRuns.has(runId)) return 0;
  const set: string[] = ['updated_at=now()'];
  const values: unknown[] = [];
  const addValue = (expression: string, value: unknown) => {
    values.push(value);
    set.push(`${expression}=$${values.length}`);
  };
  if (fields.status) addValue('status', fields.status);
  if (fields.outputDirectory !== undefined) addValue('output_directory', fields.outputDirectory);
  if (fields.exitCode !== undefined) addValue('exit_code', fields.exitCode);
  if (fields.importSummary !== undefined) addValue('import_summary', JSON.stringify(fields.importSummary));
  if (fields.errorMessage !== undefined) addValue('error_message', fields.errorMessage);
  if (fields.logExcerpt !== undefined) addValue('log_excerpt', fields.logExcerpt.slice(-MAX_LOG_LENGTH));
  if (fields.started) set.push('started_at=COALESCE(started_at,now())');
  if (fields.finished) set.push('finished_at=now()');
  values.push(runId);
  const result = await query(`UPDATE buyin_collection_runs SET ${set.join(',')} WHERE id=$${values.length} AND status NOT IN ('paused','cancelled')`, values);
  return result?.rowCount ?? 0;
}

async function queueBuyinCollectionRun(client: PoolClient, workspaceId: string, requestedBy: string | null, baseConfig: BuyinCollectionConfig, triggerSource: 'manual' | 'schedule') {
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`buyin-collection:${workspaceId}`]);
  const active = await client.query<{ id: string }>(`SELECT id FROM buyin_collection_runs WHERE workspace_id=$1 AND status = ANY($2::text[]) LIMIT 1 FOR UPDATE`, [workspaceId, ACTIVE_STATUSES]);
  if (active.rowCount) throw new Error('BUYIN_COLLECTION_ALREADY_RUNNING');
  requireBuyinCategory(baseConfig);
  const config = { ...baseConfig, deliveryMode: 'per-product-v1' as const };

  const inserted = await client.query<RunDatabaseRow>(`INSERT INTO buyin_collection_runs(workspace_id,requested_by,trigger_source,source_mode,status,config)
    VALUES($1,$2,$3,'browser_legacy','queued',$4::jsonb)
    RETURNING id, workspace_id AS "workspaceId", requested_by AS "requestedBy", trigger_source AS "triggerSource",
      source_mode AS "sourceMode", connection_id AS "connectionId", authorization_subject_id AS "authorizationSubjectId", status, config,
      output_directory AS "outputDirectory", exit_code AS "exitCode", import_summary AS "importSummary", error_message AS "errorMessage",
      log_excerpt AS "logExcerpt", started_at AS "startedAt", finished_at AS "finishedAt", created_at AS "createdAt", updated_at AS "updatedAt"`,
  [workspaceId, requestedBy, triggerSource, JSON.stringify(config)]);
  return runFromRow(inserted.rows[0]);
}

function runCommand(root: string, config: BuyinCollectionConfig, destination: string, batchDate: string, loginEndpoint?: string, pluginDownloads = false) {
  const moduleRoot = buyinRuntimePath();
  const args = [join(moduleRoot, 'scripts', 'buyin-single-product-collector.py'),
    '--collector-root', root, '--config', JSON.stringify(config), '--out-dir', destination, '--batch-date', batchDate];
  const cdpUrl = loginEndpoint || process.env.BUYIN_COLLECTOR_CDP_URL?.trim();
  if (cdpUrl) args.push('--cdp-url', cdpUrl);
  if (process.env.BUYIN_COLLECTOR_HEADLESS?.trim().toLowerCase() === 'true') args.push('--headless');
  if (pluginDownloads) args.push('--plugin-downloads');
  return { executable: process.env.BUYIN_COLLECTOR_PYTHON?.trim() || (process.platform === 'win32' ? 'py' : 'python3'), args };
}

async function executeProductProcess(run: RunRow, executable: string, args: string[], cwd: string, onLog: (log: string) => void,
  pluginArchive?: { runDirectory: string; userId: string; diagnostics: Map<string, PluginVideoDiagnostic> }) {
  const child = spawn(executable, args, { cwd, shell: false, windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' } });
  activeCollectorChildren.set(run.id, child);
  let log = '';
  let protocolError: Error | undefined;
  let lineBytes = 0;
  let done = false;
  let doneCount = -1;
  let doneSkipped = 0;
  let emptyPeriods: BuyinCollectionConfig['timeRanges'] = [];
  const notifiedVideos = new Map<string, boolean>();
  const videoLimit = run.config.productsPerTarget * run.config.videosPerProduct * run.config.timeRanges.length;
  const diagnosticKey = (productId: string, videoId: string) => `${productId}/${videoId}`;
  const rememberFailure = (failure: PluginVideoDiagnostic, fallback = false) => {
    const key = diagnosticKey(failure.productId, failure.videoId);
    const diagnostics = pluginArchive!.diagnostics;
    if (!fallback || !diagnostics.has(key)) buyinMonitor(run.id,{category:failure.code.startsWith('archive-')?'file':'business',severity:'error',code:failure.code,stage:'video-failure',videoId:failure.videoId,message:failure.conclusion,suggestion:failure.check,details:{...failure.evidence,productId:failure.productId}});
    if (diagnostics.has(key) ? !fallback : diagnostics.size < videoLimit) diagnostics.set(key, failure);
  };
  const clearFailure = (productId: string, videoId: string) => pluginArchive!.diagnostics.delete(diagnosticKey(productId, videoId));
  const storageTimeoutMs = pluginUploadTimeoutMs();
  const appendLog = (line: string) => { log = (log + line).slice(-MAX_LOG_LENGTH); };
  const reportPluginReady = (ready?: number) => query(`UPDATE buyin_collection_runs SET import_summary=COALESCE(import_summary,'{}'::jsonb) ||
    jsonb_build_object('pluginReady',COALESCE($2::int,COALESCE((import_summary->>'pluginReady')::int,0)+1)),
    updated_at=now() WHERE id=$1 AND (status='running' OR ($2::int IS NULL AND status='paused'))`, [run.id, ready ?? null]);
  const reconcile = () => reconcileCollectedPluginVideos({ ...pluginArchive!, runId: run.id, workspaceId: run.workspaceId,
    concurrency: PLUGIN_RECONCILE_CONCURRENCY, storageTimeoutMs,
    isPaused: async () => Boolean(protocolError) || await isCollectionRunPaused(run.id),
    onReady: (productId,videoId)=>{clearFailure(productId,videoId);buyinMonitor(run.id,{category:'file',stage:'reconcile',code:'VIDEO_BIND_CONFIRMED',videoId,details:{productId}});},
    onFailure: (productId, videoId, reason, stage, error) => {
      if (stage) {
        rememberFailure(archiveVideoDiagnostic(productId, videoId, stage, error));
        appendLog(`[插件入库] ${productId}/${videoId}: ${reason}\n`);
      } else {
        const archived = notifiedVideos.has(diagnosticKey(productId, videoId));
        rememberFailure(archived ? archiveVideoDiagnostic(productId, videoId, 'archive-file', { code: 'ENOENT' })
          : unconfirmedVideoDiagnostic(productId, videoId), true);
      }
    } });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const closed = new Promise<number | null>((resolveClose) => {
    child.once('error', (error) => { protocolError = error; });
    child.once('close', resolveClose);
  });
  let stderrLine = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    appendLog(chunk);
    const parts=(stderrLine+chunk).split(/\r?\n/);
    stderrLine=parts.pop()!.slice(-4096);
    for(const line of parts){const event=parseBuyinMonitorLine(line);if(event)recordMonitor({...event,taskId:run.id});}
  });
  child.stdout.on('data', (chunk: Buffer) => {
    for (const byte of chunk) {
      lineBytes = byte === 10 ? 0 : lineBytes + 1;
      if (lineBytes > 2_000_000) { protocolError = new Error('BUYIN_PROTOCOL_MESSAGE_TOO_LARGE'); child.kill(); break; }
    }
  });
  child.stdin.on('error', (error) => { protocolError = error; child.kill(); });
  const timer = setTimeout(() => { protocolError = new Error('BUYIN_COLLECTOR_TIMEOUT'); buyinMonitor(run.id,{category:'alert',severity:'error',code:'BUYIN_COLLECTOR_TIMEOUT',stage:'collector',details:{timeoutMs:collectorTimeoutMs()}});child.kill(); }, collectorTimeoutMs());
  try {
    for await (const line of lines) {
      if (protocolError) throw protocolError;
      if (done) throw new Error('BUYIN_PROTOCOL_AFTER_DONE');
      const message = JSON.parse(line);
      if (message.type === 'done' && Number.isInteger(message.products) && message.products >= 0) {
        done = true;
        doneCount = message.products;
        doneSkipped = message.skipped ?? 0;
        if (!Number.isInteger(doneSkipped) || doneSkipped < 0) throw new Error('BUYIN_INVALID_SKIP_COUNT');
        if (message.emptyPeriods !== undefined) {
          const values: unknown = message.emptyPeriods;
          if (!Array.isArray(values) || values.length > run.config.timeRanges.length ||
              values.some(period => !run.config.timeRanges.includes(period)) || new Set(values).size !== values.length ||
              (values.length === run.config.timeRanges.length && (doneCount !== 0 || doneSkipped !== 0))) {
            throw new Error('BUYIN_INVALID_EMPTY_PERIODS');
          }
          emptyPeriods = values;
        }
      } else if (message.type === 'plugin-repair-plan' && pluginArchive) {
        const { products, ready } = await reconcile();
        if (await isCollectionRunPaused(run.id)) throw new Error('BUYIN_COLLECTION_NOT_RUNNING');
        await reportPluginReady(ready);
        if (await isCollectionRunPaused(run.id)) throw new Error('BUYIN_COLLECTION_NOT_RUNNING');
        child.stdin.write(JSON.stringify({ type: 'plugin-repair-plan', products }) + '\n');
      } else if ((message.type === 'plugin-video-ready' || message.type === 'plugin-video-failed') && pluginArchive) {
        const { productId, videoId } = message;
        if (typeof productId !== 'string' || !/^\d{1,25}$/.test(productId) ||
            typeof videoId !== 'string' || !/^\d{10,25}$/.test(videoId)) throw new Error('BUYIN_INVALID_PLUGIN_VIDEO');
        const key = diagnosticKey(productId, videoId);
        if (message.type === 'plugin-video-failed') {
          if (!notifiedVideos.has(key)) rememberFailure(collectorVideoDiagnostic(productId, videoId, message.code, message.status));
          continue;
        }
        const acknowledge = (archived: boolean) => child.stdin.write(JSON.stringify({ type: 'plugin-video-ack', productId, videoId, archived }) + '\n');
        if (await isCollectionRunPaused(run.id)) throw new Error('BUYIN_COLLECTION_NOT_RUNNING');
        const prior = notifiedVideos.get(key);
        if (prior !== undefined) { acknowledge(prior); continue; }
        if (notifiedVideos.size >= videoLimit) {
          throw new Error('BUYIN_PLUGIN_VIDEO_LIMIT_EXCEEDED');
        }
        buyinMonitor(run.id,{category:'file',stage:'verify',code:'VIDEO_READY_FOR_ARCHIVE',videoId,details:{productId}});
        clearFailure(productId, videoId);
        let archived = false;
        try {
          const pending = await archiveCollectedPluginVideos({ ...pluginArchive, runId: run.id, workspaceId: run.workspaceId,
            productId, videoIds: [videoId], storageTimeoutMs,
            onStage: (id,stage,bytes)=>buyinMonitor(run.id,{category:'file',stage,code:stage==='archive-file'?'ARCHIVE_FILE_READ':'VIDEO_INGEST_STAGE',videoId:id,details:{productId,bytes}}),
            onFailure: (id, reason, stage, error) => {
              rememberFailure(archiveVideoDiagnostic(productId, id, stage, error));
              appendLog(`[插件入库] ${productId}/${id}: ${reason}\n`);
            } });
          if (!pending) {
            await reportPluginReady();
            archived = true;
            buyinMonitor(run.id,{category:'file',stage:'bind',code:'VIDEO_UPLOAD_AND_BIND_CONFIRMED',videoId,details:{productId}});
          }
        } catch (error) {
          rememberFailure(archiveVideoDiagnostic(productId, videoId, 'job', error));
          appendLog(`[插件入库] ${key}: ${error instanceof Error ? error.message : '归档失败'}\n`);
        }
        notifiedVideos.set(key, archived);
        if (protocolError) throw protocolError;
        if (await isCollectionRunPaused(run.id)) throw new Error('BUYIN_COLLECTION_NOT_RUNNING');
        acknowledge(archived);
      } else {
        const receipt = message.type === 'skipped'
          ? await recordSkippedBuyinProduct(run.id, run.workspaceId, run.config, message)
          : await commitBuyinProduct(run.id, run.workspaceId, run.config, message);
        buyinMonitor(run.id,{category:'business',stage:'product-commit',code:message.type==='skipped'?'PRODUCT_SKIPPED':'PRODUCT_COMMITTED',severity:message.type==='skipped'?'warning':'info',details:{productId:receipt.productId}});
        if (await isCollectionRunPaused(run.id)) throw new Error('BUYIN_COLLECTION_NOT_RUNNING');
        child.stdin.write(JSON.stringify({ type: 'ack', productId: receipt.productId }) + '\n');
      }
    }
    const exitCode = await closed;
    if(exitCode!==0&&!pausedCollectionRuns.has(run.id))buyinMonitor(run.id,{category:'alert',stage:'collector-exit',severity:'error',code:'BUYIN_COLLECTOR_ABNORMAL_EXIT',details:{exitCode}});
    if (protocolError) throw protocolError;
    if (exitCode !== 0 || !done) throw new Error('BUYIN_COLLECTOR_INCOMPLETE: ' + log);
    const count = await query<{ count: number }>('SELECT count(*)::int AS count FROM buyin_collection_receipts WHERE run_id=$1', [run.id]);
    if (count?.rows[0]?.count !== doneCount) throw new Error('BUYIN_RECEIPT_COUNT_MISMATCH');
    const finalRun = await getRun(run.id);
    if (Number(finalRun?.importSummary?.skippedCount ?? 0) !== doneSkipped) throw new Error('BUYIN_SKIP_COUNT_MISMATCH');
    const pluginReady = pluginArchive ? (await reconcile()).ready : undefined;
    if (protocolError) throw protocolError;
    const pluginPending = pluginReady === undefined ? 0 : Math.max(0, Number(finalRun?.importSummary?.committedVideos ?? 0) - pluginReady);
    return { pluginPending, pluginReady, emptyPeriods };
  } catch (error) {
    child.kill();
    await closed;
    throw error;
  } finally {
    clearTimeout(timer);
    lines.close();
    if (activeCollectorChildren.get(run.id) === child) activeCollectorChildren.delete(run.id);
    onLog(log.split('\n').map(line => redactFailureText(line)).join('\n'));
  }
}

export function stopBuyinCollectionProcesses() {
  for (const child of activeCollectorChildren.values()) child.kill();
  activeCollectorChildren.clear();
}



async function isCollectionRunPaused(runId: string) {
  if (pausedCollectionRuns.has(runId)) return true;
  const result = await query<{ status: BuyinCollectionStatus }>('SELECT status FROM buyin_collection_runs WHERE id=$1', [runId]);
  return ['paused', 'cancelled'].includes(result?.rows[0]?.status ?? '');
}

async function executeBuyinCollectionRunInternal(runId: string) {
  const run = await getRun(runId);
  if (!run || run.status !== 'queued') return;
  if (run.sourceMode !== 'browser_legacy') {
    await updateRun(runId, { status: 'failed', errorMessage: 'BUYIN_OFFICIAL_EXECUTOR_NOT_CONFIGURED', finished: true });
    return;
  }
  if (run.config.deliveryMode !== 'per-product-v1') {
    await updateRun(runId, { status: 'paused', errorMessage: '旧批量任务已保留，请结束后重新选择二级类目。' });
    return;
  }
  const claimed = await query(`UPDATE buyin_collection_runs SET status='running',started_at=COALESCE(started_at,now()),updated_at=now()
    WHERE id=$1 AND status='queued' RETURNING id`, [runId]);
  if (!claimed?.rowCount) return;
  let login: ReturnType<typeof buyinBrowserLogins.acquire> | undefined;
  let loginExpired = false;
  let releasePluginBrowser: (() => void) | undefined;
  let collectorLog = '';
  buyinMonitor(run.id,{category:'business',stage:'run',code:'COLLECTION_STARTED'});
  const pluginDiagnostics = new Map<string, PluginVideoDiagnostic>();
  try {
    requireBuyinCategory(run.config);
    const pluginDownloads = environmentFlag(process.env.BUYIN_COLLECTOR_PLUGIN_DOWNLOADS);
    if (pluginDownloads) readPluginExtensionId();
    const archiveUserId = pluginDownloads ? readBuyinVideoArchiveConfig().serviceUserId || run.requestedBy : undefined;
    if (pluginDownloads && (!environmentFlag(process.env.BUYIN_COLLECTOR_VIDEO_ARCHIVE_CONFIRMED_RIGHTS) || !archiveUserId)) {
      throw new Error('插件视频归档需要确认下载授权，并配置有工作空间写权限的入库账号');
    }
    const destination = run.outputDirectory ? resolve(run.outputDirectory) : join(collectorRunsRoot(), run.workspaceId, run.id);
    const root = await assertCollectorAvailable(destination);
    buyinMonitor(run.id,{category:'environment',stage:'output',code:'COLLECTOR_OUTPUT_READY',details:{writable:true,readable:true,pluginDownloads}});
    if (!await updateRun(run.id, { outputDirectory: destination })) return;
    // Plugin downloads belong to the dedicated persistent Chrome, not the temporary headless login driver.
    const pluginEndpoint = pluginDownloads ? pluginBrowserEndpoint() : undefined;
    if (!pluginDownloads && process.env.BUYIN_COLLECTOR_REQUIRE_WEB_LOGIN !== 'false') login = buyinBrowserLogins.acquire(run.workspaceId, run.requestedBy);
    if (pluginDownloads) {
      if (!pluginEndpoint) {
        throw new Error('插件下载需要装有店透视的本机专用 Chrome 调试会话');
      }
      releasePluginBrowser = acquireDedicatedBrowser('collector');
      if (!releasePluginBrowser) throw new Error(dedicatedBrowserBusy('desktop') ? '店透视登录窗口正在使用专用浏览器，请关闭窗口后继续采集。' : '另一个任务正在使用插件下载，请待其结束后重试');
    }
    const command = runCommand(root, run.config, destination, shanghaiDate(run.createdAt), pluginEndpoint || login?.endpoint, pluginDownloads);
    const { pluginPending, pluginReady, emptyPeriods } = await executeProductProcess(run, command.executable, command.args, root,
      snapshot => { collectorLog = snapshot; },
      archiveUserId ? { runDirectory: destination, userId: archiveUserId, diagnostics: pluginDiagnostics } : undefined);
    if (await isCollectionRunPaused(run.id)) return;
    const finalRun = await getRun(run.id);
    const skipped = Number(finalRun?.importSummary?.skippedCount ?? 0);
    const skippedItems = (finalRun?.importSummary?.skippedProducts ?? []) as Array<{ productId: string; timeRange: string; reason: string }>;
    const warnings = skipped ? [`已处理完所选商品，${skipped} 个商品数据不完整，尝试三次后已跳过；完整商品已入库。`,
      ...skippedItems.map(item => `商品 ${item.productId} · ${item.timeRange === '3' ? '近7天' : '近30天'}：${item.reason === 'product metrics missing' ? '价格、销量、结算金额及每日数据均未取得' : item.reason}`)] : [];
    if (!pluginDownloads && Number(finalRun?.importSummary?.committedVideos ?? 0) > 0) warnings.unshift('本次仅采集商品和视频资料：未开启 BUYIN_COLLECTOR_PLUGIN_DOWNLOADS，原视频未下载，也未上传入库。');
    if (pluginPending) warnings.unshift(`${pluginPending} 条商品视频的原视频未入库，视频资料已保留。请查看各视频的失败阶段和排查建议。`);
    await updateRun(run.id, { status: warnings.length ? 'partial' : 'succeeded', exitCode: 0, logExcerpt: collectorLog, finished: true,
      ...(pluginReady !== undefined || emptyPeriods.length ? { importSummary: { ...finalRun?.importSummary,
        ...(pluginReady !== undefined ? { pluginReady, pluginDiagnostics: [...pluginDiagnostics.values()] } : {}),
        ...(emptyPeriods.length ? { emptyPeriods } : {}) } } : {}),
      ...(warnings.length ? { errorMessage: warnings.join('\n').slice(0, 4000) } : {}) });
    buyinMonitor(run.id,{category:'business',stage:'run',code:warnings.length?'COLLECTION_PARTIAL':'COLLECTION_SUCCEEDED',severity:warnings.length?'warning':'info',details:{count:pluginPending}});
  } catch (error) {
    if (await isCollectionRunPaused(run.id)) return;
    const message = error instanceof Error ? error.message : String(error);
    loginExpired = message.includes('Buyin login required');
    const verificationRequired=/^BUYIN_VERIFICATION_REQUIRED\s*$/m.test(message);
    const platformRetryRequired=/^BUYIN_PLATFORM_RETRY_REQUIRED\s*$/m.test(message);
    const monitorCode=verificationRequired?'BUYIN_VERIFICATION_REQUIRED':platformRetryRequired?'BUYIN_PLATFORM_RETRY_REQUIRED':loginExpired?'BUYIN_LOGIN_REQUIRED':
      message.match(/^BUYIN_[A-Z0-9_]+/)?.[0]??'BUYIN_COLLECTION_PAUSED_ERROR';
    buyinMonitor(run.id,{category:'business',stage:'run',severity:'error',code:monitorCode,
      ...(verificationRequired?{suggestion:'采集器已停止。请在专用浏览器手动处理平台验证，确认登录状态后再恢复任务。'}:
        platformRetryRequired?{suggestion:'平台提示请稍后重试，采集器已暂停。确认平台恢复后再手动恢复任务。'}:{})});
    // Keep checkpoints and committed records; retry requires an administrator.
    await updateRun(run.id, { status: 'paused', errorMessage: redactFailureText(message), logExcerpt: collectorLog || redactFailureText(message) });
  } finally {
    releasePluginBrowser?.();
    login?.release();
    if (loginExpired) await buyinBrowserLogins.invalidate(run.workspaceId, run.requestedBy);
    if (collectorLog.trim()) {
      await query(`UPDATE buyin_collection_runs SET log_excerpt=$2,updated_at=now()
        WHERE id=$1 AND status='paused' AND error_message IS NULL`, [runId, collectorLog.slice(-MAX_LOG_LENGTH)]);
    }
    if (pluginDiagnostics.size) {
      await query(`UPDATE buyin_collection_runs SET import_summary=COALESCE(import_summary,'{}'::jsonb) ||
        jsonb_build_object('pluginDiagnostics',$2::jsonb),updated_at=now()
        WHERE id=$1 AND status='paused'`, [runId, JSON.stringify([...pluginDiagnostics.values()])]);
    }
  }
}

export function executeBuyinCollectionRun(runId: string) {
  const existing = activeCollectionExecutions.get(runId);
  if (existing) return existing;
  let execution: Promise<void>;
  execution = executeBuyinCollectionRunInternal(runId).finally(() => {
    if (activeCollectionExecutions.get(runId) === execution) activeCollectionExecutions.delete(runId);
  });
  activeCollectionExecutions.set(runId, execution);
  return execution;
}

export async function pauseBuyinCollectionRun(workspaceId: string, runId: string) {
  const pausedRun = await withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`buyin-collection:${workspaceId}`]);
    const result = await client.query<RunDatabaseRow>(`SELECT id, workspace_id AS "workspaceId", requested_by AS "requestedBy", trigger_source AS "triggerSource",
        source_mode AS "sourceMode", connection_id AS "connectionId", authorization_subject_id AS "authorizationSubjectId", status,
        config, output_directory AS "outputDirectory", exit_code AS "exitCode", import_summary AS "importSummary", error_message AS "errorMessage",
        log_excerpt AS "logExcerpt", started_at AS "startedAt", finished_at AS "finishedAt", created_at AS "createdAt", updated_at AS "updatedAt"
      FROM buyin_collection_runs WHERE workspace_id=$1 AND id=$2 FOR UPDATE`, [workspaceId, runId]);
    const current = result?.rows[0] ? runFromRow(result.rows[0]) : undefined;
    if (!current) throw new Error('BUYIN_COLLECTION_RUN_NOT_FOUND');
    if (current.status !== 'queued' && current.status !== 'running') throw new Error('BUYIN_COLLECTION_NOT_PAUSABLE');
    const updated = await client.query<RunDatabaseRow>(`UPDATE buyin_collection_runs
      SET status='paused',finished_at=NULL,updated_at=now() WHERE id=$1
      RETURNING id, workspace_id AS "workspaceId", requested_by AS "requestedBy", trigger_source AS "triggerSource",
        source_mode AS "sourceMode", connection_id AS "connectionId", authorization_subject_id AS "authorizationSubjectId", status,
        config, output_directory AS "outputDirectory", exit_code AS "exitCode", import_summary AS "importSummary", error_message AS "errorMessage",
        log_excerpt AS "logExcerpt", started_at AS "startedAt", finished_at AS "finishedAt", created_at AS "createdAt", updated_at AS "updatedAt"`, [runId]);
    return runFromRow(updated.rows[0]);
  });

  pausedCollectionRuns.add(runId);
  activeCollectorChildren.get(runId)?.kill();
  await activeCollectionExecutions.get(runId)?.catch(() => undefined);
  return (await getRun(runId)) ?? pausedRun;
}

function requireAvailablePluginBrowser() {
  if (dedicatedBrowserBusy('desktop')) throw new Error('BUYIN_DESKTOP_ACTIVE');
  pluginBrowserEndpoint();
  readPluginExtensionId();
}

export async function resumeBuyinCollectionRun(workspaceId: string, runId: string, actorId?: string) {
  const resumedRun = await withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`buyin-collection:${workspaceId}`]);
    const result = await client.query<RunDatabaseRow>(`SELECT id, workspace_id AS "workspaceId", requested_by AS "requestedBy", trigger_source AS "triggerSource",
        source_mode AS "sourceMode", connection_id AS "connectionId", authorization_subject_id AS "authorizationSubjectId", status,
        config, output_directory AS "outputDirectory", exit_code AS "exitCode", import_summary AS "importSummary", error_message AS "errorMessage",
        log_excerpt AS "logExcerpt", started_at AS "startedAt", finished_at AS "finishedAt", created_at AS "createdAt", updated_at AS "updatedAt"
      FROM buyin_collection_runs WHERE workspace_id=$1 AND id=$2 FOR UPDATE`, [workspaceId, runId]);
    const current = result?.rows[0] ? runFromRow(result.rows[0]) : undefined;
    if (!current) throw new Error('BUYIN_COLLECTION_RUN_NOT_FOUND');
    // Partial runs retain committed cards and collector checkpoints. Treat them
    // like paused runs so a transient plugin failure can be repaired in place.
    if (current.status !== 'paused' && current.status !== 'partial') throw new Error('BUYIN_COLLECTION_NOT_PAUSED');
    if (current.config.deliveryMode !== 'per-product-v1') throw new Error('BUYIN_LEGACY_RUN_REQUIRES_NEW_SELECTION');
    requireBuyinCategory(current.config);
    await assertCollectorAvailable(current.outputDirectory ? resolve(current.outputDirectory) : undefined);
    if (buyinPluginDownloadsEnabled()) requireAvailablePluginBrowser();
    else if (process.env.BUYIN_COLLECTOR_REQUIRE_WEB_LOGIN !== 'false') {
      const login = buyinBrowserLogins.acquire(workspaceId, actorId ?? current.requestedBy);
      login.release();
    }
    const updated = await client.query<RunDatabaseRow>(`UPDATE buyin_collection_runs
      SET status='queued',requested_by=COALESCE($2,requested_by),exit_code=NULL,error_message=NULL,finished_at=NULL,
        import_summary=import_summary-'pluginDiagnostics',updated_at=now() WHERE id=$1
      RETURNING id, workspace_id AS "workspaceId", requested_by AS "requestedBy", trigger_source AS "triggerSource",
        source_mode AS "sourceMode", connection_id AS "connectionId", authorization_subject_id AS "authorizationSubjectId", status,
        config, output_directory AS "outputDirectory", exit_code AS "exitCode", import_summary AS "importSummary", error_message AS "errorMessage",
        log_excerpt AS "logExcerpt", started_at AS "startedAt", finished_at AS "finishedAt", created_at AS "createdAt", updated_at AS "updatedAt"`, [runId, actorId ?? null]);
    return runFromRow(updated.rows[0]);
  });

  await activeCollectionExecutions.get(runId)?.catch(() => undefined);
  pausedCollectionRuns.delete(runId);
  void executeBuyinCollectionRun(runId);
  return resumedRun;
}

export async function createBuyinCollectionRun(workspaceId: string, requestedBy: string | null, configInput?: unknown, triggerSource: 'manual' | 'schedule' = 'manual') {
  await assertCollectorAvailable();
  const config = normalizeBuyinCollectionConfig(configInput);
  requireBuyinCategory(config);
  if (buyinPluginDownloadsEnabled()) requireAvailablePluginBrowser();
  else if (process.env.BUYIN_COLLECTOR_REQUIRE_WEB_LOGIN !== 'false') {
    const login = buyinBrowserLogins.acquire(workspaceId, requestedBy);
    login.release();
  }
  const run = await withTransaction(async (client) => {
    return queueBuyinCollectionRun(client, workspaceId, requestedBy, config, triggerSource);
  });
  void executeBuyinCollectionRun(run.id);
  return run;
}

export async function listBuyinCollectionRuns(workspaceId: string, limit = 20) {
  const result = await query<RunDatabaseRow>(`SELECT id, workspace_id AS "workspaceId", requested_by AS "requestedBy", trigger_source AS "triggerSource",
      source_mode AS "sourceMode", connection_id AS "connectionId", authorization_subject_id AS "authorizationSubjectId", status,
      config, output_directory AS "outputDirectory", exit_code AS "exitCode", import_summary AS "importSummary", error_message AS "errorMessage",
      log_excerpt AS "logExcerpt", started_at AS "startedAt", finished_at AS "finishedAt", created_at AS "createdAt", updated_at AS "updatedAt"
    FROM buyin_collection_runs WHERE workspace_id=$1 ORDER BY created_at DESC LIMIT $2`, [workspaceId, Math.max(1, Math.min(limit, 100))]);
  return (result?.rows ?? []).map(runFromRow);
}

export async function cancelBuyinCollectionRun(workspaceId: string, runId: string) {
  await withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['buyin-collection:' + workspaceId]);
    const result = await client.query<{ status: string }>('SELECT status FROM buyin_collection_runs WHERE workspace_id=$1 AND id=$2 FOR UPDATE', [workspaceId, runId]);
    if (!result.rows[0]) throw new Error('BUYIN_COLLECTION_RUN_NOT_FOUND');
    if (result.rows[0].status !== 'paused') throw new Error('BUYIN_COLLECTION_NOT_PAUSED');
    await client.query("UPDATE buyin_collection_runs SET status='cancelled',finished_at=now(),updated_at=now() WHERE id=$1", [runId]);
  });
  return getRun(runId);
}

export async function getBuyinCollectionStatus(workspaceId: string) {
  const [runs, schedule] = await Promise.all([
    listBuyinCollectionRuns(workspaceId, 1),
    query<ScheduleDatabaseRow>(`SELECT workspace_id AS "workspaceId", enabled, daily_hour AS "dailyHour", config, next_run_at AS "nextRunAt", updated_at AS "updatedAt"
      FROM buyin_collection_schedules WHERE workspace_id=$1`, [workspaceId]),
  ]);
  const normalizedSchedule = schedule?.rows[0] ? scheduleFromRow(schedule.rows[0]) : null;
  const run = runs[0];
  const completed = Number(run?.importSummary?.committedProducts ?? 0);
  return {
    enabled: collectorEnabled(), latestRun: runs[0] ?? null, schedule: normalizedSchedule,
    progress: {
      completedCount: completed,
      totalCount: run?.config.productsPerTarget ?? 0,
      nextStart: completed + 1,
      nextEnd: completed + 1,
    },
  };
}

export async function saveBuyinCollectionSchedule(workspaceId: string, updatedBy: string, input: { enabled?: unknown; dailyHour?: unknown; config?: unknown }) {
  const enabled = input.enabled === true;
  const dailyHour = asBoundedInteger(input.dailyHour, 7, 0, 23);
  const config = normalizeBuyinCollectionConfig(input.config);
  if (enabled) {
    requireBuyinCategory(config);
    config.deliveryMode = 'per-product-v1';
  }
  const nextRunAt = enabled ? nextShanghaiRun(dailyHour).toISOString() : null;
  const result = await query<ScheduleDatabaseRow>(`INSERT INTO buyin_collection_schedules(workspace_id,enabled,daily_hour,config,next_run_at,updated_by)
    VALUES($1,$2,$3,$4::jsonb,$5,$6)
    ON CONFLICT(workspace_id) DO UPDATE SET enabled=EXCLUDED.enabled,daily_hour=EXCLUDED.daily_hour,config=EXCLUDED.config,next_run_at=EXCLUDED.next_run_at,updated_by=EXCLUDED.updated_by,updated_at=now()
    RETURNING workspace_id AS "workspaceId", enabled, daily_hour AS "dailyHour", config, next_run_at AS "nextRunAt", updated_at AS "updatedAt"`,
  [workspaceId, enabled, dailyHour, JSON.stringify(config), nextRunAt, updatedBy]);
  return scheduleFromRow(result!.rows[0]);
}

export async function dispatchDueBuyinCollectionSchedules() {
  if (!collectorEnabled()) return { queued: 0 };
  if (buyinPluginDownloadsEnabled() && dedicatedBrowserBusy('desktop')) return { queued: 0 };
  const runIds = await withTransaction(async (client) => {
    const schedules = await client.query<ScheduleDatabaseRow & { requestedBy: string | null }>(`SELECT workspace_id AS "workspaceId", updated_by AS "requestedBy", enabled, daily_hour AS "dailyHour", config, next_run_at AS "nextRunAt", updated_at AS "updatedAt"
      FROM buyin_collection_schedules WHERE enabled AND next_run_at <= now() ORDER BY next_run_at FOR UPDATE SKIP LOCKED LIMIT 20`);
    const ids: string[] = [];
    for (const row of schedules.rows) {
      const schedule = scheduleFromRow(row);
      let valid = schedule.config.deliveryMode === 'per-product-v1';
      try { requireBuyinCategory(schedule.config); } catch { valid = false; }
      if (valid) {
        const actor = await client.query(`SELECT 1 FROM platform_administrators pa
          JOIN users u ON u.id=pa.user_id AND u.lifecycle_status='active'
          JOIN memberships m ON m.user_id=u.id AND m.workspace_id=$2 AND m.status='active' AND m.role='platform_admin'
          JOIN workspaces w ON w.id=m.workspace_id
          JOIN organizations o ON o.id=w.organization_id AND o.status='active'
          LEFT JOIN user_access_policies p ON p.user_id=u.id
          WHERE pa.user_id=$1 AND COALESCE(p.status,'active')='active' AND COALESCE(p.can_use_platform,true)`, [row.requestedBy, schedule.workspaceId]);
        valid = Boolean(actor.rowCount);
      }
      if (!valid) {
        await client.query('UPDATE buyin_collection_schedules SET enabled=false,next_run_at=NULL,updated_at=now() WHERE workspace_id=$1', [schedule.workspaceId]);
        continue;
      }
      await client.query('UPDATE buyin_collection_schedules SET next_run_at=$2,updated_at=now() WHERE workspace_id=$1', [schedule.workspaceId, nextShanghaiRun(schedule.dailyHour).toISOString()]);
      try {
        ids.push((await queueBuyinCollectionRun(client, schedule.workspaceId, row.requestedBy, schedule.config, 'schedule')).id);
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'BUYIN_COLLECTION_ALREADY_RUNNING') throw error;
      }
    }
    return ids;
  });
  for (const runId of runIds) void executeBuyinCollectionRun(runId);
  return { queued: runIds.length };
}

export async function recoverInterruptedBuyinCollectionRuns() {
  const result = await query(`UPDATE buyin_collection_runs SET status='paused',
    error_message=COALESCE(error_message,'服务重启，采集任务已暂停。请确认百应登录后继续采集。'),updated_at=now()
    WHERE status = ANY($1::text[]) RETURNING id`, [INTERRUPTED_STATUSES]);
  for(const row of result?.rows??[])buyinMonitor(row.id,{category:'alert',stage:'recovery',severity:'error',code:'COLLECTION_INTERRUPTED_BY_RESTART'});
  return { recovered: result?.rowCount ?? 0 };
}
