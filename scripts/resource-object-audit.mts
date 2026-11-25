import pg from 'pg';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join, resolve } from 'node:path';
import { inspectResourceObject, type CheckableAsset } from '../apps/server/src/modules/resource-object-integrity.ts';

const eligible = `FROM assets a WHERE a.status='ready' AND a.deleted_at IS NULL AND a.byte_size>0
  AND EXISTS(SELECT 1 FROM resource_items r
    LEFT JOIN video_materials v ON v.id=r.material_id AND v.workspace_id=r.workspace_id
    JOIN resource_item_sources s ON s.resource_id=r.id AND s.workspace_id=r.workspace_id
    WHERE r.workspace_id=a.workspace_id AND COALESCE(r.asset_id,v.asset_id)=a.id AND s.revoked_at IS NULL)`;

// The audit uses a database snapshot and HEAD only; it never changes business data or objects.
export async function auditResourceObjects(pool: pg.Pool, inspect=inspectResourceObject, pageSize=50) {
  if(!Number.isInteger(pageSize)||pageSize<1||pageSize>500)throw Error('INVALID_PAGE_SIZE');
  const client=await pool.connect();
  const startedAt=new Date().toISOString(),deadline=Date.now()+10*60*1000;
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query("SET LOCAL statement_timeout='30s'");
    const total=(await client.query('SELECT count(*)::int AS count '+eligible)).rows[0].count as number;
    const results:{assetId:string;status:string;observedBytes:number|null;checkedAt:string}[]=[];
    let after:string|null=null,complete=false;
    while(Date.now()<deadline){
      const page=await client.query<CheckableAsset>('SELECT a.id,a.workspace_id AS "workspaceId",a.bucket,a.object_key AS "objectKey",a.byte_size::text AS "byteSize" '+eligible+' AND ($1::uuid IS NULL OR a.id>$1) ORDER BY a.id LIMIT $2',[after,pageSize]);
      if(!page.rows.length){complete=true;break;}
      for(let offset=0;offset<page.rows.length;offset+=5){
        const batch=page.rows.slice(offset,offset+5);
        const checks=await Promise.all(batch.map(async asset=>({assetId:asset.id,...await inspect(asset)})));
        results.push(...checks);
      }
      after=page.rows.at(-1)!.id;
    }
    await client.query('COMMIT');
    const counts:Record<string,number>={};for(const row of results)counts[row.status]=(counts[row.status]??0)+1;
    return {startedAt,checkedAt:new Date().toISOString(),mode:'read-only',writes:0,eligible:total,checked:results.length,
      complete:complete&&results.length===total,status:!complete?'incomplete':results.every(row=>row.status==='present')?'passed':'needs-attention',counts,results,
      limits:['HEAD verifies presence and byte count, not playback or content hash.','No missing object is restored by this audit.','Database eligibility is a snapshot; storage may change while checking.']};
  }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}

async function main(){
  if(process.argv.length>2)throw Error('NO_ARGUMENTS_SUPPORTED');
  if(!process.env.DATABASE_URL)throw Error('DATABASE_URL_REQUIRED');
  const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,max:1,connectionTimeoutMillis:5000,
    options:'-c search_path=commerce,public -c default_transaction_read_only=on'});
  try{
    const report=await auditResourceObjects(pool);
    const directory=fileURLToPath(new URL('../.local/reports/',import.meta.url));await mkdir(directory,{recursive:true});
    const path=join(directory,'resource-object-audit-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json');
    await writeFile(path,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
    console.log(JSON.stringify({...report,reportPath:path},null,2));
    process.exitCode=report.status==='passed'?0:2;
  }finally{await pool.end();}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  main().catch(()=>{console.error(JSON.stringify({status:'error',code:'OBJECT_AUDIT_FAILED',detail:'Inspect connectivity and configuration; credentials and object keys are omitted.'}));process.exitCode=1;});
}
