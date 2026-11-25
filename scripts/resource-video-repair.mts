import {parseArgs} from 'node:util';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {query,closeDatabase,withTransaction} from '../apps/server/src/infrastructure/postgres.js';
import {indexVideoAsset,readVideoCover} from '../apps/server/src/modules/resource-video-presentation.js';
import {inspectResourceObject,type CheckableAsset} from '../apps/server/src/modules/resource-object-integrity.js';
const {values}=parseArgs({options:{workspace:{type:'string'},apply:{type:'boolean',default:false},after:{type:'string'},limit:{type:'string',default:'100'}}});
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
if(!values.workspace||!uuid.test(values.workspace)||(values.after&&!uuid.test(values.after))||!/^([1-9]|[1-9][0-9]|100)$/.test(values.limit!))throw Error('Required: --workspace UUID [--apply] [--after UUID] [--limit 1..100]');
try{
  const assets=(await query<CheckableAsset>(`SELECT DISTINCT a.id,a.workspace_id AS "workspaceId",a.bucket,a.object_key AS "objectKey",a.byte_size::text AS "byteSize" FROM resource_items i JOIN assets a ON a.id=i.asset_id AND a.workspace_id=i.workspace_id
    WHERE i.workspace_id=$1 AND i.category IN ('video','ai-video') AND a.asset_type='video' AND a.status='ready'
      AND a.deleted_at IS NULL AND a.byte_size>0 AND ($2::uuid IS NULL OR a.id>$2) ORDER BY a.id LIMIT $3`,
  [values.workspace,values.after??null,Number(values.limit)+1]))!.rows;
  const directory=resolve('artifacts/resource-video-repair/'+new Date().toISOString().replace(/[:.]/g,'-'));
  await mkdir(directory,{recursive:true});
  // Persist the affected personal/group states before a non-destructive, resumable repair.
  if(values.apply){
    const snapshot=await withTransaction(async client=>{
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const data:Record<string,unknown>={};
      for(const table of ['resource_video_groups','resource_video_group_members','video_fingerprints','resource_user_state','resource_items','resource_item_sources','resource_object_checks','assets'])
        data[table]=(await client.query('SELECT * FROM '+table+' WHERE workspace_id=$1',[values.workspace])).rows;
      return data;
    });
    await writeFile(join(directory,'before.json'),JSON.stringify(snapshot,null,2));
  }
  const results:Record<string,unknown>[]=[];
  for(const asset of assets.slice(0,Number(values.limit))){
    const {id}=asset;
    const result:Record<string,unknown>={assetId:id};
    if(values.apply){
      const check=await inspectResourceObject(asset);result.objectStatus=check.status;
      await query(`INSERT INTO resource_object_checks(asset_id,workspace_id,bucket,object_key,expected_bytes,observed_bytes,status,checked_at)
        SELECT id,workspace_id,bucket,object_key,byte_size,$6,$7,$8 FROM assets
        WHERE id=$1 AND workspace_id=$2 AND bucket=$3 AND object_key=$4 AND byte_size=$5
        ON CONFLICT(asset_id) DO UPDATE SET bucket=EXCLUDED.bucket,object_key=EXCLUDED.object_key,expected_bytes=EXCLUDED.expected_bytes,
          observed_bytes=EXCLUDED.observed_bytes,status=EXCLUDED.status,checked_at=EXCLUDED.checked_at,checked_by=NULL
        WHERE resource_object_checks.checked_at<=EXCLUDED.checked_at`,
      [id,asset.workspaceId,asset.bucket,asset.objectKey,asset.byteSize,check.observedBytes,check.status,check.checkedAt]);
    }
    try{const indexed=await indexVideoAsset(values.workspace,id,values.apply);result.sha256=indexed.sha256;result.indexed=values.apply;}
    catch(error){result.identityError=error instanceof Error?error.message:'VIDEO_INDEX_FAILED';}
    if(values.apply)try{const cover=await readVideoCover(values.workspace,id);result.coverReady=cover.bytes.length>0;}
    catch(error){result.coverReady=false;result.coverError=error instanceof Error?error.message:'VIDEO_COVER_FAILED';}
    results.push(result);
  }
  const report={workspace:values.workspace,apply:values.apply,scanned:results.length,hasMore:assets.length>Number(values.limit),
    nextCursor:assets.length>Number(values.limit)?results.at(-1)?.assetId:null,results};
  await writeFile(join(directory,'report.json'),JSON.stringify(report,null,2));
  console.log(JSON.stringify({...report,directory},null,2));
}finally{await closeDatabase();}
