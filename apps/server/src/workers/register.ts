import { Worker } from 'bullmq';
import { retryResourceGenerationIndexes } from '../modules/resource-center-recovery.js';
import { sweepResourceRetention } from '../modules/resource-retention.js';
import { sweepSnapshotImageArchives } from '../modules/selection-snapshot-archive.js';
import { runWithTaskFailureLogging } from './task-failure-logging.js';
import { recordTaskFailure } from '../infrastructure/task-failure-logs.js';
import { getRedisClient, isRedisConfigured } from '../infrastructure/redis.js';
import { queueNames } from '../infrastructure/jobs/queues.js';
import { processGenerationJob } from './generation.js';
import { processCampaignSyncJob } from './campaign-sync.js';
import { processMaterialProcessingJob } from './material-processing.js';
import { processOrderSyncJob } from './order-sync.js';
import { processOutboxDispatchJob } from './outbox-dispatch.js';
import { sweepOutboxEvents } from '../infrastructure/jobs/outbox.js';
import { retryTimedOutGenerationTasks } from '../modules/generation-timeout.js';
import { recoverInterruptedGenerations } from '../modules/generation-recovery.js';
import { refreshExpiringPlatformCredentials } from '../modules/platform-credential-refresh.js';
import { refreshExpiringBuyinAuthorizations } from '../modules/buyin-connection.js';
import { cleanupExpiredAuditLogs } from '../modules/settings/security.js';
import { isDatabaseConfigured, query } from '../infrastructure/postgres.js';
import { dispatchFissionBatches } from '../modules/fission-batches.js';
import {scanGenerationAnomalies} from '../modules/generation-anomalies.js';
import { cleanupExpiredBuyinCollections } from '../modules/buyin-collection-retention.js';
import { dispatchDueBuyinCollectionSchedules, recoverInterruptedBuyinCollectionRuns, stopBuyinCollectionProcesses } from '../modules/buyin-collection.js';
import { PaymentService } from '../modules/billing/payments.js';
import { recoverReconciliations } from '../modules/billing/reconciliation.js';

const workers: Worker[] = [];
let outboxSweepTimer: NodeJS.Timeout | undefined;
let generationTimeoutTimer: NodeJS.Timeout | undefined;
let credentialRefreshTimer: NodeJS.Timeout | undefined;
let batchTimer: NodeJS.Timeout | undefined;
let auditRetentionBoot: NodeJS.Timeout | undefined;
let buyinCollectionTimer: NodeJS.Timeout | undefined;
let buyinCollectionSweepWorking = false;
let paymentTimer: NodeJS.Timeout | undefined;
let resourceIndexTimer: NodeJS.Timeout | undefined;
let resourceRetentionTimer: NodeJS.Timeout | undefined;
let snapshotArchiveTimer: NodeJS.Timeout | undefined;
let paymentWorking = false;
let nextReconciliation = 0;
const scheduledWork = new Set<Promise<unknown>>();
function trackScheduledWork(work: Promise<unknown>) {
  scheduledWork.add(work);
  void work.finally(() => scheduledWork.delete(work)).catch(() => undefined);
}

async function logScheduledFailure(stage: string, error: unknown) {
  await recordTaskFailure({ source: 'scheduler', taskId: stage, error, details: { stage } });
  console.error(`[${stage}] failed; recorded in task failure logs`);
}

/**
 * 生成任务超时补偿。
 *
 * 任务表已声明 timeout_seconds / max_retries，但此前没有任何调度者真正触发
 * 超时判定。这里在进程内以固定周期扫描：未超过重试上限的任务回到 queued
 * 并重新投递；达到上限的任务标记 failed。该扫描不依赖 Redis，Redis 不可用
 * 时退回进程内直接执行，保证降级模式下也不会出现永久 running 的任务。
 */
function scheduleGenerationTimeoutSweep() {
  if (!isDatabaseConfigured()) return;
  let working = false;
  const timeoutSweep = () => {
    if (working) return;
    working = true;
    trackScheduledWork(recoverInterruptedGenerations().then(() => retryTimedOutGenerationTasks()).then((result) => {
      if (result.scanned > 0) {
        console.info(`[generation-timeout] scanned ${result.scanned}, retried ${result.retried}, failed ${result.failed}, requeued ${result.requeued + result.inlineProcessed}`);
      }
    }).catch(error => logScheduledFailure('generation-timeout', error)).finally(() => { working = false; }));
  };
  timeoutSweep();
  generationTimeoutTimer = setInterval(timeoutSweep, 15_000);
  generationTimeoutTimer.unref?.();
}

/**
 * 平台凭据自动刷新。
 *
 * 设计文档要求授权凭据到期前自动刷新，失败时把连接标记为 refresh_failed
 * 并保留脱敏错误，避免静默失效后还继续对外同步。这里每 10 分钟扫描一次，
 * 不依赖 Redis；刷新失败不会中断应用启动。
 */
function scheduleCredentialRefresh() {
  if (!isDatabaseConfigured()) return;
  const sweep = () => {
    trackScheduledWork(Promise.all([refreshExpiringPlatformCredentials(), refreshExpiringBuyinAuthorizations()]).then(([platform, buyin]) => {
      if (platform.scanned > 0 || buyin.scanned > 0) {
        console.info(`[credential-refresh] platform ${platform.scanned}/${platform.refreshed}/${platform.failed}; buyin ${buyin.scanned}/${buyin.refreshed}/${buyin.failed}`);
      }
    }).catch(error => logScheduledFailure('credential-refresh', error)));
  };
  sweep();
  credentialRefreshTimer = setInterval(sweep, 10 * 60_000);
  credentialRefreshTimer.unref?.();
}

let buyinRetentionTimer: NodeJS.Timeout | undefined;

function scheduleBuyinRetentionCleanup() {
  let working = false;
  const sweep = () => {
    if (working) return;
    working = true;
    trackScheduledWork(cleanupExpiredBuyinCollections()
      .then(result => {
        if (Object.values(result).some(Boolean)) console.info('[buyin-retention]', result);
      })
      .catch(error => logScheduledFailure('buyin-retention', error))
      .finally(() => { working = false; }));
  };
  sweep();
  buyinRetentionTimer = setInterval(sweep, 60 * 60_000);
  buyinRetentionTimer.unref?.();
}

let auditRetentionTimer: NodeJS.Timeout | undefined;

function scheduleAuditRetentionCleanup() {
  const sweep = () => {
    trackScheduledWork(cleanupExpiredAuditLogs()
      .then((result) => {
        if (result.deleted > 0) console.info(`[audit-retention] deleted ${result.deleted} expired audit logs`);
      })
      .catch(error => logScheduledFailure('audit-retention', error)));
  };
  auditRetentionBoot = setTimeout(sweep, 120_000);
  auditRetentionBoot.unref?.();
  auditRetentionTimer = setInterval(sweep, 24 * 60 * 60_000);
  auditRetentionTimer.unref?.();
}

function scheduleOutboxSweep() {
  const sweep = () => {
    trackScheduledWork(sweepOutboxEvents().then((result) => {
      if (result.queued > 0) console.info(`[outbox] swept ${result.scanned} events, queued ${result.queued}`);
      return scanGenerationAnomalies();
    }).catch(error => logScheduledFailure('outbox-sweep', error)));
  };
  sweep();
  outboxSweepTimer = setInterval(sweep, 30_000);
  outboxSweepTimer.unref?.();
}

function scheduleBuyinCollectionRuns() {
  if (!isDatabaseConfigured()) return;
  const sweep = () => {
    if (buyinCollectionSweepWorking) return;
    buyinCollectionSweepWorking = true;
    trackScheduledWork(dispatchDueBuyinCollectionSchedules()
      .then((result) => {
        if (result.queued > 0) console.info(`[buyin-collection] queued ${result.queued} scheduled runs`);
      })
      .catch(error => logScheduledFailure('buyin-collection-schedule', error))
      .finally(() => { buyinCollectionSweepWorking = false; }));
  };
  trackScheduledWork(recoverInterruptedBuyinCollectionRuns()
    .then((result) => {
      if (result.recovered > 0) console.warn(`[buyin-collection] paused ${result.recovered} interrupted runs for manual review`);
    })
    .catch(error => logScheduledFailure('buyin-collection-recovery', error))
    .finally(sweep));
  buyinCollectionTimer = setInterval(sweep, 60_000);
  buyinCollectionTimer.unref?.();
}

export function registerWorkers() {
  if (isDatabaseConfigured() && !resourceRetentionTimer) {
    let working=false;
    const sweep=()=>{
      if(working)return;working=true;
      trackScheduledWork(sweepResourceRetention().then(result=>{
        if(result.expired || result.deleted || result.failed) console.info('[resource-retention]',result);
      }).catch(error=>logScheduledFailure('resource-retention',error)).finally(()=>{working=false;}));
    };
    sweep();resourceRetentionTimer=setInterval(sweep,60_000);resourceRetentionTimer.unref?.();
  }
  if (isDatabaseConfigured()) {
    let working=false;
    const sweep=()=>{
      if (working) return;
      working=true;
      trackScheduledWork(sweepSnapshotImageArchives().catch(error=>logScheduledFailure('snapshot-image-archive',error))
        .finally(()=>{working=false;}));
    };
    sweep(); snapshotArchiveTimer=setInterval(sweep,5000); snapshotArchiveTimer.unref?.();
  }
  if (isDatabaseConfigured()) {
    let working=false;
    const sweep=()=>{
      if(working)return;working=true;
      trackScheduledWork(retryResourceGenerationIndexes()
        .catch(error=>logScheduledFailure('resource-index-recovery',error))
        .finally(()=>{working=false;}));
    };
    sweep();resourceIndexTimer=setInterval(sweep,30_000);resourceIndexTimer.unref?.();
  }
  if (isDatabaseConfigured()) {
    const service = new PaymentService();
    const sweep = () => {
      if (paymentWorking) return;
      paymentWorking = true;
      trackScheduledWork((async () => {
        await service.recover();
        if (Date.now() >= nextReconciliation) {
          nextReconciliation = Date.now() + 60 * 60_000;
          await recoverReconciliations();
        }
      })().catch(error => logScheduledFailure('payment-recovery', error)).finally(() => { paymentWorking = false; }));
    };
    sweep(); paymentTimer = setInterval(sweep, 30_000); paymentTimer.unref?.();
  }
  if (isDatabaseConfigured()) {
    let working=false;
    const dispatch = () => {
      if(working)return;working=true;
      trackScheduledWork((async()=>{
        await dispatchFissionBatches();
        if(!isRedisConfigured()) {
          const tasks=(await query<{id:string;workspaceId:string;type:string}>(`SELECT g.id,g.workspace_id AS "workspaceId",g.task_type AS type FROM generation_tasks g
            LEFT JOIN fission_batch_tasks bt ON bt.task_id=g.id WHERE g.status='queued'
              AND (bt.dispatched OR (bt.task_id IS NULL AND g.execution_recoveries>0)) ORDER BY g.created_at LIMIT 1`))?.rows??[];
          for(const t of tasks)await processGenerationJob({data:{taskId:t.id,workspaceId:t.workspaceId,jobType:t.type},log:async()=>undefined,updateProgress:async()=>undefined} as never);
        }
      })().catch(error => logScheduledFailure('fission-batch-dispatch', error)).finally(()=>{working=false;}));
    };
    dispatch(); batchTimer = setInterval(dispatch, 5000); batchTimer.unref?.();
  }
  scheduleGenerationTimeoutSweep();
  scheduleCredentialRefresh();
  scheduleAuditRetentionCleanup();
  scheduleBuyinRetentionCleanup();
  scheduleBuyinCollectionRuns();

  if (!isRedisConfigured()) {
    console.info('[workers] Redis is not configured; skipping BullMQ worker registration.');
    return workers;
  }

  for (const queueName of queueNames) {
    const worker = new Worker(
      queueName,
      async (job) => {
        if (queueName === 'generation') return processGenerationJob(job);
        return runWithTaskFailureLogging(queueName, job, async () => {
          if (queueName === 'campaign-sync') {
            return processCampaignSyncJob(job);
          }
          if (queueName === 'order-sync') {
            return processOrderSyncJob(job);
          }
          if (queueName === 'material-processing') {
            return processMaterialProcessingJob(job);
          }
          if (queueName === 'outbox-dispatch') {
            return processOutboxDispatchJob(job);
          }

          await job.updateProgress(0);
          await job.log(`${queueName} placeholder worker picked up job ${job.id}`);
          await job.updateProgress(100);
          return { queueName, jobId: job.id, processedAt: new Date().toISOString() };
        });
      },
      {
        connection: getRedisClient(),
        concurrency: 1,
        removeOnComplete: { age: 60 * 60 * 24, count: 1000 },
        removeOnFail: { age: 60 * 60 * 24 * 7, count: 1000 },
      },
    );

    worker.on('error', (error) => {
      trackScheduledWork(recordTaskFailure({ source: 'worker-runtime', taskId: queueName, error, details: { queue: queueName } }));
      console.error(`[workers] ${queueName} worker error; recorded in task failure logs`);
    });

    worker.on('failed', (job, error) => {
      // Processor exceptions are already persisted by runWithTaskFailureLogging.
      // Stalled jobs can fail without entering that processor.
      if (error.message.includes('stalled')) trackScheduledWork(recordTaskFailure({
        source: 'worker-stalled', taskId: String(job?.data.taskId ?? job?.id ?? queueName),
        workspaceId: job?.data.workspaceId, error, details: { queue: queueName, jobId: job?.id },
      }));
      console.error(`[workers] ${queueName} job ${job?.id} failed; see task failure logs`);
    });

    workers.push(worker);
  }

  // Outbox 补偿：进程启动立即扫描一次，之后每 30 秒扫描，覆盖 Redis 抖动与重启窗口。
  scheduleOutboxSweep();

  return workers;
}

export function stopWorkers() {
  if (resourceRetentionTimer) { clearInterval(resourceRetentionTimer); resourceRetentionTimer=undefined; }
  if (snapshotArchiveTimer) { clearInterval(snapshotArchiveTimer); snapshotArchiveTimer=undefined; }
  if (resourceIndexTimer) { clearInterval(resourceIndexTimer); resourceIndexTimer=undefined; }
  if (paymentTimer) { clearInterval(paymentTimer); paymentTimer = undefined; }
  stopBuyinCollectionProcesses();
  if (auditRetentionBoot) { clearTimeout(auditRetentionBoot); auditRetentionBoot = undefined; }
  if (batchTimer) { clearInterval(batchTimer); batchTimer = undefined; }
  if (outboxSweepTimer) {
    clearInterval(outboxSweepTimer);
    outboxSweepTimer = undefined;
  }
  if (generationTimeoutTimer) {
    clearInterval(generationTimeoutTimer);
    generationTimeoutTimer = undefined;
  }
  if (credentialRefreshTimer) {
    clearInterval(credentialRefreshTimer);
    credentialRefreshTimer = undefined;
  }
  if (auditRetentionTimer) {
    clearInterval(auditRetentionTimer);
    auditRetentionTimer = undefined;
  }
  if (buyinCollectionTimer) {
    clearInterval(buyinCollectionTimer);
    buyinCollectionTimer = undefined;
  }
  if (buyinRetentionTimer) { clearInterval(buyinRetentionTimer); buyinRetentionTimer = undefined; }
  return Promise.allSettled([...scheduledWork]);
}

export function getRegisteredWorkers() {
  return [...workers];
}
