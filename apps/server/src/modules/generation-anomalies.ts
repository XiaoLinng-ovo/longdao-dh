import type {FastifyInstance} from 'fastify';
import {query,withTransaction} from '../infrastructure/postgres.js';
import {platformUser} from '../infrastructure/http.js';
import {ok} from '../types.js';
export async function scanGenerationAnomalies(){
  return withTransaction(async client=>{
    await client.query("INSERT INTO generation_anomalies(workspace_id,task_id,reason) SELECT t.workspace_id,t.id,'failed-with-charge' FROM generation_tasks t WHERE t.status='failed' AND EXISTS(SELECT 1 FROM compute_usage_records u WHERE u.task_id=t.id AND u.status='charged' AND u.amount>COALESCE((SELECT sum(a.amount) FROM appeal_adjustments a WHERE a.usage_id=u.id AND a.status='completed'),0)) ON CONFLICT(task_id,reason) DO NOTHING");
    await client.query("INSERT INTO generation_anomalies(workspace_id,task_id,reason) SELECT t.workspace_id,t.id,'partial-stalled' FROM generation_tasks t WHERE t.status IN ('failed','running') AND t.output_asset_id IS NULL AND t.updated_at<now()-interval '1 hour' AND EXISTS(SELECT 1 FROM fission_original_shots s JOIN assets a ON a.id=s.asset_id AND a.workspace_id=s.workspace_id WHERE s.task_id=t.id AND a.status='ready' AND a.deleted_at IS NULL) ON CONFLICT(task_id,reason) DO NOTHING");
    await client.query("INSERT INTO generation_anomalies(workspace_id,task_id,reason) SELECT DISTINCT t.workspace_id,u.task_id,'possible-duplicate-charge' FROM compute_usage_records u JOIN generation_tasks t ON t.id=u.task_id WHERE u.status='charged' AND EXISTS(SELECT 1 FROM compute_usage_records other WHERE other.id<>u.id AND other.compute_account=u.compute_account AND other.provider_job_id=u.provider_job_id AND other.status='charged') ON CONFLICT(task_id,reason) DO NOTHING");
  });
}
export async function registerGenerationAnomalyRoutes(app:FastifyInstance){
  app.get('/api/v1/platform/generation-anomalies',async request=>{
    await platformUser(request);
    const rows=(await query("SELECT x.id,x.task_id AS \"taskId\",x.reason,x.detected_at AS \"detectedAt\",(SELECT a.id FROM generation_appeals a WHERE a.task_id=x.task_id ORDER BY a.updated_at DESC LIMIT 1) AS \"appealId\" FROM generation_anomalies x ORDER BY x.detected_at DESC LIMIT 100"))?.rows??[];
    return ok(request,{items:rows});
  });
}

