import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { query, closeDatabase } from '../apps/server/src/infrastructure/postgres.js';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.js';
const workspace='20000000-0000-0000-0000-000000000001';
const reportRoot='.local/bulk-product-videos/'+workspace;
const baselineIndex=process.argv.indexOf('--baseline');
const baseline=baselineIndex<0?'.local/all-product-videos-before-bulk-upload.json':process.argv[baselineIndex+1];
if(!baseline)throw new Error('--baseline requires a snapshot file');
try {
 const before=JSON.parse(await readFile(baseline,'utf8'));
 const progress=JSON.parse(await readFile(reportRoot+'/progress.json','utf8'));
 const rows=(await query("SELECT * FROM video_materials WHERE workspace_id=$1 AND metadata->>'collectionFormat'='buyin-csv-v1' ORDER BY id",[workspace]))!.rows;
 assert.equal(rows.length,before.length,'素材总数变化');
 const byId=new Map(rows.map(r=>[r.id,r]));
 for(const old of before){const row=byId.get(old.id);assert.ok(row,'原素材丢失');
   for(const f of ['title','creator_name','views','conversion_rate','duration_seconds','product_id'])assert.deepEqual(row[f],old[f],old.id+': '+f+'变化');
   for(const f of Object.keys(old.metadata).filter(k=>/raw|score|metric|sourceProductId|sourceVideoId|sourceUrl/i.test(k)))assert.deepEqual(row.metadata[f],old.metadata[f],old.id+': '+f+'变化');
 }

 const done=progress.states.filter((s:any)=>s.status==='completed');
 const assets=(await query('SELECT * FROM assets WHERE workspace_id=$1 AND id=ANY($2::uuid[])',[workspace,done.flatMap((s:any)=>{const row=byId.get(s.sourceId);return [row?.asset_id,row?.metadata.coverAssetId].filter(Boolean);})]))!.rows;
 const assetById=new Map(assets.map(a=>[a.id,a]));
 const storage=getObjectStorage(),checks:any[]=[];
 let cursor=0;
 const concurrency=4;
 await Promise.all(Array.from({length:concurrency},async()=>{while(cursor<done.length){const s=done[cursor++]!,r=byId.get(s.sourceId);assert.ok(r);assert.equal(r.metadata.sourceProductId,s.productId);assert.equal(r.metadata.sourceVideoId,s.videoId);
   const video=assetById.get(r.asset_id),cover=assetById.get(r.metadata.coverAssetId);assert.ok(video&&cover);assert.equal(cover.source_asset_id,video.id);assert.equal(cover.asset_type,'thumbnail');
   const local=await stat(s.file),localCover=await stat(s.coverFile);assert.ok(local.size>0&&localCover.size>0);
   assert.equal(local.size,Number(video.byte_size));assert.equal(localCover.size,Number(cover.byte_size));
   assert.equal(createHash('sha256').update(await readFile(s.file)).digest('hex'),video.checksum);
   assert.equal(createHash('sha256').update(await readFile(s.coverFile)).digest('hex'),cover.checksum);
   const vu=await storage.createDownloadUrl(video.bucket,video.object_key),cu=await storage.createDownloadUrl(cover.bucket,cover.object_key);
   const vr=await fetch(vu.url,{headers:{Range:'bytes=0-1023'},signal:AbortSignal.timeout(30000)});assert.equal(vr.status,206);await vr.arrayBuffer();
   const cr=await fetch(cu.url,{signal:AbortSignal.timeout(30000)});assert.equal(cr.status,200);assert.ok(cr.headers.get('content-type')?.startsWith('image/jpeg'));await cr.arrayBuffer();
   checks.push({productId:s.productId,videoId:s.videoId,materialId:s.sourceId,rangeStatus:vr.status,coverStatus:cr.status,localBytes:local.size,coverSource:r.metadata.coverSource});
 }}));
 const result={verifiedAt:new Date().toISOString(),passed:true,materials:rows.length,metricsPreserved:true,verifiedVideos:checks.length,verifiedProducts:new Set(checks.map(c=>c.productId)).size,progress:progress.summary,checks};
 await writeFile(reportRoot+'/verification.json',JSON.stringify(result,null,2));
 console.log(JSON.stringify({...result,checks:undefined},null,2));
} catch(error) {
 await writeFile(reportRoot+'/verification.json',JSON.stringify({verifiedAt:new Date().toISOString(),passed:false,error:error instanceof Error?error.message:String(error)},null,2)).catch(()=>{});
 throw error;
} finally{await closeDatabase();}
