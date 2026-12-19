import type { FastifyInstance } from 'fastify';
import { HttpError, platformWorkspaceUser } from '../infrastructure/http.js';
import { ok } from '../types.js';
import { BUYIN_CATEGORIES } from './buyin-categories.js';
import {
  createBuyinCollectionRun,
  cancelBuyinCollectionRun,
  getBuyinCollectionStatus,
  listBuyinCollectionRuns,
  pauseBuyinCollectionRun,
  resumeBuyinCollectionRun,
  saveBuyinCollectionSchedule,
} from './buyin-collection.js';

type CollectionConfigBody = {
  deliveryMode?: 'per-product-v1';
  industries?: string;
  subcategories?: string;
  productsPerTarget?: number;
  videosPerProduct?: number;
  creatorLevel?: string;
  timeRanges?: Array<'3' | '4'>;
  /** Compatibility with callers created before multi-period collection support. */
  timeRange?: '3' | '4';
  sort?: '1' | '2';
  refreshList?: boolean;
};

type CreateRunBody = { config?: CollectionConfigBody };
type ScheduleBody = { enabled?: boolean; dailyHour?: number; config?: CollectionConfigBody };

const configSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    deliveryMode: { type: 'string', enum: ['per-product-v1'] },
    industries: { type: 'string', minLength: 1, maxLength: 200 },
    subcategories: { type: 'string', minLength: 1, maxLength: 200 },
    productsPerTarget: { type: 'integer', minimum: 1, maximum: 100 },
    videosPerProduct: { type: 'integer', minimum: 1, maximum: 100 },
    creatorLevel: { type: 'string', minLength: 1, maxLength: 20 },
    timeRanges: { type: 'array', minItems: 1, maxItems: 2, uniqueItems: true, items: { type: 'string', enum: ['3', '4'] } },
    timeRange: { type: 'string', enum: ['3', '4'] },
    sort: { type: 'string', enum: ['1', '2'] },
    refreshList: { type: 'boolean' },
  },
};

function collectionError(error: unknown): never {
  if (error instanceof HttpError) throw error;
  const message = error instanceof Error ? error.message : String(error);
  if (message === 'BUYIN_COLLECTION_ALREADY_RUNNING') throw new HttpError(409, message, 'A Buyin collection run is already in progress for this workspace.');
  if (message === 'BUYIN_COLLECTION_RUN_NOT_FOUND') throw new HttpError(404, message, 'The Buyin collection run was not found.');
  if (message === 'BUYIN_COLLECTION_NOT_PAUSABLE') throw new HttpError(409, message, 'The Buyin collection run cannot be paused in its current state.');
  if (message === 'BUYIN_COLLECTION_NOT_PAUSED') throw new HttpError(409, message, 'The Buyin collection run is not paused.');
  if (message === 'BUYIN_CATEGORY_REQUIRED') throw new HttpError(400, message, '请选择平台规定的一个二级类目。');
  if (message === 'BUYIN_LEGACY_RUN_REQUIRES_NEW_SELECTION') throw new HttpError(409, message, '旧批量任务不能继续，请结束任务后重新选择二级类目。');
  if (message === 'BUYIN_COLLECTOR_DISABLED') throw new HttpError(503, message, 'The Buyin collector is disabled on this server.');
  if (message === 'BUYIN_COLLECTOR_PLUGIN_EXTENSION_ID_INVALID') throw new HttpError(503, message, '请配置 BUYIN_COLLECTOR_PLUGIN_EXTENSION_ID 为专用浏览器中实际加载的店透视扩展 ID（32 位 a–p 小写字母）。');
  if (message === 'BUYIN_COLLECTOR_ROOT_MISSING') throw new HttpError(503, message, 'The Buyin collector root has not been configured.');
  if (message === 'BUYIN_COLLECTOR_FILES_UNAVAILABLE') throw new HttpError(503, message, '采集脚本缺失或不可读，请检查原始采集器目录及 scripts 下的采集、登录脚本是否完整部署。');
  if (message === 'BUYIN_COLLECTOR_OUTPUT_NOT_WRITABLE') throw new HttpError(503, message, '采集输出目录不可写，请为服务账号配置可写的数据目录；无需开放代码目录权限。');
  if (message === 'BUYIN_BROWSER_LOGIN_REQUIRED') throw new HttpError(409, message, '请先点击“登录百应”，扫码成功后再开始或继续采集。');
  if (message === 'BUYIN_DESKTOP_ACTIVE') throw new HttpError(409, message, '请先关闭店透视登录窗口，再开始或继续采集。');
  throw new HttpError(503, 'BUYIN_COLLECTOR_UNAVAILABLE', 'The Buyin collector is not available on this server.');
}

export async function registerBuyinCollectionRoutes(app: FastifyInstance) {
  app.get('/api/v1/buyin-collections/categories', async (request) => {
    await platformWorkspaceUser(request);
    return ok(request, { items: BUYIN_CATEGORIES });
  });
  app.post<{ Params: { runId: string } }>('/api/v1/buyin-collections/runs/:runId/cancel', async (request) => {
    const user = await platformWorkspaceUser(request);
    try { return ok(request, await cancelBuyinCollectionRun(user.workspaceId, request.params.runId)); }
    catch (error) { return collectionError(error); }
  });
  app.get('/api/v1/buyin-collections/status', async (request) => {
    const user = await platformWorkspaceUser(request);
    return ok(request, { ...await getBuyinCollectionStatus(user.workspaceId), canManage: true });
  });

  app.get<{ Querystring: { limit?: string } }>('/api/v1/buyin-collections/runs', async (request) => {
    const user = await platformWorkspaceUser(request);
    const limit = Number(request.query.limit ?? 20);
    return ok(request, { items: await listBuyinCollectionRuns(user.workspaceId, Number.isInteger(limit) ? limit : 20) });
  });

  app.post<{ Body: CreateRunBody }>('/api/v1/buyin-collections/runs', {
    schema: { body: { type: 'object', additionalProperties: false, properties: { config: configSchema } } },
  }, async (request, reply) => {
    const user = await platformWorkspaceUser(request);
    try {
      const run = await createBuyinCollectionRun(user.workspaceId, user.id, request.body?.config, 'manual');
      reply.code(202);
      return ok(request, run);
    } catch (error) {
      return collectionError(error);
    }
  });

  app.post<{ Params: { runId: string } }>('/api/v1/buyin-collections/runs/:runId/pause', async (request) => {
    const user = await platformWorkspaceUser(request);
    try {
      return ok(request, await pauseBuyinCollectionRun(user.workspaceId, request.params.runId));
    } catch (error) {
      return collectionError(error);
    }
  });

  app.post<{ Params: { runId: string } }>('/api/v1/buyin-collections/runs/:runId/resume', async (request, reply) => {
    const user = await platformWorkspaceUser(request);
    try {
      const run = await resumeBuyinCollectionRun(user.workspaceId, request.params.runId, user.id);
      reply.code(202);
      return ok(request, run);
    } catch (error) {
      return collectionError(error);
    }
  });

  app.put<{ Body: ScheduleBody }>('/api/v1/buyin-collections/schedule', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['enabled'], properties: { enabled: { type: 'boolean' }, dailyHour: { type: 'integer', minimum: 0, maximum: 23 }, config: configSchema } } },
  }, async (request) => {
    const user = await platformWorkspaceUser(request);
    try { return ok(request, await saveBuyinCollectionSchedule(user.workspaceId, user.id, request.body)); }
    catch (error) { return collectionError(error); }
  });
}
