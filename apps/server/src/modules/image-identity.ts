import {createHash} from 'node:crypto';
import type {PoolClient} from 'pg';
import {HttpError} from '../infrastructure/http.js';
import sharp from 'sharp';
import {bmvbhash} from 'blockhash-core';
import {validResourceSources} from './resource-center-permissions.js';
import {sharedCatalogueWorkspaceId} from './product-selection/shared-catalogue.js';
import type {S3CompatibleStorage} from '../infrastructure/storage.js';

export const maxResourceImageBytes=8*1024*1024;
export const visualHashVersion='blockhash-16-rgba256-v1';
export function detectResourceImage(bytes:Buffer):string|undefined {
  if(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'image/png';
  if(bytes.length>=3&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return 'image/jpeg';
  if(bytes.length>=12&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP')return 'image/webp';
}
export function imageDigest(bytes:Buffer){return createHash('sha256').update(bytes).digest('hex');}
export async function visualFingerprint(bytes:Buffer):Promise<string|null>{
  try {
    const {data,info}=await sharp(bytes,{limitInputPixels:40000000,animated:false}).rotate()
      .resize(256,256,{fit:'fill'}).flatten({background:'#ffffff'}).ensureAlpha().raw().toBuffer({resolveWithObject:true});
    return bmvbhash({data,width:info.width,height:info.height},16);
  } catch { return null; }
}
export async function recordImageFingerprint(client:PoolClient,workspaceId:string,assetId:string,bytes:Buffer,mime:string,visual?:string|null){
  if(!bytes.length||bytes.length>maxResourceImageBytes||detectResourceImage(bytes)!==mime)throw Error('INVALID_IMAGE_FINGERPRINT');
  await client.query(`INSERT INTO image_fingerprints(workspace_id,asset_id,sha256,byte_size,mime_type,visual_hash,visual_version)
    VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(workspace_id,asset_id) DO UPDATE SET
    sha256=EXCLUDED.sha256,byte_size=EXCLUDED.byte_size,mime_type=EXCLUDED.mime_type,
    visual_hash=EXCLUDED.visual_hash,visual_version=EXCLUDED.visual_version,verified_at=now(),object_available=true,object_checked_at=now()`,
    [workspaceId,assetId,imageDigest(bytes),bytes.length,mime,visual??null,visual?visualHashVersion:null]);
}
export function sourceParameters(workspaceId:string,userId:string){return [workspaceId,userId,sharedCatalogueWorkspaceId()??null];}
export async function lockImageOperation(client:PoolClient,key:string){
  await client.query("SELECT set_config('lock_timeout','5s',true)");
  try{await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[key]);}
  catch(error){
    if((error as {code?:string}).code==='55P03')throw new HttpError(503,'IMAGE_RESOURCE_BUSY','该图片正在处理中，请稍后重试');
    throw error;
  }
}
export async function lockImageIdentity(client:PoolClient,workspaceId:string,userId:string,digest:string){
  await lockImageOperation(client,'image:'+workspaceId+':'+userId+':'+digest);
}
export async function findReusableImage(client:PoolClient,storage:S3CompatibleStorage,workspaceId:string,userId:string,digest:string,size:number,mime:string){
  const candidates=await client.query<{id:string;bucket:string;objectKey:string}>(validResourceSources+`
    SELECT DISTINCT a.id,a.bucket,a.object_key AS "objectKey" FROM valid_sources s
    JOIN resource_items i ON i.id=s.resource_id AND i.workspace_id=$1
    JOIN image_fingerprints f ON f.workspace_id=$1 AND f.asset_id=i.asset_id
    JOIN assets a ON a.id=f.asset_id AND a.workspace_id=$1
    WHERE f.sha256=$4 AND f.byte_size=$5 AND f.mime_type=$6 AND a.status='ready' AND a.deleted_at IS NULL
      AND a.source_asset_id IS NULL AND a.asset_type='image' AND a.byte_size=f.byte_size AND a.mime_type=f.mime_type
    ORDER BY a.id LIMIT 8`,[...sourceParameters(workspaceId,userId),digest,size,mime]);
  let missing=false;
  for(const asset of candidates.rows){
    const object=await storage.inspectObject(asset.bucket,asset.objectKey);
    const available=Boolean(object&&object.byteSize===size);
    await client.query('UPDATE image_fingerprints SET object_available=$3,object_checked_at=now() WHERE workspace_id=$1 AND asset_id=$2',[workspaceId,asset.id,available]);
    if(available)return {asset,missing};
    missing=true;
  }
  return {asset:null,missing};
}
export async function joinPersonalImageGroup(client:PoolClient,workspaceId:string,userId:string,resourceId:string,restore=false,batchId?:string){
  const fingerprint=(await client.query<{sha256:string;byte_size:string;mime_type:string}>(validResourceSources+`
    SELECT f.* FROM valid_sources s JOIN resource_items i ON i.id=s.resource_id
    JOIN image_fingerprints f ON f.workspace_id=$1 AND f.asset_id=i.asset_id
    WHERE s.resource_id=$4 AND i.category='image' LIMIT 1`,[...sourceParameters(workspaceId,userId),resourceId])).rows[0];
  if(!fingerprint)return resourceId;
  const {sha256,byte_size,mime_type}=fingerprint;
  const group=(await client.query<{id:string;hidden_at:string|null}>(`INSERT INTO resource_image_groups(id,workspace_id,user_id,sha256,byte_size,mime_type)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(workspace_id,user_id,sha256,byte_size,mime_type)
    DO UPDATE SET updated_at=now() RETURNING id,hidden_at`,[resourceId,workspaceId,userId,sha256,byte_size,mime_type])).rows[0];
  await client.query(`UPDATE resource_image_groups g SET title_override=COALESCE(g.title_override,us.title_override)
    FROM resource_user_state us WHERE g.id=$3 AND g.workspace_id=$1 AND g.user_id=$2
      AND us.workspace_id=$1 AND us.user_id=$2 AND us.resource_id=$4 AND us.hidden_at IS NULL`,[workspaceId,userId,group.id,resourceId]);
  if(!restore&&!batchId){
    await client.query(`INSERT INTO resource_user_state(workspace_id,user_id,resource_id,hidden_at)
      SELECT $1,$2,$4,max(us.hidden_at) FROM resource_image_group_members m
      LEFT JOIN resource_user_state us ON us.workspace_id=m.workspace_id AND us.user_id=m.user_id AND us.resource_id=m.resource_id
      WHERE m.workspace_id=$1 AND m.user_id=$2 AND m.group_id=$3
      HAVING count(*)>0 AND bool_and(us.hidden_at IS NOT NULL)
      ON CONFLICT(workspace_id,user_id,resource_id) DO NOTHING`,[workspaceId,userId,group.id,resourceId]);
  }
  await client.query(`INSERT INTO resource_image_group_members(workspace_id,user_id,group_id,resource_id,batch_id)
    VALUES($1,$2,$3,$4,$5) ON CONFLICT(workspace_id,user_id,resource_id) DO NOTHING`,[workspaceId,userId,group.id,resourceId,batchId??null]);
  if(restore){
    await client.query('UPDATE resource_image_groups SET hidden_at=NULL,revision=revision+1,updated_at=now() WHERE id=$1 AND user_id=$2 AND workspace_id=$3',[group.id,userId,workspaceId]);
    await client.query(`UPDATE resource_user_state SET hidden_at=NULL,updated_at=now() WHERE workspace_id=$1 AND user_id=$2
      AND resource_id IN(SELECT resource_id FROM resource_image_group_members WHERE workspace_id=$1 AND user_id=$2 AND group_id=$3)`,[workspaceId,userId,group.id]);
  }
  return group.id;
}

