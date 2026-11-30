import type { FastifyInstance } from 'fastify';
import { query } from '../infrastructure/postgres.js';
import { workspaceUser } from '../infrastructure/http.js';
import { ok } from '../types.js';

export async function registerReferenceQualityDiagnostics(app:FastifyInstance) {
  app.get<{Querystring:{days?:number}}>('/api/v1/fission-pipeline/analysis-policy/diagnostics',{
    schema:{querystring:{type:'object',additionalProperties:false,properties:{days:{type:'integer',minimum:1,maximum:90,default:30}}}},
  },async request=>{
    const user=await workspaceUser(request,['platform_admin']);
    // One statement gives counts and request receipts the same database snapshot.
    const result=await query<{summary:unknown}>(
      `WITH cohort AS (
        SELECT id,status,execution_token FROM generation_tasks
        WHERE workspace_id=$1 AND created_at>=now()-make_interval(days=>$2)
          AND (parameters->>'analysisPipelineVersion'='3' OR parameters->>'creativePolicyVersion'='1' OR parameters->>'outputQualityPolicyVersion'='1')
      ), latest_reports AS (
        SELECT DISTINCT ON(r.task_id,r.stage) r.task_id,r.stage,r.decision
        FROM generation_quality_reports r JOIN cohort t ON t.id=r.task_id
        WHERE r.workspace_id=$1 ORDER BY r.task_id,r.stage,r.created_at DESC,r.id DESC
      ), requests AS (
        SELECT 'creative' AS kind,r.id,r.status,r.cost_amount,r.cost_currency,r.source_request_id AS inherited,
          r.owner_token IS DISTINCT FROM t.execution_token OR t.status<>'running' AS abandoned
        FROM generation_creative_requests r JOIN cohort t ON t.id=r.task_id WHERE r.workspace_id=$1
        UNION ALL
        SELECT 'output-review',r.id,r.status,r.cost_amount,r.cost_currency,r.source_review_id,
          r.owner_token IS DISTINCT FROM t.execution_token OR t.status<>'running'
        FROM generation_output_reviews r JOIN generation_output_candidates c ON c.id=r.candidate_id AND c.workspace_id=r.workspace_id
        JOIN cohort t ON t.id=c.task_id WHERE r.workspace_id=$1
        UNION ALL
        SELECT 'reference-review',r.id,r.status,r.cost_amount,r.cost_currency,NULL::uuid,
          r.owner_token IS DISTINCT FROM t.execution_token OR t.status<>'running'
        FROM reference_review_requests r JOIN cohort t ON t.id=r.task_id WHERE r.workspace_id=$1
        UNION ALL
        SELECT 'reference-model',r.id,r.status,r.cost_amount,r.cost_currency,NULL::uuid,
          r.owner_token IS DISTINCT FROM t.execution_token OR t.status<>'running'
        FROM reference_model_requests r JOIN cohort t ON t.id=r.task_id WHERE r.workspace_id=$1
      ), unresolved AS (
        SELECT kind,count(DISTINCT coalesce(inherited,id))::int AS count FROM requests WHERE
          (status='unknown-execution' OR (status='running' AND abandoned)) GROUP BY kind
        UNION ALL
        SELECT 'reference',count(*)::int FROM reference_analysis_chunks c
          JOIN reference_analysis_runs r ON r.id=c.run_id AND r.workspace_id=c.workspace_id JOIN cohort t ON t.id=r.task_id
        WHERE c.workspace_id=$1 AND (c.status='unknown-execution' OR (c.status='running' AND
          (c.owner_token IS DISTINCT FROM t.execution_token OR t.status<>'running')))
        UNION ALL
        SELECT 'native-speech',count(DISTINCT coalesce(r.source_request_id,r.id))::int
        FROM native_speech_recovery_requests r JOIN cohort t ON t.id=r.task_id
        WHERE r.workspace_id=$1 AND (r.status='unknown-execution' OR (r.status='running' AND
          (r.owner_token IS DISTINCT FROM t.execution_token OR t.status<>'running')))
      ) SELECT jsonb_build_object(
        'days',$2::int,'generatedAt',now(),'cohortTasks',(SELECT count(*)::int FROM cohort),
        'taskStates',coalesce((SELECT jsonb_agg(s) FROM (SELECT status,count(*)::int AS count FROM cohort GROUP BY status ORDER BY status) s),'[]'::jsonb),
        'quality',coalesce((SELECT jsonb_agg(s) FROM (SELECT stage,decision,count(*)::int AS count FROM latest_reports GROUP BY stage,decision ORDER BY stage,decision) s),'[]'::jsonb),
        'tasksWithoutReports',(SELECT count(*)::int FROM cohort t WHERE NOT EXISTS(SELECT 1 FROM latest_reports r WHERE r.task_id=t.id)),
        'unresolved',coalesce((SELECT jsonb_agg(s ORDER BY kind) FROM unresolved s),'[]'::jsonb),
        'recordedCosts',coalesce((SELECT jsonb_agg(s) FROM (SELECT cost_currency AS currency,sum(cost_amount)::text AS amount,count(*)::int AS receipts
          FROM requests WHERE inherited IS NULL AND cost_amount IS NOT NULL AND cost_currency IS NOT NULL AND trim(cost_currency)<>'' GROUP BY cost_currency ORDER BY cost_currency) s),'[]'::jsonb),
        'requestsWithoutCost',(SELECT count(*)::int FROM requests WHERE inherited IS NULL AND (cost_amount IS NULL OR cost_currency IS NULL OR trim(cost_currency)='')),
        'inheritedReceipts',(SELECT count(*)::int FROM requests WHERE inherited IS NOT NULL),
        'costScope','creative-output-and-reference-model-review-only','completePipelineCost',false,
        'automaticVideoRegenerations',0
      ) AS summary`,[user.workspaceId,request.query.days??30]);
    return ok(request,result!.rows[0].summary);
  });
}
