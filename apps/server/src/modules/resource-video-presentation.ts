import {createHash,randomUUID} from 'node:crypto';
import sharp from 'sharp';
import type {PoolClient} from 'pg';
import {query,withTransaction} from '../infrastructure/postgres.js';
import {getObjectStorage} from '../infrastructure/storage.js';
import {extractVideoPoster,MAX_POSTER_BYTES,MAX_VIDEO_BYTES} from '../infrastructure/video-ingest.js';
import {HttpError} from '../infrastructure/http.js';
import {recordVideoFingerprint} from './resource-video-identity.js';

type Video={id:string;workspace_id:string;bucket:string;object_key:string;byte_size:string;metadata:Record<string,unknown>};
type Cover={bytes:Buffer;mimeType:string};
const pending=new Map<string,Promise<Cover>>();
let active=0;
const waiting:(()=>void)[]=[];
async function bounded<T>(work:()=>Promise<T>){
  if(active>=2){
    if(waiting.length>=48)throw new HttpError(503,'VIDEO_COVER_BUSY','封面正在处理中，请稍后重试');
    await new Promise<void>(resolve=>waiting.push(resolve));
  }else active++;
  try{return await work();}finally{const next=waiting.shift();if(next)next();else active--;}
}
async function videoAsset(workspaceId:string,assetId:string){
  const row=(await query<Video>(`SELECT id,workspace_id,bucket,object_key,byte_size,metadata FROM assets
    WHERE workspace_id=$1 AND id=$2 AND asset_type='video' AND status='ready' AND deleted_at IS NULL AND byte_size>0`,[workspaceId,assetId]))?.rows[0];
  if(!row)throw new HttpError(404,'VIDEO_ASSET_NOT_FOUND');
  return row;
}
async function lockSnapshot(client:PoolClient,video:Video){
  const current=await client.query(`SELECT id FROM assets WHERE workspace_id=$1 AND id=$2 AND bucket=$3
    AND object_key=$4 AND byte_size=$5 AND status='ready' AND deleted_at IS NULL FOR UPDATE`,
  [video.workspace_id,video.id,video.bucket,video.object_key,video.byte_size]);
  if(!current.rowCount)throw new HttpError(409,'VIDEO_ASSET_CHANGED','视频已变化，请刷新后重试');
}
async function readVideo(video:Video){
  if(Number(video.byte_size)>MAX_VIDEO_BYTES)throw new HttpError(422,'VIDEO_TOO_LARGE','视频超过封面处理大小限制');
  const storage=getObjectStorage(),object=await storage.inspectObject(video.bucket,video.object_key);
  if(!object)throw new HttpError(404,'ASSET_OBJECT_NOT_FOUND','视频原文件已不存在，请重新上传');
  if(object.byteSize!==Number(video.byte_size))throw new HttpError(409,'ASSET_OBJECT_SIZE_MISMATCH','视频文件不完整，请重新上传');
  const bytes=await storage.readObject(video.bucket,video.object_key,MAX_VIDEO_BYTES);
  if(bytes.length!==Number(video.byte_size))throw new HttpError(409,'ASSET_OBJECT_SIZE_MISMATCH','视频文件不完整，请重新上传');
  return bytes;
}
async function imageCover(bucket:string,key:string):Promise<Cover|null>{
  const storage=getObjectStorage(),object=await storage.inspectObject(bucket,key);
  if(!object||object.byteSize<=0||object.byteSize>MAX_POSTER_BYTES)return null;
  const bytes=await storage.readObject(bucket,key,MAX_POSTER_BYTES);
  try{
    const info=await sharp(bytes,{limitInputPixels:40000000}).metadata();
    const mimeType=({jpeg:'image/jpeg',png:'image/png',webp:'image/webp',avif:'image/avif',gif:'image/gif'} as Record<string,string>)[info.format??''];
    await sharp(bytes,{limitInputPixels:40000000}).resize({width:1,height:1,fit:'inside'}).toBuffer();
    return mimeType&&info.width&&info.height?{bytes,mimeType}:null;
  }catch{return null;}
}
async function saveCover(video:Video,object:{bucket:string;objectKey:string},cover:Cover){
  await withTransaction(async client=>{
    await lockSnapshot(client,video);
    // Repeated requests/processes may publish the same legacy poster; keep one row per object.
    const exists=await client.query('SELECT id FROM assets WHERE workspace_id=$1 AND source_asset_id=$2 AND bucket=$3 AND object_key=$4 AND deleted_at IS NULL',
      [video.workspace_id,video.id,object.bucket,object.objectKey]);
    if(exists.rowCount)return;
    await client.query(`INSERT INTO assets(workspace_id,storage_provider,bucket,object_key,asset_type,mime_type,byte_size,status,source_asset_id,metadata)
      VALUES($1,$2,$3,$4,'thumbnail',$5,$6,'ready',$7,'{"kind":"resource-video-poster"}'::jsonb)`,
    [video.workspace_id,getObjectStorage().storageProvider,object.bucket,object.objectKey,cover.mimeType,cover.bytes.length,video.id]);
  });
}
async function resolveCover(workspaceId:string,assetId:string):Promise<Cover>{
  const video=await videoAsset(workspaceId,assetId);
  const covers=await query<{bucket:string;object_key:string}>(`SELECT c.bucket,c.object_key FROM assets c WHERE c.workspace_id=$1
    AND (c.source_asset_id=$2 OR c.id::text=$3 OR c.id IN (SELECT a.id FROM video_materials v JOIN assets a
      ON a.id::text=v.metadata->>'coverAssetId' AND a.workspace_id=v.workspace_id WHERE v.workspace_id=$1 AND v.asset_id=$2))
    AND c.asset_type IN ('thumbnail','image') AND c.mime_type LIKE 'image/%' AND c.status='ready'
    AND c.deleted_at IS NULL AND c.byte_size>0 AND c.byte_size<=8388608 ORDER BY c.created_at DESC,c.id DESC LIMIT 16`,
  [workspaceId,assetId,typeof video.metadata.coverAssetId==='string'?video.metadata.coverAssetId:null]);
  for(const row of covers?.rows??[]){const cover=await imageCover(row.bucket,row.object_key);if(cover)return cover;}
  // Legacy generation outputs stored PNGs beside their videos, without thumbnail asset rows.
  const legacy=video.metadata.posterObjectKey;
  if(typeof legacy==='string'&&legacy===video.object_key+'.poster.png'){
    const cover=await imageCover(video.bucket,legacy);
    if(cover){await saveCover(video,{bucket:video.bucket,objectKey:legacy},cover);return cover;}
  }
  const bytes=await readVideo(video);
  const poster=await extractVideoPoster(bytes),storage=getObjectStorage();
  const published=await storage.putObject({bucket:video.bucket,objectKey:workspaceId+'/video-posters/'+assetId+'/'+randomUUID()+'.jpg',body:poster.buffer,mimeType:poster.mimeType});
  const cover={bytes:poster.buffer,mimeType:poster.mimeType};
  try{
    const receipt=await storage.inspectObject(published.bucket,published.objectKey);
    if(receipt?.byteSize!==cover.bytes.length)throw new Error('VIDEO_POSTER_WRITE_INCOMPLETE');
    await saveCover(video,published,cover);
  }catch(error){await storage.deleteObject(published.bucket,published.objectKey).catch(()=>false);throw error;}
  return cover;
}
export async function readVideoCover(workspaceId:string,assetId:string){
  const key=workspaceId+':'+assetId,existing=pending.get(key);
  if(existing)return existing;
  const task=bounded(()=>resolveCover(workspaceId,assetId)).catch(error=>{
    if(error instanceof HttpError)throw error;
    throw new HttpError(503,'VIDEO_COVER_UNAVAILABLE','视频封面暂时无法生成或读取，请稍后重试');
  });
  pending.set(key,task);
  try{return await task;}finally{if(pending.get(key)===task)pending.delete(key);}
}
export async function indexVideoAsset(workspaceId:string,assetId:string,apply=true){
  return bounded(async()=>{
    const video=await videoAsset(workspaceId,assetId),bytes=await readVideo(video);
    if(apply)await withTransaction(async client=>{await lockSnapshot(client,video);await recordVideoFingerprint(client,workspaceId,assetId,bytes);});
    return {video,byteSize:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
  });
}
