import type { FastifyInstance } from 'fastify';
import { ok } from '../types.js';
import { isDatabaseConfigured, query } from '../infrastructure/postgres.js';

export async function registerHealthRoutes(app: FastifyInstance) {
  app.get('/api/health', async (request, reply) => {
    let database: 'connected' | 'not_configured' | 'unavailable' = 'not_configured';
    if (isDatabaseConfigured()) {
      try {
        await query('SELECT 1');
        database = 'connected';
      } catch {
        database = 'unavailable';
      }
    }
    if (database === 'unavailable') reply.code(503);
    return ok(request, { status: database === 'unavailable' ? 'degraded' : 'healthy', service: 'longdao-server', database,
      release: process.env.PUBLIC_TEST_RELEASE ?? null,
      capabilities: { productImageUpload: true, dynamicPublicOrigin: true } });
  });
}
