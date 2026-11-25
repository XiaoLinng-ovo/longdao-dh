import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import pg from 'pg';
import {inspectStorage} from './resource-center-release-check.mts';

// Only the five known historical seed records may be quarantined; no media is deleted.
const output=resolve(process.argv[2]??'.local/reports');
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,options:'-c search_path=commerce,public',max:1});
const keys=['blush-selection','commute-makeup','dual-serum','sun-umbrella','coffee-three-ways'];
const ids=keys.map((_,i)=>'70000000-0000-0000-0000-'+String(i+1).padStart(12,'0'));
try{
  const rows=(await pool.query('SELECT *,object_key AS "objectKey",byte_size::text AS "byteSize" FROM assets WHERE id=ANY($1::uuid[]) ORDER BY id',[ids])).rows;
  assert.equal(rows.length,5);
  for(let i=0;i<rows.length;i++){assert.equal(rows[i].id,ids[i]);assert.equal(rows[i].bucket,'longdao-media');assert.equal(rows[i].object_key,'demo/videos/'+keys[i]+'.mp4');}
  const check=await inspectStorage(rows,rows.length);assert.ok(check.results.every(row=>row.status==='missing'),'SEED_FILES_NOT_CONFIRMED_MISSING');
  const file=join(output,'seed-quarantine-before.json');await writeFile(file,JSON.stringify(rows,null,2),{flag:'wx'});
  await pool.query('BEGIN');
  try{
    const result=await pool.query("UPDATE assets SET status='rejected',metadata=metadata||jsonb_build_object('lifecycleStatus','invalid','unavailableReason','HISTORICAL_SEED_OBJECT_MISSING','quarantinedAt',now()),updated_at=now() WHERE id=ANY($1::uuid[]) AND status='ready' RETURNING id",[ids]);
    assert.equal(result.rowCount,5);await pool.query('COMMIT');
    await writeFile(join(output,'seed-quarantine.json'),JSON.stringify({checkedAt:new Date().toISOString(),status:'passed',changed:result.rows,reason:'Historical migration 0009 declared files ready without providing bytes',beforeFile:file,objectsDeleted:0,recordsDeleted:0},null,2));
    console.log('Quarantined five confirmed missing historical demo assets; no files or records deleted.');
  }catch(e){await pool.query('ROLLBACK');throw e;}
}finally{await pool.end();}
