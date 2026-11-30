import { withTransaction } from '../infrastructure/postgres.js';
import { publicAssetDeliverySql } from './output-delivery-policy.js';
import { createHash } from 'node:crypto';
import { getObjectStorage } from '../infrastructure/storage.js';

export const outputCandidateRetentionDays=30;

/** Only redundant, delivered new-policy copies expire. Failed/unknown paid evidence has no automatic TTL. */
export async function expireRedundantOutputCandidates(limit=100){
  if(!Number.isSafeInteger(limit)||limit<1||limit>1000)throw new Error('OUTPUT_CANDIDATE_RETENTION_LIMIT_INVALID');
  return withTransaction(async client=>{
    if(!(await client.query('SELECT pg_try_advisory_xact_lock(78246539) AS acquired')).rows[0].acquired)return 0;
    const due=await client.query<{id:string;task_id:string;asset_id:string;workspace_id:string}>(
      "SELECT c.id,c.task_id,c.asset_id,c.workspace_id FROM generation_output_candidates c JOIN generation_tasks t ON t.id=c.task_id AND t.workspace_id=c.workspace_id "+
      "WHERE c.private_media_expired_at IS NULL AND c.created_at<now()-interval '30 days' AND c.published_asset_id IS NOT NULL "+
      "AND c.decision IN ('qualified','qualified-with-warnings') AND t.status='succeeded' AND t.parameters->>'outputCandidateLifecycleVersion'='1' "+
      'ORDER BY c.retention_checked_at NULLS FIRST,c.created_at,c.id LIMIT $1 FOR UPDATE OF t SKIP LOCKED',[limit]);
    let expired=0,readBudget=600*1024*1024;
    for(const row of due.rows){
      await client.query('UPDATE generation_output_candidates SET retention_checked_at=now() WHERE id=$1',[row.id]);
      // A retry may share the same bytes. Lock all task aliases before locking their assets.
      const aliases=(await client.query('SELECT c.id,c.task_id,t.status,t.parameters FROM generation_output_candidates c JOIN generation_tasks t ON t.id=c.task_id AND t.workspace_id=c.workspace_id WHERE c.asset_id=$1 ORDER BY t.id FOR UPDATE OF t,c',[row.asset_id])).rows;
      if(!aliases.length||aliases.some(alias=>alias.status!=='succeeded'||alias.parameters?.outputCandidateLifecycleVersion!==1))continue;
      const files=(await client.query('SELECT id,storage_object_id,bucket,object_key,status,deleted_at FROM assets WHERE id=$1 OR id IN (SELECT published_asset_id FROM generation_output_candidates WHERE asset_id=$1) ORDER BY id FOR UPDATE',[row.asset_id])).rows;
      const candidate=files.find(file=>file.id===row.asset_id);
      if(!candidate||candidate.deleted_at||candidate.status!=='ready')continue;
      const valid=await client.query(
        'SELECT a.bucket,a.object_key,a.byte_size,c.media_sha256 FROM generation_output_candidates c JOIN assets a ON a.id=c.published_asset_id AND a.workspace_id=c.workspace_id '+
        "WHERE c.asset_id=$1 AND c.private_media_expired_at IS NULL AND c.created_at<now()-interval '30 days' "+
        "AND a.id<>c.asset_id AND a.status='ready' AND a.deleted_at IS NULL AND a.byte_size>0 "+
        'AND (a.bucket<>$2 OR a.object_key<>$3) AND '+publicAssetDeliverySql('a'),[row.asset_id,candidate.bucket,candidate.object_key]);
      // Every alias must retain independently deliverable, different stored bytes before the shared private file is removed.
      if(valid.rowCount!==aliases.length)continue;
      const hold=await client.query(
        'SELECT 1 WHERE EXISTS(SELECT 1 FROM assets alias WHERE alias.id<>$1 AND alias.deleted_at IS NULL AND ((alias.bucket=$3 AND alias.object_key=$4) OR alias.storage_object_id=$5)) OR EXISTS('+
        "SELECT 1 FROM generation_appeals a WHERE a.task_id=ANY($2::uuid[]) AND (a.status NOT IN ('resolved','rejected','withdrawn') OR a.updated_at>now()-interval '30 days')) "+
        'OR EXISTS(SELECT 1 FROM assets a WHERE a.source_asset_id=$1 AND a.deleted_at IS NULL) '+
        'OR EXISTS(SELECT 1 FROM fission_original_shots s WHERE s.asset_id=$1) '+
        'OR EXISTS(SELECT 1 FROM generation_tasks t WHERE t.input_asset_id=$1 OR t.output_asset_id=$1 '+
        "OR position($1::text in coalesce(t.input_snapshot::text,''))>0 OR position($1::text in t.parameters::text)>0) "+
        'OR EXISTS(SELECT 1 FROM generation_versions v WHERE $1=ANY(v.input_asset_ids) OR $1=ANY(v.output_asset_ids)) '+
        'OR EXISTS(SELECT 1 FROM resource_items r WHERE r.asset_id=$1) '+
        'OR EXISTS(SELECT 1 FROM video_materials v WHERE v.asset_id=$1) '+
        "OR EXISTS(SELECT 1 FROM generation_output_reviews r JOIN generation_output_candidates c ON c.id=r.candidate_id WHERE c.asset_id=$1 AND r.status IN ('running','unknown-execution'))",[row.asset_id,aliases.map(alias=>alias.task_id),candidate.bucket,candidate.object_key,candidate.storage_object_id]);
      if(hold.rowCount)continue;
      if(expired>=5)break;
      const finals=[...new Map(valid.rows.map(file=>[file.bucket+'\0'+file.object_key,file])).values()];
      const required=finals.reduce((sum,file)=>sum+Number(file.byte_size),0);
      if(!Number.isSafeInteger(required)||required<=0||required>readBudget||finals.some(file=>Number(file.byte_size)>300*1024*1024))continue;
      readBudget-=required;
      let readable=true;
      for(const file of finals){
        try{
          const bytes=await getObjectStorage().readObject(file.bucket,file.object_key,300*1024*1024);
          if(bytes.length!==Number(file.byte_size)||createHash('sha256').update(bytes).digest('hex')!==file.media_sha256){readable=false;break;}
        }catch{readable=false;break;}
      }
      if(!readable)continue;
      await client.query("UPDATE assets SET status='deleted',deleted_at=now(),updated_at=now(),metadata=coalesce(metadata,'{}'::jsonb)||jsonb_build_object('redundantCandidateExpiredAt',now()) WHERE id=$1",[row.asset_id]);
      await client.query('UPDATE generation_output_candidates SET private_media_expired_at=now(),updated_at=now() WHERE asset_id=$1',[row.asset_id]);
      const retired=await client.query('UPDATE storage_objects o SET retired_at=now() WHERE o.id=$1 AND NOT EXISTS(SELECT 1 FROM assets a WHERE a.storage_object_id=o.id AND a.deleted_at IS NULL) RETURNING id',[candidate.storage_object_id]);
      if(retired.rowCount)await client.query('INSERT INTO resource_storage_cleanup(storage_object_id) VALUES($1) ON CONFLICT DO NOTHING',[candidate.storage_object_id]);
      await client.query("INSERT INTO audit_logs(workspace_id,action,resource_type,resource_id,result) VALUES($1,'output.candidate.redundant-expired','generation_output_candidate',$2,'success')",[row.workspace_id,row.id]);
      expired++;
    }
    return expired;
  });
}
