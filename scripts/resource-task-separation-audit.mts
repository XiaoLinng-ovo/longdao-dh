import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {closeDatabase,withTransaction} from '../apps/server/src/infrastructure/postgres.js';
import {resourceProjection} from '../apps/server/src/modules/resource-center.js';
import {sharedCatalogueWorkspaceId} from '../apps/server/src/modules/product-selection/shared-catalogue.js';

// Business data is read under a read-only snapshot. Only the local report is written.
const mode=process.argv[2]??'before';
if(!['before','after'].includes(mode))throw Error('Expected before or after');
const directory=new URL('../artifacts/resource-task-separation/',import.meta.url);
try{
  const report=await withTransaction(async client=>{
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const protectedTables:Record<string,{count:number;sha256:string}>={};
    for(const table of ['generation_tasks','generation_versions','assets','fission_original_shots','original_shot_attempts','billing_ledger','resource_items','resource_item_sources','resource_user_state']){
      const rows=(await client.query(`SELECT to_jsonb(t) AS value FROM ${table} t ORDER BY to_jsonb(t)::text`)).rows;
      protectedTables[table]={count:rows.length,sha256:createHash('sha256').update(JSON.stringify(rows)).digest('hex')};
    }
    const owners=(await client.query(`SELECT DISTINCT workspace_id,created_by FROM generation_tasks WHERE created_by IS NOT NULL AND task_type IN ('product-video','batch-fission')`)).rows;
    let visiblePlaceholders=0,visibleGenerationAssets=0,hiddenGenerationAssets=0;
    for(const owner of owners){
      const rows=(await client.query(resourceProjection+` SELECT "assetId","hiddenAt" FROM visible WHERE category='ai-video'`,
        [owner.workspace_id,owner.created_by,sharedCatalogueWorkspaceId()??null])).rows;
      visiblePlaceholders+=rows.filter(row=>!row.assetId).length;
      visibleGenerationAssets+=rows.filter(row=>row.assetId&&!row.hiddenAt).length;
      hiddenGenerationAssets+=rows.filter(row=>row.assetId&&row.hiddenAt).length;
    }
    const legacy=(await client.query(`SELECT count(*)::int AS count FROM resource_items WHERE generation_task_id IS NOT NULL AND asset_id IS NULL`)).rows[0].count;
    return {checkedAt:new Date().toISOString(),readOnly:true,protectedTables,legacyPlaceholdersRetained:legacy,
      visiblePlaceholders,visibleGenerationAssets,hiddenGenerationAssets};
  });
  if(report.visiblePlaceholders)throw Error('Task-only resources leaked into the gallery');
  let unchanged:boolean|null=null;
  if(mode==='after'){
    const baseline=JSON.parse(await readFile(new URL('before.json',directory),'utf8'));
    unchanged=JSON.stringify(baseline.protectedTables)===JSON.stringify(report.protectedTables);
    if(!unchanged)throw Error('Protected business data changed; inspect before/after snapshots');
  }
  await mkdir(directory,{recursive:true});
  await writeFile(new URL(mode+'.json',directory),JSON.stringify({...report,protectedDataUnchanged:unchanged},null,2));
  console.log(JSON.stringify({mode,readOnly:true,legacyPlaceholdersRetained:report.legacyPlaceholdersRetained,
    visiblePlaceholders:report.visiblePlaceholders,visibleGenerationAssets:report.visibleGenerationAssets,hiddenGenerationAssets:report.hiddenGenerationAssets,protectedDataUnchanged:unchanged}));
}finally{await closeDatabase();}
