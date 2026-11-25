import {randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import {withTransaction} from '../infrastructure/postgres.js';
import {audit,HttpError} from '../infrastructure/http.js';
import {getObjectStorage,type S3CompatibleStorage} from '../infrastructure/storage.js';
import {validResourceSources} from './resource-center-permissions.js';
import {detectResourceImage,imageDigest,joinPersonalImageGroup,lockImageIdentity,maxResourceImageBytes,recordImageFingerprint,sourceParameters,visualFingerprint} from './image-identity.js';

type Scope={workspaceId:string;userId:string};
async function lockBatchCheckpoint(client:PoolClient,batchId:string,scope:Scope,expected:string|null){
  const batch=(await client.query<{state:string;checkpoint:string|null}>(
    'SELECT state,checkpoint FROM resource_image_dedup_batches WHERE id=$1 AND workspace_id=$2 AND user_id=$3 FOR UPDATE',
    [batchId,scope.workspaceId,scope.userId])).rows[0];
  if(!batch||batch.state!=='active')throw new HttpError(409,'IMAGE_MAINTENANCE_BATCH_CLOSED');
  if(batch.checkpoint!==expected)throw new HttpError(409,'IMAGE_MAINTENANCE_CHECKPOINT_CHANGED');
}
export async function maintainResourceImages(input:Scope&{apply?:boolean;batchId?:string;limit?:number;after?:string},storage:S3CompatibleStorage=getObjectStorage()){
  const limit=Math.max(1,Math.min(input.limit??50,100)),batchId=input.batchId??randomUUID();
  const batch=await withTransaction(async client=>{
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const membership=await client.query('SELECT 1 FROM memberships WHERE workspace_id=$1 AND user_id=$2',[input.workspaceId,input.userId]);
    if(!membership.rowCount)throw new HttpError(404,'IMAGE_MAINTENANCE_SCOPE_NOT_FOUND');
    return (await client.query('SELECT * FROM resource_image_dedup_batches WHERE id=$1 AND workspace_id=$2 AND user_id=$3',[batchId,input.workspaceId,input.userId])).rows[0];
  });
  if(batch&&batch.state!=='active')throw new HttpError(409,'IMAGE_MAINTENANCE_BATCH_CLOSED');
  const after:string|null=batch?batch.checkpoint:input.after??null;
  const candidates=await withTransaction(async client=>{
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    return (await client.query<{id:string;asset_id:string;bucket:string;object_key:string;mime_type:string;byte_size:string}>(validResourceSources+`
      SELECT DISTINCT i.id,i.asset_id,a.bucket,a.object_key,a.mime_type,a.byte_size FROM valid_sources s
      JOIN resource_items i ON i.id=s.resource_id AND i.workspace_id=$1 JOIN assets a ON a.id=i.asset_id AND a.workspace_id=$1
      WHERE i.category='image' AND a.status='ready' AND a.deleted_at IS NULL AND a.byte_size BETWEEN 1 AND $4
        AND a.source_asset_id IS NULL AND ($5::uuid IS NULL OR i.id>$5::uuid) ORDER BY i.id LIMIT $6`,
      [...sourceParameters(input.workspaceId,input.userId),maxResourceImageBytes,after,limit+1])).rows;
  });
  if(input.apply&&!batch)await withTransaction(async client=>{
    await client.query('INSERT INTO resource_image_dedup_batches(id,workspace_id,user_id,checkpoint) VALUES($1,$2,$3,$4)',[batchId,input.workspaceId,input.userId,after]);
    await audit(client,input.workspaceId,input.userId,'image.dedup.start','image_dedup_batch',batchId,batchId);
  });
  const items:{id:string;sha256?:string;status:string;visual?:boolean}[]=[],identities=new Map<string,number>();let added=0,checkpoint=after;
  for(const candidate of candidates.slice(0,limit)){
    try{
      const object=await storage.inspectObject(candidate.bucket,candidate.object_key);
      if(!object)throw Error('OBJECT_MISSING');
      if(object.byteSize!==Number(candidate.byte_size))throw Error('OBJECT_SIZE_MISMATCH');
      const bytes=await storage.readObject(candidate.bucket,candidate.object_key,maxResourceImageBytes),mime=detectResourceImage(bytes);
      if(!mime||mime!==candidate.mime_type||bytes.length!==Number(candidate.byte_size))throw Error('IMAGE_CONTENT_MISMATCH');
      const sha256=imageDigest(bytes),visual=await visualFingerprint(bytes),key=sha256+':'+mime+':'+bytes.length;
      identities.set(key,(identities.get(key)??0)+1);
      if(input.apply){const grouped=await withTransaction(async client=>{
        await lockBatchCheckpoint(client,batchId,input,checkpoint);
        await lockImageIdentity(client,input.workspaceId,input.userId,sha256);
        const current=await client.query(validResourceSources+` SELECT 1 FROM valid_sources s JOIN resource_items i ON i.id=s.resource_id
          JOIN assets a ON a.id=i.asset_id WHERE i.id=$4 AND a.id=$5 AND a.bucket=$6 AND a.object_key=$7 AND a.status='ready' AND a.deleted_at IS NULL LIMIT 1`,
          [...sourceParameters(input.workspaceId,input.userId),candidate.id,candidate.asset_id,candidate.bucket,candidate.object_key]);
        if(!current.rowCount)throw Error('SOURCE_REVOKED_OR_CHANGED');
        await recordImageFingerprint(client,input.workspaceId,candidate.asset_id,bytes,mime,visual);
        const before=await client.query('SELECT 1 FROM resource_image_group_members WHERE workspace_id=$1 AND user_id=$2 AND resource_id=$3',[input.workspaceId,input.userId,candidate.id]);
        await joinPersonalImageGroup(client,input.workspaceId,input.userId,candidate.id,false,batchId);
        await client.query("UPDATE resource_image_dedup_batches SET checkpoint=$2,scanned=scanned+1,grouped=grouped+$3,updated_at=now() WHERE id=$1 AND state='active'",[batchId,candidate.id,before.rowCount?0:1]);
        return before.rowCount?0:1;
      });added+=grouped;}

      items.push({id:candidate.id,sha256,status:input.apply?'indexed':'verified-preview',visual:Boolean(visual)});
    }catch(error){
      if(error instanceof HttpError)throw error;
      items.push({id:candidate.id,status:error instanceof Error?error.message:'READ_FAILED'});
      if(input.apply)await withTransaction(async client=>{
        await lockBatchCheckpoint(client,batchId,input,checkpoint);
        await client.query('UPDATE resource_image_dedup_batches SET checkpoint=$2,scanned=scanned+1,updated_at=now() WHERE id=$1',[batchId,candidate.id]);
      });
    }
    checkpoint=candidate.id;
  }
  const hasMore=candidates.length>limit;
  if(input.apply&&!hasMore)await withTransaction(async client=>{
    await lockBatchCheckpoint(client,batchId,input,checkpoint);
    await client.query("UPDATE resource_image_dedup_batches SET state='complete',updated_at=now() WHERE id=$1",[batchId]);
    await audit(client,input.workspaceId,input.userId,'image.dedup.complete','image_dedup_batch',batchId,batchId);
  });
  return {mode:input.apply?'apply':'dry-run',scope:{workspaceId:input.workspaceId,userId:input.userId},batchId:input.apply?batchId:null,
    scanned:items.length,addedMemberships:added,withinPageDuplicateCards:[...identities.values()].reduce((sum,n)=>sum+n-1,0),
    hasMore,nextCheckpoint:checkpoint,items,freedBytes:0};
}
export async function rollbackResourceImageBatch(input:Scope&{batchId:string}){
  return withTransaction(async client=>{
    const batch=(await client.query('SELECT * FROM resource_image_dedup_batches WHERE id=$1 AND workspace_id=$2 AND user_id=$3 FOR UPDATE',[input.batchId,input.workspaceId,input.userId])).rows[0];
    if(!batch)throw new HttpError(404,'IMAGE_MAINTENANCE_BATCH_NOT_FOUND');
    const removed=await client.query('DELETE FROM resource_image_group_members WHERE workspace_id=$1 AND user_id=$2 AND batch_id=$3',[input.workspaceId,input.userId,input.batchId]);
    await client.query("UPDATE resource_image_dedup_batches SET state='rolled-back',updated_at=now() WHERE id=$1",[input.batchId]);
    await audit(client,input.workspaceId,input.userId,'image.dedup.rollback','image_dedup_batch',input.batchId,input.batchId);
    return {removedMemberships:removed.rowCount,deletedAssets:0,freedBytes:0};
  });
}

