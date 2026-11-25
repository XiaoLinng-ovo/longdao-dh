import {randomUUID} from 'node:crypto';
import {withTransaction} from '../infrastructure/postgres.js';
import {audit,HttpError} from '../infrastructure/http.js';
import {storageOperationError,StorageOperationError} from '../infrastructure/storage-errors.js';
import type {S3CompatibleStorage} from '../infrastructure/storage.js';
import {archiveAsset} from './resource-center-service.js';
import {findReusableImage,imageDigest,joinPersonalImageGroup,lockImageIdentity,lockImageOperation,recordImageFingerprint,sourceParameters,visualFingerprint} from './image-identity.js';
import {validResourceSources} from './resource-center-permissions.js';

export async function saveImageUpload(input:{workspaceId:string;userId:string;bytes:Buffer;mimeType:string;extension:string;
  attemptId?:string;title?:string;requestId:string},storage:S3CompatibleStorage,assetFields:string){
  const {workspaceId,userId,bytes,mimeType,requestId}=input,digest=imageDigest(bytes),title=input.title?.trim()??'';
  const visual=await visualFingerprint(bytes);
  let published:string|undefined;
  try{return await withTransaction(async client=>{
    if(input.attemptId){
      await lockImageOperation(client,'image-attempt:'+workspaceId+':'+userId+':'+input.attemptId);
      const prior=(await client.query('SELECT * FROM image_upload_attempts WHERE workspace_id=$1 AND user_id=$2 AND attempt_id=$3',[workspaceId,userId,input.attemptId])).rows[0];
      if(prior){
        if(prior.sha256!==digest||Number(prior.byte_size)!==bytes.length||prior.mime_type!==mimeType||prior.title!==title)
          throw new HttpError(409,'IMAGE_ATTEMPT_CONFLICT','同一次上传重试的文件或名称发生变化，请重新选择文件');
        const authorized=(await client.query(validResourceSources+` SELECT 1 FROM valid_sources s JOIN resource_items i ON i.id=s.resource_id
          WHERE i.asset_id=$4 LIMIT 1`,[...sourceParameters(workspaceId,userId),prior.response.id])).rowCount;
        if(!authorized)throw new HttpError(409,'IMAGE_ATTEMPT_EXPIRED','原上传来源已失效，请重新选择文件上传');
        const object=await storage.inspectObject(prior.response.bucket,prior.response.objectKey).catch(error=>{throw storageOperationError(error);});
        if(!object||object.byteSize!==bytes.length)throw new HttpError(409,'IMAGE_ATTEMPT_OBJECT_MISSING','原文件已缺失，请重新选择文件上传');
        return {...prior.response,replayed:true};
      }
    }
    await lockImageIdentity(client,workspaceId,userId,digest);
    const reusable=await findReusableImage(client,storage,workspaceId,userId,digest,bytes.length,mimeType).catch(error=>{throw storageOperationError(error);});
    let assetId=reusable.asset?.id;
    let outcome:'new'|'reused'|'restored'|'resaved'=reusable.missing?'resaved':assetId?'reused':'new';
    if(assetId){
      const state=(await client.query(`SELECT us.hidden_at,g.hidden_at AS group_hidden FROM resource_items i
        LEFT JOIN resource_user_state us ON us.workspace_id=$1 AND us.user_id=$2 AND us.resource_id=i.id
        LEFT JOIN resource_image_group_members m ON m.workspace_id=$1 AND m.user_id=$2 AND m.resource_id=i.id
        LEFT JOIN resource_image_groups g ON g.workspace_id=$1 AND g.user_id=$2 AND g.id=m.group_id AND g.enabled
        WHERE i.workspace_id=$1 AND i.asset_id=$3`,[workspaceId,userId,assetId])).rows[0];
      if(state?.hidden_at||state?.group_hidden)outcome='restored';
    }else{
      const objectKey=workspaceId+'/product-reference/'+randomUUID()+'.'+input.extension;
      try{await storage.putObject({objectKey,body:bytes,mimeType,timeoutMs:15000});published=objectKey;}
      catch(error){throw storageOperationError(error);}
      const inserted=await client.query(`INSERT INTO assets(workspace_id,storage_provider,bucket,object_key,asset_type,mime_type,byte_size,checksum,status)
        VALUES($1,$2,$3,$4,'image',$5,$6,$7,'ready') RETURNING id`,[workspaceId,storage.storageProvider,storage.defaultBucket,objectKey,mimeType,bytes.length,digest]);
      assetId=inserted.rows[0].id as string;
      await recordImageFingerprint(client,workspaceId,assetId,bytes,mimeType,visual);
      await audit(client,workspaceId,userId,'asset.create','asset',assetId,requestId);
    }
    const resourceId=await archiveAsset(client,{workspaceId,userId,type:'upload',sourceId:assetId,restore:true},assetId);
    if(!resourceId)throw Error('IMAGE_ARCHIVE_FAILED');
    const itemId=await joinPersonalImageGroup(client,workspaceId,userId,resourceId,true);
    // A filename is an initial title, never an overwrite of an existing personal name.
    if(title&&outcome==='new'){
      await client.query(`INSERT INTO resource_user_state(workspace_id,user_id,resource_id,title_override) VALUES($1,$2,$3,$4)
        ON CONFLICT(workspace_id,user_id,resource_id) DO UPDATE SET title_override=COALESCE(resource_user_state.title_override,EXCLUDED.title_override)`,[workspaceId,userId,resourceId,title]);
      await client.query('UPDATE resource_image_groups SET title_override=COALESCE(title_override,$4) WHERE workspace_id=$1 AND user_id=$2 AND id=$3',[workspaceId,userId,itemId,title]);
    }
    await audit(client,workspaceId,userId,'image.upload.'+outcome,'asset',assetId,requestId);
    const asset=(await client.query('SELECT '+assetFields+' FROM assets WHERE workspace_id=$1 AND id=$2',[workspaceId,assetId])).rows[0];
    const response={...asset,resourceCenter:{saved:true,itemId,outcome},deduplication:{outcome,avoidedBytes:reusable.asset?bytes.length:0}};
    if(input.attemptId)await client.query(`INSERT INTO image_upload_attempts(workspace_id,user_id,attempt_id,sha256,byte_size,mime_type,title,response)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,[workspaceId,userId,input.attemptId,digest,bytes.length,mimeType,title,JSON.stringify(response)]);
    return response;
  });}catch(error){
    if(published)await storage.deleteObject(storage.defaultBucket,published);
    if(error instanceof HttpError||error instanceof StorageOperationError)throw error;
    throw new HttpError(500,'ASSET_REGISTRATION_FAILED','图片资料保存失败，请稍后重试');
  }
}

