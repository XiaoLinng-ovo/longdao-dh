import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import pg from 'pg';
import {S3Client,GetObjectCommand,PutObjectCommand,DeleteObjectCommand} from '@aws-sdk/client-s3';
import {inspectDatabase,inspectStorage,inspectRuntime,releaseBlockers} from './resource-center-release-check.mts';
import {rehearse} from './resource-center-backup-rehearsal.mts';
import {verifyRelease} from './production-artifacts.mjs';

// Metadata probes and isolated restores only: never enqueue generation or run inference.
const [origin,manifest,previousManifest,outputArg]=process.argv.slice(2);
assert.ok(origin&&manifest&&previousManifest&&outputArg,'ORIGIN_MANIFEST_PREVIOUS_OUTPUT_REQUIRED');
const output=resolve(outputArg);await mkdir(output,{recursive:true});
const save=async(name:string,data:unknown)=>writeFile(join(output,name+'.json'),JSON.stringify(data,null,2)+'\n');
const release=await verifyRelease(resolve(manifest),{projectRoot:process.cwd()});
const previous=await verifyRelease(resolve(previousManifest),{projectRoot:process.cwd()});
const sourceUrl=process.env.DATABASE_URL!;
const pool=new pg.Pool({connectionString:sourceUrl,options:'-c search_path=commerce,public -c default_transaction_read_only=on',max:1});
const storage=new S3Client({endpoint:process.env.STORAGE_ENDPOINT,region:process.env.STORAGE_REGION??'us-east-1',forcePathStyle:true,maxAttempts:1,credentials:{accessKeyId:process.env.STORAGE_ACCESS_KEY!,secretAccessKey:process.env.STORAGE_SECRET_KEY!}});
try{
  const database=await inspectDatabase(pool,undefined,100);
  const sample=await inspectStorage(database.objects,database.eligibleObjects);
  const runtime=await inspectRuntime(origin,release.id);
  const blockers=releaseBlockers(database,sample,runtime);
  const {objects,...safeDatabase}=database;
  await save('preflight',{checkedAt:new Date().toISOString(),status:blockers.length?'blocked':'technical-preflight-passed',blockers,database:safeDatabase,storage:sample,runtime});
  assert.deepEqual(blockers,[]);
  // Audit all active ready assets, not just the gallery sample.
  const all=(await pool.query("SELECT id,bucket,object_key AS \"objectKey\",byte_size::text AS \"byteSize\" FROM assets WHERE status='ready' AND deleted_at IS NULL AND byte_size>0 ORDER BY id")).rows;
  const results=[];
  for(let i=0;i<all.length;i+=16){results.push(...await Promise.all(all.slice(i,i+16).map(async object=>(await inspectStorage([object],1)).results[0])));}
  const complete=results.length===all.length&&results.every(r=>r.status==='present');
  await save('storage-audit',{checkedAt:new Date().toISOString(),scope:'all-active-ready-assets',eligible:all.length,checked:results.length,complete,results});
  assert.ok(complete,'STORAGE_AUDIT_FAILED');
  const media=all.find(a=>Number(a.byteSize)>1024&&Number(a.byteSize)<20*1024*1024);assert.ok(media,'RESTORABLE_MEDIA_REQUIRED');
  const get=async(key:string)=>{const response=await storage.send(new GetObjectCommand({Bucket:media.bucket,Key:key}),{abortSignal:AbortSignal.timeout(30000)});return Buffer.from(await response.Body!.transformToByteArray());};
  const bytes=await get(media.objectKey),key='release-rehearsal/'+randomUUID()+'/restore.bin';
  assert.equal(bytes.length,Number(media.byteSize));
  const hash=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
  const backupFile=join(output,'media-backup.bin');await writeFile(backupFile,bytes,{flag:'wx'});
  let restored=false;
  try{await storage.send(new PutObjectCommand({Bucket:media.bucket,Key:key,Body:await readFile(backupFile)}),{abortSignal:AbortSignal.timeout(30000)});assert.equal(hash(await get(key)),hash(bytes));restored=true;}
  finally{await storage.send(new DeleteObjectCommand({Bucket:media.bucket,Key:key}),{abortSignal:AbortSignal.timeout(30000)});}
  await save('media-restore',{checkedAt:new Date().toISOString(),status:restored?'passed':'failed',assetId:media.id,bytes:bytes.length,sha256:hash(bytes),isolatedObjectRemoved:true,businessObjectsOverwritten:0,scope:'one-existing-media-file-backup-and-restore'});
  const backup=await rehearse('D:/software/pgsql/bin');await save('database-restore',backup);
  const url=new URL(sourceUrl),name='native_rollback_'+randomUUID().replaceAll('-','');
  const admin=new pg.Client({connectionString:sourceUrl});await admin.connect();let created=false;
  try{
    await admin.query('CREATE DATABASE "'+name+'"');created=true;
    const restoreUrl=new URL(url);restoreUrl.pathname='/'+name;
    await promisify(execFile)('D:/software/pgsql/bin/pg_restore.exe',['--exit-on-error','--no-owner','--no-acl','--dbname='+name,join(backup.backupDirectory,'commerce.dump')],{windowsHide:true,timeout:180000,env:{...process.env,PGHOST:url.hostname,PGPORT:url.port||'5432',PGUSER:decodeURIComponent(url.username),PGPASSWORD:decodeURIComponent(url.password)}});
    process.env.DATABASE_URL=restoreUrl.toString();process.env.ENABLE_WORKERS='false';process.env.ENABLE_VIDEO_DOWNLOADS='false';
    const {buildApp}=await import(pathToFileURL(join(previous.serverEntry,'..','app.js')).href);const app=buildApp();app.log.level='silent';
    try{assert.equal((await app.inject({url:'/api/health'})).statusCode,200);assert.equal((await app.inject({url:'/api/v1/generation-tasks'})).statusCode,401);}
    finally{await app.close();const db=await import(pathToFileURL(join(previous.serverEntry,'..','infrastructure','postgres.js')).href);await db.closeDatabase();}
    await save('rollback-rehearsal',{checkedAt:new Date().toISOString(),status:'passed',previousRelease:previous.id,currentRelease:release.id,scope:'previous-api-on-restored-current-schema-workers-disabled',businessWrites:0,schemaDowngradePerformed:false,limits:['Additive-schema API compatibility only; no destructive schema downgrade is authorized.','Actual rollback requires an explicit reviewed release decision.']});
  }finally{process.env.DATABASE_URL=sourceUrl;if(created)await admin.query('DROP DATABASE "'+name+'"');await admin.end();}
  console.log(JSON.stringify({status:'passed',release:release.id,storageChecked:all.length,verifiedTables:backup.verifiedTables,output}));
}finally{storage.destroy();await pool.end();}
