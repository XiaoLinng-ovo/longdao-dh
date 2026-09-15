import type { FastifyInstance } from 'fastify';
import { workspaceUser } from '../infrastructure/http.js';
import { query } from '../infrastructure/postgres.js';
import { ok } from '../types.js';

type ReviewQuery = { type?: 'video' | 'campaign' | 'generation' };
type CountRow = { count: string };

async function pendingCount(workspaceId: string, type: Exclude<ReviewQuery['type'], undefined>) {
  const sql = type === 'video'
    ? `SELECT count(*)::text AS count FROM video_materials WHERE workspace_id = $1 AND review_status = 'pending'`
    : type === 'campaign'
      ? `SELECT count(*)::text AS count FROM campaigns WHERE workspace_id = $1 AND status = 'pending_review'`
      : `SELECT count(*)::text AS count FROM generation_tasks WHERE workspace_id = $1 AND status = 'queued'`;
  const result = await query<CountRow>(sql, [workspaceId]);
  return Number(result?.rows[0]?.count ?? 0);
}

async function reviewSummary(workspaceId: string) {
  const [video, campaign, generation] = await Promise.all([
    pendingCount(workspaceId, 'video'),
    pendingCount(workspaceId, 'campaign'),
    pendingCount(workspaceId, 'generation'),
  ]);
  return {
    pending: { video, campaign, generation },
    total: video + campaign + generation,
  };
}

const reviewQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    type: { type: 'string', enum: ['video', 'campaign', 'generation'] },
  },
};

export async function registerReviewRoutes(app: FastifyInstance) {
  app.get<{ Querystring: ReviewQuery }>('/api/v1/reviews', { schema: { querystring: reviewQuerySchema } }, async (request) => {
    const user = await workspaceUser(request);
    const type = request.query.type;
    if (type) return ok(request, { type, count: await pendingCount(user.workspaceId, type) });
    const summary = await reviewSummary(user.workspaceId);
    return ok(request, {
      categories: [
        { type: 'video' as const, count: summary.pending.video },
        { type: 'campaign' as const, count: summary.pending.campaign },
        { type: 'generation' as const, count: summary.pending.generation },
      ],
      total: summary.total,
    });
  });

  app.get('/api/v1/reviews/summary', async (request) => {
    const user = await workspaceUser(request);
    const summary = await reviewSummary(user.workspaceId);
    return ok(request, {
      ...summary,
      generatedAt: new Date().toISOString(),
    });
  });
}
