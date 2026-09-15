import { Worker } from 'bullmq';
import { getRedisClient, isRedisConfigured } from '../infrastructure/redis.js';
import { queueNames } from '../infrastructure/jobs/queues.js';
import { processGenerationJob } from './generation.js';
import { processCampaignSyncJob } from './campaign-sync.js';
import { processMaterialProcessingJob } from './material-processing.js';

const workers: Worker[] = [];

export function registerWorkers() {
  if (!isRedisConfigured()) {
    console.info('[workers] Redis is not configured; skipping BullMQ worker registration.');
    return workers;
  }

  for (const queueName of queueNames) {
    const worker = new Worker(
      queueName,
      async (job) => {
        if (queueName === 'generation') {
          return processGenerationJob(job);
        }
        if (queueName === 'campaign-sync') {
          return processCampaignSyncJob(job);
        }
        if (queueName === 'material-processing') {
          return processMaterialProcessingJob(job);
        }

        await job.updateProgress(10);
        await job.log(`${queueName} placeholder worker picked up job ${job.id}`);
        await job.updateProgress(100);
        return { queueName, jobId: job.id, processedAt: new Date().toISOString() };
      },
      {
        connection: getRedisClient(),
        concurrency: 1,
        removeOnComplete: { age: 60 * 60 * 24, count: 1000 },
        removeOnFail: { age: 60 * 60 * 24 * 7, count: 1000 },
      },
    );

    worker.on('error', (error) => {
      console.error(`[workers] ${queueName} worker error:`, error);
    });

    worker.on('failed', (job, error) => {
      console.error(`[workers] ${queueName} job ${job?.id} failed:`, error);
    });

    workers.push(worker);
  }

  return workers;
}

export function getRegisteredWorkers() {
  return [...workers];
}
