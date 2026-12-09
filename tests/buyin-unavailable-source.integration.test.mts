import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { billingTestDatabase } from './billing-test-database.mts';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { enqueueBuyinVideoArchive, skipUnavailableBuyinArchiveJob } from '../apps/server/src/modules/buyin-video-archive.ts';
import type { DownloadJob } from '../apps/server/src/modules/video-download-service.ts';
import { importBuyinCsv } from '../apps/server/src/modules/product-selection/csv-importer.ts';

test('confirmed missing sources are fenced, hidden, covers cleaned durably, and not queued again', {skip:!process.env.DATABASE_URL,timeout:120000}, async t=>{
  const dispose=await billingTestDatabase();
  try{
    const org=randomUUID(),workspace=randomUUID(),actor=randomUUID(),product=randomUUID();
    await query("INSERT INTO organizations(id,name) VALUES($1,'Missing video tests')",[org]);
    await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Missing video tests')",[workspace,org]);
    await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Missing video tests')",[actor,actor+'@test.invalid']);
    await query("INSERT INTO products(id,workspace_id,title) VALUES($1,$2,'Keep this product')",[product,workspace]);
    async function fixture(){
      const id=randomUUID(),cover=randomUUID(),batch=randomUUID(),jobId=randomUUID(),leaseToken=randomUUID();
      const videoId=String(BigInt('0x'+id.replaceAll('-','').slice(0,15)));
      const sourceUrl=`https://www.douyin.com/video/${videoId}`;
      await query(`INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status,metadata)
        VALUES($1,$2,'missing-video-tests',$3,'thumbnail','image/jpeg',10,'ready','{"kind":"video-cover-cache"}')`,[cover,workspace,randomUUID()+'.jpg']);
      await query(`INSERT INTO video_materials(id,workspace_id,product_id,title,metadata,review_status) VALUES($1,$2,$3,'Expired source',$4::jsonb,'pending')`,
        [id,workspace,product,JSON.stringify({collectionFormat:'buyin-csv-v1',sourceVideoId:videoId,sourceUrl,downloadStatus:'queued',coverAssetId:cover,coverUrl:'https://example.invalid/cover.jpg'})]);
      await query(`INSERT INTO video_download_batches(id,workspace_id,created_by,request_key,selection) VALUES($1,$2,$3,$4,'{"purpose":"buyin-auto-archive"}')`,[batch,workspace,actor,randomUUID()]);
      await query(`INSERT INTO video_download_jobs(id,batch_id,workspace_id,ordinal,source_id,source_url,source_metadata,product_id,mode,status,attempts,lease_token)
        VALUES($1,$2,$3,0,$4,$5,'{}',$6,'browser','downloading',1,$7)`,[jobId,batch,workspace,id,sourceUrl,product,leaseToken]);
      return {id:jobId,batchId:batch,workspaceId:workspace,sourceId:id,sourceUrl,productId:product,leaseToken,attempts:1,cover} as DownloadJob & {cover:string};
    }
    await t.test('stale leases cannot delete records or covers; valid skip is idempotent',async()=>{
      const job=await fixture();
      assert.equal(await skipUnavailableBuyinArchiveJob({...job,leaseToken:randomUUID()}),false);
      assert.equal((await query('SELECT metadata FROM video_materials WHERE id=$1',[job.sourceId]))!.rows[0].metadata.archivedAt,undefined);
      assert.equal(await skipUnavailableBuyinArchiveJob(job),true);
      assert.equal(await skipUnavailableBuyinArchiveJob(job),false);
      assert.equal((await query('SELECT 1 FROM video_materials WHERE id=$1',[job.sourceId]))!.rowCount,0);
      const asset=(await query('SELECT deleted_at,storage_object_id FROM assets WHERE id=$1',[job.cover]))!.rows[0];
      assert.ok(asset.deleted_at);
      assert.equal((await query('SELECT count(*)::int AS n FROM resource_storage_cleanup WHERE storage_object_id=$1',[asset.storage_object_id]))!.rows[0].n,1);
      assert.equal((await query('SELECT status FROM video_download_jobs WHERE id=$1',[job.id]))!.rows[0].status,'cancelled');
      await query(`INSERT INTO video_materials(id,workspace_id,product_id,title,metadata,review_status) VALUES($1,$2,$3,'Previously expired',$4::jsonb,'pending')`,
        [job.sourceId,workspace,product,JSON.stringify({collectionFormat:'buyin-csv-v1',sourceVideoId:new URL(job.sourceUrl).pathname.split('/').at(-1),sourceUrl:job.sourceUrl,downloadStatus:'link_only'})]);
      assert.equal(await withTransaction(client=>enqueueBuyinVideoArchive(client,workspace,actor)),0);
      assert.equal((await query('SELECT status FROM products WHERE id=$1',[product]))!.rows[0].status,'active');
      await query(`UPDATE video_materials SET metadata=metadata||jsonb_build_object('archivedAt',now()::text) WHERE id=$1`,[job.sourceId]);
      await importBuyinCsv({workspaceId:workspace,productsFile:'fixture',videosFile:'fixture',dataPeriod:'近30天',
        rows:{confirmedEmpty:false,products:[{'商品ID':'12345','商品标题':'Product','行业类目':'服装'}],videos:[{
          '商品ID':'12345','视频ID':new URL(job.sourceUrl).pathname.split('/').at(-1)!,
          '发布时间':'2026-11-01 12:00:00','播放量':'10','视频时长(秒)':'10',
        }]}});
      const retained=(await query('SELECT metadata FROM video_materials WHERE id=$1',[job.sourceId]))!.rows[0].metadata;
      assert.ok(retained.archivedAt);
      assert.equal((await query('SELECT count(*)::int AS n FROM video_materials WHERE workspace_id=$1 AND metadata->>\'sourceVideoId\'=$2',
        [workspace,new URL(job.sourceUrl).pathname.split('/').at(-1)]))!.rows[0].n,1);
    });
    await t.test('shared covers are retained for other video records',async()=>{
      const job=await fixture();
      const sibling=randomUUID();
      await query(`INSERT INTO video_materials(id,workspace_id,product_id,title,metadata,review_status) VALUES($1,$2,$3,'Shared cover',$4::jsonb,'pending')`,
        [sibling,workspace,product,JSON.stringify({sourceUrl:'https://www.douyin.com/video/98765',downloadStatus:'link_only',coverAssetId:job.cover})]);
      assert.equal(await skipUnavailableBuyinArchiveJob(job),true);
      assert.equal((await query('SELECT deleted_at FROM assets WHERE id=$1',[job.cover]))!.rows[0].deleted_at,null);
      assert.equal((await query('SELECT metadata FROM video_materials WHERE id=$1',[sibling]))!.rows[0].metadata.archivedAt,undefined);
    });
    await t.test('historical creation references survive and ready local videos are never removed',async()=>{
      const job=await fixture();
      await query(`INSERT INTO generation_tasks(workspace_id,task_type,idempotency_key,created_by,video_id,parameters)
        VALUES($1,'product-video',$2,$3,$4,$5::jsonb)`,[workspace,randomUUID(),actor,job.sourceId,JSON.stringify({imageAssetIds:[job.cover]})]);
      assert.equal(await skipUnavailableBuyinArchiveJob(job),true);
      const metadata=(await query('SELECT metadata FROM video_materials WHERE id=$1',[job.sourceId]))!.rows[0].metadata;
      assert.ok(metadata.archivedAt);
      assert.equal(metadata.coverAssetId,undefined);
      assert.equal((await query('SELECT deleted_at FROM assets WHERE id=$1',[job.cover]))!.rows[0].deleted_at,null);
      const ready=await fixture(),asset=randomUUID();
      await query(`INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status)
        VALUES($1,$2,'missing-video-tests',$3,'video','video/mp4',100,'ready')`,[asset,workspace,randomUUID()+'.mp4']);
      await query('UPDATE video_materials SET asset_id=$2 WHERE id=$1',[ready.sourceId,asset]);
      assert.equal(await skipUnavailableBuyinArchiveJob(ready),true);
      assert.equal((await query('SELECT metadata FROM video_materials WHERE id=$1',[ready.sourceId]))!.rows[0].metadata.archivedAt,undefined);
      assert.equal((await query('SELECT deleted_at FROM assets WHERE id=$1',[ready.cover]))!.rows[0].deleted_at,null);
    });
  }finally{await dispose();}
});
