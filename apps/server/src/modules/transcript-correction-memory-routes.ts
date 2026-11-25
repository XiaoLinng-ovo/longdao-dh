import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { workspaceUser, writerRoles, HttpError, audit, idParams, uuidSchema } from '../infrastructure/http.js';
import { ok } from '../types.js';
import { loadTranscriptReview } from './transcript-review-service.js';

export async function registerTranscriptCorrectionMemoryRoutes(app: FastifyInstance) {
  app.get<{ Params: { id: string } }>('/api/v1/fission-pipeline/transcripts/:id/history', { schema: { params: idParams } }, async request => {
    const user = await workspaceUser(request);
    await loadTranscriptReview(user.workspaceId, request.params.id);
    const result = await query('SELECT r.id,r.transcript AS after,r.created_at AS "confirmedAt",u.display_name AS "confirmedBy",' +
      'h.before_transcript AS before,h.asr_transcript AS asr FROM fission_transcript_reviews r ' +
      'JOIN users u ON u.id=r.confirmed_by LEFT JOIN fission_transcript_edit_history h ON h.review_id=r.id AND h.workspace_id=r.workspace_id ' +
      'WHERE r.workspace_id=$1 AND r.analysis_task_id=$2 ORDER BY r.created_at DESC LIMIT 50', [user.workspaceId, request.params.id]);
    return ok(request, { items: result?.rows ?? [] });
  });
  app.get<{ Querystring: { productId: string } }>('/api/v1/fission-pipeline/correction-memory', { schema: { querystring: {
    type: 'object', additionalProperties: false, required: ['productId'], properties: { productId: uuidSchema },
  } } }, async request => {
    const user = await workspaceUser(request);
    const result = await query('SELECT m.id,m.original,m.corrected,m.enabled,m.created_at AS "createdAt",m.review_id AS "reviewId",' +
      'r.confirmed_by AS "confirmedBy",NOT EXISTS(SELECT 1 FROM fission_transcript_correction_memory other ' +
      'WHERE other.workspace_id=m.workspace_id AND other.product_id=m.product_id AND other.original=m.original ' +
      'AND (NOT other.enabled OR other.corrected<>m.corrected)) AS "unambiguous" ' +
      'FROM fission_transcript_correction_memory m JOIN fission_transcript_reviews r ON r.id=m.review_id AND r.workspace_id=m.workspace_id ' +
      'WHERE m.workspace_id=$1 AND m.product_id=$2 AND r.confirmed_by=$3 ORDER BY m.created_at DESC LIMIT 100', [user.workspaceId, request.query.productId, user.id]);
    return ok(request, { items: result?.rows ?? [] });
  });
  app.delete<{ Params: { id: string } }>('/api/v1/fission-pipeline/correction-memory/:id', { schema: { params: idParams } }, async request => {
    const user = await workspaceUser(request, writerRoles);
    return ok(request, await withTransaction(async client => {
      const found = await client.query<{ productId: string; original: string }>(
        'SELECT m.product_id AS "productId",m.original FROM fission_transcript_correction_memory m JOIN fission_transcript_reviews r ON r.id=m.review_id AND r.workspace_id=m.workspace_id WHERE m.workspace_id=$1 AND m.id=$2 AND r.confirmed_by=$3', [user.workspaceId, request.params.id, user.id]);
      const rule = found.rows[0];
      if (!rule) throw new HttpError(404, 'CORRECTION_MEMORY_NOT_FOUND');
      await client.query('SELECT id FROM products WHERE workspace_id=$1 AND id=$2 FOR UPDATE', [user.workspaceId, rule.productId]);
      await client.query('UPDATE fission_transcript_correction_memory m SET enabled=false WHERE m.workspace_id=$1 AND m.product_id=$2 AND m.original=$3 AND EXISTS(SELECT 1 FROM fission_transcript_reviews r WHERE r.id=m.review_id AND r.workspace_id=m.workspace_id AND r.confirmed_by=$4)',
        [user.workspaceId, rule.productId, rule.original, user.id]);
      await audit(client, user.workspaceId, user.id, 'fission.transcript.memory.disable', 'transcript_correction_memory', request.params.id, request.requestId);
      return { disabled: true };
    }));
  });
}
