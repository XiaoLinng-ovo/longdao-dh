import type { FastifyInstance } from 'fastify';
import { ok } from '../types.js';
import { isDatabaseConfigured, query } from '../infrastructure/postgres.js';
import {nativeSchemaReady,inspectApplicationReadiness} from '../infrastructure/application-readiness.js';

export async function registerHealthRoutes(app: FastifyInstance) {
  app.get('/api/ready',async(request,reply)=>{
    const readiness=await inspectApplicationReadiness();
    if(!readiness.ready)reply.code(503);
    return ok(request,{...readiness,release:process.env.PUBLIC_TEST_RELEASE??null});
  });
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
    let schemaReady=false;
    if(database==='connected'){try{schemaReady=await nativeSchemaReady();}catch{/* Report a degraded schema, not a healthy connection. */}}
    if(database==='connected'&&!schemaReady)database='unavailable';
    if (database === 'unavailable') reply.code(503);
    return ok(request, { status: database === 'unavailable' ? 'degraded' : 'healthy', service: 'longdao-server', database,
      schemaReady, release: process.env.PUBLIC_TEST_RELEASE ?? null,
      capabilities: { productImageUpload: true, dynamicPublicOrigin: true } });
  });
}
