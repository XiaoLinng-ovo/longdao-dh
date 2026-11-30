import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { query,withTransaction } from '../infrastructure/postgres.js';
import { HttpError,workspaceUser,platformUser,idParams,pageProperties,pageResult,audit } from '../infrastructure/http.js';
import { getObjectStorage } from '../infrastructure/storage.js';
import { ok } from '../types.js';

export async function registerOutputCandidateDiagnostics(app:FastifyInstance){
  const root='/api/v1/fission-pipeline/output-candidates';
  app.get<{Querystring:{page?:number;pageSize?:number;days?:number}}>(root,{schema:{querystring:{type:'object',additionalProperties:false,
    properties:{...pageProperties,days:{type:'integer',minimum:1,maximum:90,default:30}}}}},async request=>{
    await platformUser(request);const user=await workspaceUser(request,['platform_admin']);
    const page=request.query.page??1,size=request.query.pageSize??20,days=request.query.days??30;
    const result=await query(
      'WITH scoped AS (SELECT c.id,c.task_id AS "taskId",c.variant_index AS "variantIndex",c.decision,c.created_at AS "createdAt",'+
      '(c.published_asset_id IS NOT NULL) AS published,(a.status=\'ready\' AND a.deleted_at IS NULL AND a.byte_size>0 AND a.byte_size<=314572800) AS "canPreview",t.status AS "taskStatus" '+
      'FROM generation_output_candidates c JOIN generation_tasks t ON t.id=c.task_id AND t.workspace_id=c.workspace_id '+
      'JOIN assets a ON a.id=c.asset_id AND a.workspace_id=c.workspace_id WHERE c.workspace_id=$1 AND c.created_at>=now()-make_interval(days=>$2)) '+
      'SELECT p.*,stats.total FROM (SELECT count(*)::int AS total FROM scoped) stats LEFT JOIN LATERAL '+
      '(SELECT * FROM scoped ORDER BY "createdAt" DESC,id DESC LIMIT $3 OFFSET $4) p ON true',[user.workspaceId,days,size,(page-1)*size]);
    const items=(result?.rows??[]).filter(row=>row.id!==null).map(({total:_total,...row})=>row);
    return ok(request,pageResult(items,result?.rows[0]?.total??0,page,size));
  });
  app.post<{Params:{id:string};Body:{purpose:'quality-diagnosis'}}>(root+'/:id/preview',{schema:{params:idParams,body:{type:'object',additionalProperties:false,required:['purpose'],properties:{purpose:{const:'quality-diagnosis'}}}}},async(request,reply)=>{
    await platformUser(request);const user=await workspaceUser(request,['platform_admin']);
    const row=(await query('SELECT c.asset_id,c.media_sha256,a.bucket,a.object_key,a.byte_size FROM generation_output_candidates c JOIN assets a ON a.id=c.asset_id AND a.workspace_id=c.workspace_id WHERE c.id=$1 AND c.workspace_id=$2 AND a.status=\'ready\' AND a.deleted_at IS NULL',[request.params.id,user.workspaceId]))?.rows[0];
    if(!row)throw new HttpError(404,'OUTPUT_CANDIDATE_MISSING');
    if(Number(row.byte_size)<=0||Number(row.byte_size)>300*1024*1024)throw new HttpError(409,'OUTPUT_CANDIDATE_PREVIEW_SIZE_INVALID');
    const bytes=await getObjectStorage().readObject(row.bucket,row.object_key,300*1024*1024);
    if(bytes.length!==Number(row.byte_size)||createHash('sha256').update(bytes).digest('hex')!==row.media_sha256)throw new HttpError(409,'OUTPUT_CANDIDATE_CORRUPTED');
    // Recheck live session and asset after I/O. Viewing is audited, never a publication or quality override.
    await platformUser(request);const current=await workspaceUser(request,['platform_admin']);
    if(current.id!==user.id||current.workspaceId!==user.workspaceId)throw new HttpError(409,'SESSION_CONTEXT_CHANGED');
    await withTransaction(async client=>{
      const live=await client.query("SELECT 1 FROM generation_output_candidates c JOIN assets a ON a.id=c.asset_id AND a.workspace_id=c.workspace_id WHERE c.id=$1 AND c.workspace_id=$2 AND c.asset_id=$3 AND c.media_sha256=$4 AND a.bucket=$5 AND a.object_key=$6 AND a.status='ready' AND a.deleted_at IS NULL FOR SHARE OF c,a",[request.params.id,user.workspaceId,row.asset_id,row.media_sha256,row.bucket,row.object_key]);
      if(!live.rowCount)throw new HttpError(409,'OUTPUT_CANDIDATE_UNAVAILABLE');
      await audit(client,user.workspaceId,user.id,'output.candidate.preview','generation_output_candidate',request.params.id,request.requestId);
    });
    return reply.header('cache-control','private, no-store, max-age=0').header('x-content-type-options','nosniff').header('content-disposition','inline; filename="quality-candidate.mp4"').type('video/mp4').send(bytes);
  });
}
