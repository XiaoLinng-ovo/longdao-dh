import {randomUUID} from 'node:crypto';
import sharp from 'sharp';
import type {FastifyInstance} from 'fastify';
import {query,withTransaction} from '../infrastructure/postgres.js';
import {workspaceUser,platformUser,HttpError,uuidSchema,audit} from '../infrastructure/http.js';
import {getSessionUser} from '../infrastructure/session.js';
import {getObjectStorage} from '../infrastructure/storage.js';
import {sendMediaPreview,type PreviewObject} from '../infrastructure/media-response.js';
import {insertOutboxEvent} from '../infrastructure/outbox/index.js';
import {ok} from '../types.js';
export async function registerAppealAttachmentRoutes(app:FastifyInstance){
  app.post<{Params:{id:string};Body:Buffer}>('/api/v1/my/appeals/:id/attachments',{bodyLimit:5*1024*1024,schema:{params:{type:'object',required:['id'],properties:{id:uuidSchema}}}},async request=>{
    const user=await workspaceUser(request),storage=getObjectStorage(),requestKey=String(request.headers['x-upload-attempt-id']??'');
    if(!/^[a-f0-9-]{36}$/i.test(requestKey))throw new HttpError(400,'UPLOAD_ATTEMPT_REQUIRED');
    const mime=String(request.headers['content-type']??'').split(';')[0];
    if(!['image/png','image/jpeg','image/webp'].includes(mime)||!Buffer.isBuffer(request.body)||!request.body.length)throw new HttpError(400,'INVALID_IMAGE');
    let bytes:Buffer;
    try{bytes=await sharp(request.body,{limitInputPixels:20000000}).rotate().png().toBuffer();}catch{throw new HttpError(400,'INVALID_IMAGE','截图格式无效或尺寸过大');}
    if(bytes.length>5*1024*1024)throw new HttpError(400,'IMAGE_TOO_LARGE','截图处理后超过 5 MB');
    let objectKey:string|undefined;
    try{return ok(request,await withTransaction(async client=>{
      const appeal=(await client.query('SELECT * FROM generation_appeals WHERE id=$1 AND user_id=$2 AND workspace_id=$3 FOR UPDATE',[request.params.id,user.id,user.workspaceId])).rows[0];
      if(!appeal)throw new HttpError(404,'APPEAL_NOT_FOUND');
      const prior=(await client.query('SELECT id FROM appeal_events WHERE appeal_id=$1 AND actor_id=$2 AND request_key=$3',[appeal.id,user.id,requestKey])).rows[0];if(prior)return {saved:true};
      if(['resolved','rejected','withdrawn'].includes(appeal.status))throw new HttpError(409,'APPEAL_CLOSED');
      if(Number((await client.query('SELECT count(*) FROM appeal_attachments WHERE appeal_id=$1',[appeal.id])).rows[0].count)>=3)throw new HttpError(400,'APPEAL_ATTACHMENT_LIMIT','每个工单最多上传 3 张截图');
      objectKey=user.workspaceId+'/appeal-private/'+randomUUID()+'.png';
      await storage.putObject({objectKey,body:bytes,mimeType:'image/png',timeoutMs:15000});
      const asset=(await client.query("INSERT INTO assets(workspace_id,storage_provider,bucket,object_key,asset_type,mime_type,byte_size,status,metadata) VALUES($1,$2,$3,$4,'image','image/png',$5,'ready',$6::jsonb) RETURNING id",[user.workspaceId,storage.storageProvider,storage.defaultBucket,objectKey,bytes.length,JSON.stringify({kind:'appeal-private',ownerUserId:user.id})])).rows[0];
      const event=(await client.query("INSERT INTO appeal_events(appeal_id,actor_id,action,message,request_key) VALUES($1,$2,'supplement','用户补充了截图',$3) RETURNING id",[appeal.id,user.id,requestKey])).rows[0];
      await client.query('INSERT INTO appeal_attachments(appeal_id,event_id,asset_id) VALUES($1,$2,$3)',[appeal.id,event.id,asset.id]);
      await client.query("UPDATE generation_appeals SET version=version+1,updated_at=now(),status=CASE WHEN status='needs-info' THEN 'processing' ELSE status END WHERE id=$1",[appeal.id]);
      await insertOutboxEvent(client,{workspaceId:user.workspaceId,topic:'appeal-notifications',eventType:'appeal.updated',idempotencyKey:event.id,payload:{eventId:event.id}});
      await audit(client,user.workspaceId,user.id,'appeal.attachment','generation_appeal',appeal.id,request.requestId);return {saved:true,assetId:asset.id};
    }));}catch(error){if(objectKey)await storage.deleteObject(storage.defaultBucket,objectKey).catch(()=>undefined);throw error;}
  });
  for(const admin of [false,true])app.get<{Params:{id:string;assetId:string}}>((admin?'/api/v1/platform/generation-appeals':'/api/v1/my/appeals')+'/:id/attachments/:assetId',{schema:{params:{type:'object',required:['id','assetId'],properties:{id:uuidSchema,assetId:uuidSchema},additionalProperties:false}}},async(request,reply)=>{
    const user=admin?await platformUser(request):await getSessionUser(request);if(!user)throw new HttpError(401,'UNAUTHENTICATED');
    const row=(await query<PreviewObject>('SELECT a.bucket,a.object_key AS "objectKey",a.mime_type AS "mimeType",a.byte_size AS "byteSize" FROM appeal_attachments x JOIN generation_appeals c ON c.id=x.appeal_id JOIN assets a ON a.id=x.asset_id AND a.workspace_id=c.workspace_id WHERE c.id=$1 AND a.id=$2 AND a.status=\'ready\' AND a.deleted_at IS NULL'+(admin?'':' AND c.user_id=$3 AND c.workspace_id=$4 AND EXISTS(SELECT 1 FROM appeal_events e WHERE e.id=x.event_id AND e.public)'),admin?[request.params.id,request.params.assetId]:[request.params.id,request.params.assetId,user.id,user.workspaceId]))?.rows[0];
    if(!row)throw new HttpError(404,'APPEAL_ATTACHMENT_NOT_FOUND');return sendMediaPreview(request,reply,row);
  });
}

