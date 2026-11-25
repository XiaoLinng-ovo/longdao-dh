/**
 * Outbox 主题与事件类型契约。
 *
 * 设计约束：核心链路的业务写入与事件写入必须在同一个数据库事务内完成；
 * 事务提交后再把事件投递到 BullMQ。即使 Redis 短暂不可用，事件仍然留在
 * outbox_events 中，可由 /api/v1/system/outbox/replay 或补偿扫描重新投递。
 */
export const outboxTopics = {
  productSelection: 'product-selection',
  videoMaterials: 'video-materials',
  generationTasks: 'generation-tasks',
  resourceCenter: 'resource-center',
  contentFission: 'content-fission',
  campaigns: 'campaigns',
  platformConnections: 'platform-connections',
} as const;

export type OutboxTopic = (typeof outboxTopics)[keyof typeof outboxTopics];

export const outboxEventTypes = {
  selectionMaterialized: 'selection.materialized',
  materialImported: 'material.imported',
  materialApproved: 'material.approved',
  materialRejected: 'material.rejected',
  generationStarted: 'generation.started',
  generationRequested: 'generation.requested',
  generationSucceeded: 'generation.succeeded',
  generationFailed: 'generation.failed',
  generationCancelled: 'generation.cancelled',
  resourceGenerationIndexRequested: 'resource-center.generation-index.requested',
  contentFissionGenerated: 'content-fission.generated',
  campaignCreated: 'campaign.created',
  campaignStatusChanged: 'campaign.status.changed',
  campaignLaunched: 'campaign.launched',
  campaignPaused: 'campaign.paused',
  campaignResumed: 'campaign.resumed',
  platformSyncCompleted: 'platform.sync.completed',
  ordersSynced: 'orders.synced',
  orderAttributed: 'order.attributed',
  platformCredentialRefreshFailed: 'platform.credential.refresh.failed',
} as const;

export type OutboxEventType = (typeof outboxEventTypes)[keyof typeof outboxEventTypes];

/** 生成稳定幂等键，避免重复写入同一条业务事件。 */
export function outboxIdempotencyKey(scope: string, ...parts: Array<string | number | null | undefined>): string {
  return [scope, ...parts.filter((part) => part !== null && part !== undefined && String(part).trim() !== '').map(String)].join(':');
}
