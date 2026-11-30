import { readdir,readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pool } from 'pg';

export const migrationLock='commerce:migrations:v1';

/** A session lock spans per-file commits; migration history commits with its DDL. */
export async function applyDatabaseMigrations(pool:Pool,directory:string,onApplied:(name:string)=>void=()=>{}){
  const client=await pool.connect();let locked=false;
  try{
    const lock=await client.query('SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS acquired',[migrationLock]);
    locked=lock.rows[0].acquired===true;
    if(!locked)throw new Error('MIGRATION_EXECUTOR_ALREADY_RUNNING');
    await client.query("SET lock_timeout='30s'");
    await client.query("SET statement_timeout='10min'");
    await client.query('CREATE SCHEMA IF NOT EXISTS commerce');
    await client.query('CREATE TABLE IF NOT EXISTS commerce.schema_migrations(version text PRIMARY KEY,applied_at timestamptz NOT NULL DEFAULT now())');
    const files=(await readdir(directory)).filter(name=>name.endsWith('.sql')).sort();
    const applied:string[]=[];
    for(const name of files){
      if((await client.query('SELECT 1 FROM commerce.schema_migrations WHERE version=$1',[name])).rowCount)continue;
      const sql=await readFile(join(directory,name),'utf8');
      await client.query('BEGIN');
      try{
        await client.query(sql);
        await client.query('INSERT INTO commerce.schema_migrations(version) VALUES($1)',[name]);
        await client.query('COMMIT');
      }catch(error){await client.query('ROLLBACK');throw error;}
      applied.push(name);onApplied(name);
    }
    return applied;
  }finally{
    // Do not return a possibly locked/configured connection to the shared pool.
    if(locked)await client.query('SELECT pg_advisory_unlock(hashtextextended($1,0))',[migrationLock]).catch(()=>undefined);
    client.release(true);
  }
}
