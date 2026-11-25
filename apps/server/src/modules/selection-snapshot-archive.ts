import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { downloadPublicImage } from '../infrastructure/video-ingest.js';
import { getObjectStorage } from '../infrastructure/storage.js';
import { productMainImageUrl } from './fission-product-reference.js';
import { approvedCoverUrl, detectCoverImage } from './video-cover-source.js';
import { archiveAsset } from './resource-center-service.js';
import { findReusableImage, lockImageIdentity, recordImageFingerprint, visualFingerprint, joinPersonalImageGroup } from './image-identity.js';
import { resourceRetentionDays } from './resource-retention.js';

type FrozenProduct = { id: string; title: string; metadata: Record<string, unknown>; [key: string]: unknown };
type ArchiveJob = { id: string; snapshotId: string; workspaceId: string; userId: string; slot: string;
  product: FrozenProduct; attempts: number; lease: string };

async function attachImage(client: PoolClient, input: {workspaceId: string; userId: string; snapshotId: string; slot: string}, assetId: string, product: FrozenProduct) {
  const savedAt=(await client.query<{createdAt:string}>(`SELECT created_at AS "createdAt" FROM selection_snapshot_items
    WHERE snapshot_id=$1 AND source_slot=$2`,[input.snapshotId,input.slot])).rows[0]?.createdAt;
  const id = await archiveAsset(client, {workspaceId: input.workspaceId, userId: input.userId,
    type: 'snapshot', sourceId: input.snapshotId, slot: input.slot, createdAt:savedAt}, assetId);
  if (!id) throw Error('SNAPSHOT_IMAGE_UNAVAILABLE');
  await client.query(`UPDATE resource_item_sources SET source_snapshot=$5::jsonb
    WHERE workspace_id=$1 AND user_id=$2 AND source_type='snapshot' AND source_id=$3 AND source_slot=$4`,
  [input.workspaceId,input.userId,input.snapshotId,input.slot,JSON.stringify({productId:product.id,title:product.title,historicalBackfill:false})]);
  await client.query(`UPDATE resource_items SET title=$3 WHERE workspace_id=$1 AND id=$2 AND title='图片'
    AND NOT EXISTS(SELECT 1 FROM resource_item_sources WHERE resource_id=$2 AND source_type IN ('upload','manual'))`,
  [input.workspaceId,id,product.title + ' · 商品主图']);
  return id;
}

/** Freeze the product row before any network request. Never reread a newer product image on retry. */
export async function freezeSnapshotProducts(client: PoolClient, workspaceId: string, userId: string, snapshotId: string, products: FrozenProduct[]) {
  let ready=0,pending=0,missing=0,cacheReads=0;
  const cacheDeadline=Date.now()+1500;
  for (const product of products) {
    const slot=product.id + ':main';
    const url=productMainImageUrl(product.metadata?.imageUrl);
    const cache=product.metadata?.mainImageCache as {assetId?:unknown;sourceHash?:unknown} | undefined;
    let assetId: string | undefined;
    // Large selections defer remaining verification to the archive worker.
    if (cacheReads<4 && Date.now()<cacheDeadline && url && typeof cache?.assetId==='string' && cache.sourceHash===createHash('sha256').update(url).digest('hex')) {
      cacheReads++;
      const cached=(await client.query<{id:string;bucket:string;object_key:string;byte_size:string;mime_type:string}>(`SELECT id,bucket,object_key,byte_size,mime_type FROM assets WHERE workspace_id=$1 AND id::text=$2
        AND asset_type='image' AND source_asset_id IS NULL AND status='ready' AND deleted_at IS NULL AND byte_size>0
        AND metadata->>'kind'='product-main-image' AND metadata->>'productId'=$3 AND metadata->>'sourceHash'=$4`,
      [workspaceId,cache.assetId,product.id,cache.sourceHash])).rows[0];
      if(cached){
        try{
          const storage=getObjectStorage(),object=await storage.inspectObject(cached.bucket,cached.object_key);
          if(object&&object.byteSize===Number(cached.byte_size)){
            const bytes=await storage.readObject(cached.bucket,cached.object_key,8*1024*1024);
            if(bytes.length===Number(cached.byte_size)){
              await recordImageFingerprint(client,workspaceId,cached.id,bytes,cached.mime_type,await visualFingerprint(bytes));
              assetId=cached.id;
            }
          }
        }catch{ /* The frozen URL remains available for a bounded archive retry. */ }
      }
    }
    const status=assetId?'ready':url?'pending':'missing';
    await client.query(`INSERT INTO selection_snapshot_items(snapshot_id,product_id,product_snapshot,source_slot,image_asset_id,archive_status)
      VALUES($1,$2,$3::jsonb,$4,$5,$6)`,[snapshotId,product.id,JSON.stringify({...product,imageSourceUrl:url??null}),slot,assetId??null,status]);
    if (assetId) { await attachImage(client,{workspaceId,userId,snapshotId,slot},assetId,product); ready++; }
    else if (url) pending++; else missing++;
  }
  return {saved:ready>0,ready,pending,missing,failed:0};
}

export async function snapshotArchiveItems(snapshotId: string, workspaceId: string) {
  return (await query(`SELECT i.id,i.product_id AS "productId",i.product_snapshot AS "productSnapshot",i.source_slot AS "slot",
    i.image_asset_id AS "imageAssetId",i.archive_status AS "archiveStatus",i.archive_error AS "archiveError",
    i.archive_attempts AS "archiveAttempts",i.historical_backfill AS "historicalBackfill"
    FROM selection_snapshot_items i JOIN selection_snapshots s ON s.id=i.snapshot_id
    WHERE s.id=$1 AND s.workspace_id=$2 ORDER BY i.created_at,i.source_slot`,[snapshotId,workspaceId]))?.rows??[];
}

export function allowSnapshotImageUrl(url: URL) {
  if (approvedCoverUrl(url.href)) return true;
  const hosts=(process.env.SNAPSHOT_IMAGE_ALLOWED_HOSTS??'').split(',').map(host=>host.trim().toLowerCase()).filter(Boolean);
  return url.protocol==='https:' && !url.username && !url.password && (!url.port || url.port==='443') && hosts.includes(url.hostname.toLowerCase());
}

export async function processSnapshotImageArchive(download: (url:string)=>Promise<Buffer> = url=>downloadPublicImage(url,allowSnapshotImageUrl)) {
  const job=await withTransaction(async client=>{
    await client.query(`UPDATE selection_snapshot_items SET archive_status='failed',archive_error='图片归档多次中断，请手动重试',
      archive_lease=NULL,archive_lease_until=NULL,updated_at=now() WHERE archive_status='pending' AND archive_attempts>=3
      AND (archive_lease_until IS NULL OR archive_lease_until<now())`);
    const row=(await client.query<ArchiveJob>(`SELECT i.id,i.snapshot_id AS "snapshotId",s.workspace_id AS "workspaceId",
      s.created_by AS "userId",i.source_slot AS slot,i.product_snapshot AS product,i.archive_attempts AS attempts
      FROM selection_snapshot_items i JOIN selection_snapshots s ON s.id=i.snapshot_id
      WHERE i.archive_status='pending' AND i.archive_attempts<3 AND i.archive_next_at<=now()
        AND i.created_at+interval '${resourceRetentionDays} days'>now()
        AND (i.archive_lease_until IS NULL OR i.archive_lease_until<now())
        AND s.created_by IS NOT NULL ORDER BY i.archive_next_at,i.created_at LIMIT 1 FOR UPDATE OF i SKIP LOCKED`)).rows[0];
    if (!row) return undefined;
    const lease=randomUUID();
    await client.query(`UPDATE selection_snapshot_items SET archive_attempts=archive_attempts+1,archive_lease=$2,
      archive_lease_until=now()+interval '2 minutes',updated_at=now() WHERE id=$1`,[row.id,lease]);
    return {...row,lease,attempts:row.attempts+1};
  });
  if (!job) return false;
  let published: {bucket:string;objectKey:string} | undefined;
  try {
    const url=productMainImageUrl(job.product.imageSourceUrl);
    if (!url) throw Error('SNAPSHOT_IMAGE_SOURCE_INVALID');
    const bytes=await download(url);
    const format=detectCoverImage(bytes);
    if (!format || !['image/png','image/jpeg','image/webp'].includes(format.mimeType) || !bytes.length || bytes.length>8*1024*1024) {
      throw Error('SNAPSHOT_IMAGE_INVALID');
    }
    const checksum=createHash('sha256').update(bytes).digest('hex');
    const storage=getObjectStorage();
    const visual=await visualFingerprint(bytes);
    await withTransaction(async client=>{
      const owned=await client.query('SELECT 1 FROM selection_snapshot_items WHERE id=$1 AND archive_lease=$2 FOR UPDATE',[job.id,job.lease]);
      if (!owned.rowCount) throw Error('SNAPSHOT_ARCHIVE_LEASE_LOST');
      await lockImageIdentity(client,job.workspaceId,job.userId,checksum);
      const reusable=await findReusableImage(client,storage,job.workspaceId,job.userId,checksum,bytes.length,format.mimeType);
      let assetId=reusable.asset?.id;
      if (!assetId) {
        assetId=randomUUID();
        const bucket=await storage.ensureBucket();
        const objectKey=job.workspaceId+'/snapshot-images/'+assetId+'.'+format.extension;
        await storage.putObject({bucket,objectKey,body:bytes,mimeType:format.mimeType,timeoutMs:15000});
        published={bucket,objectKey};
        await client.query(`INSERT INTO assets(id,workspace_id,storage_provider,bucket,object_key,asset_type,mime_type,byte_size,checksum,status,metadata)
          VALUES($1,$2,$3,$4,$5,'image',$6,$7,$8,'ready',$9::jsonb)`,[assetId,job.workspaceId,storage.storageProvider,bucket,objectKey,
          format.mimeType,bytes.length,checksum,JSON.stringify({kind:'selection-snapshot-image',snapshotId:job.snapshotId})]);
      }
      await recordImageFingerprint(client,job.workspaceId,assetId,bytes,format.mimeType,visual);
      const resourceId=await attachImage(client,job,assetId,job.product);
      await client.query(`UPDATE selection_snapshot_items SET image_asset_id=$3,archive_status='ready',archive_error=NULL,
        archive_lease=NULL,archive_lease_until=NULL,updated_at=now() WHERE id=$1 AND archive_lease=$2`,[job.id,job.lease,assetId]);
      await joinPersonalImageGroup(client,job.workspaceId,job.userId,resourceId);
    });
  } catch {
    if (published) await getObjectStorage().deleteObject(published.bucket,published.objectKey).catch(()=>false);
    await query(`UPDATE selection_snapshot_items SET archive_status=CASE WHEN archive_attempts>=3 THEN 'failed' ELSE 'pending' END,
      archive_error='图片归档失败：源图不可读、格式不支持或存储暂不可用，可稍后重试',archive_lease=NULL,archive_lease_until=NULL,
      archive_next_at=now()+interval '30 seconds',updated_at=now() WHERE id=$1 AND archive_lease=$2`,[job.id,job.lease]);
  }
  return true;
}

export async function sweepSnapshotImageArchives() {
  // Bounded work per tick, including installations without Redis.
  for (let index=0;index<4;index++) if (!await processSnapshotImageArchive()) break;
}
