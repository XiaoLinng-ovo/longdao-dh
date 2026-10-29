import type { FastifyInstance } from 'fastify';
import { workspaceUser } from '../infrastructure/http.js';
import { query } from '../infrastructure/postgres.js';
import { ok } from '../types.js';

type ReviewQuery = { type?: 'video' | 'campaign' | 'generation' };
type CountRow = { count: string };

async function pendingCount(workspaceId: string, type: Exclude<ReviewQuery['type'], undefined>) {
  if (type !== 'campaign') return 0;
  const sql = `SELECT count(*)::text AS count FROM campaigns WHERE workspace_id = $1 AND status = 'pending_review'`;
  const result = await query<CountRow>(sql, [workspaceId]);
  return Number(result?.rows[0]?.count ?? 0);
}

async function reviewSummary(workspaceId: string) {
  const campaign = await pendingCount(workspaceId, 'campaign');
  return {
    pending: { video: 0, campaign, generation: 0 },
    total: campaign,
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
      categories: [{ type: 'campaign' as const, count: summary.pending.campaign }],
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
