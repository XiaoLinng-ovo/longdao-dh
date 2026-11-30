import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { billingTestDatabase } from './billing-test-database.mts';
import { getPool,query } from '../apps/server/src/infrastructure/postgres.ts';
import { applyDatabaseMigrations,migrationLock } from '../apps/server/src/migrations/apply.ts';

test('migration runner serializes executors, rolls back interrupted DDL and history, and skips committed files',{skip:!process.env.DATABASE_URL,timeout:90000},async()=>{
  const dispose=await billingTestDatabase(),directory=await mkdtemp(join(tmpdir(),'migration-runner-'));
  const pool=getPool()!;
  try{
    await writeFile(join(directory,'fixture.sql'),'CREATE TABLE migration_runner_fixture(id integer); SELECT 1/0;');
    await assert.rejects(()=>applyDatabaseMigrations(pool,directory),{code:'22012'});
    assert.equal((await query("SELECT to_regclass('commerce.migration_runner_fixture') AS name"))!.rows[0].name,null);
    assert.equal((await query("SELECT 1 FROM commerce.schema_migrations WHERE version='fixture.sql'"))!.rowCount,0);
    await writeFile(join(directory,'fixture.sql'),'CREATE TABLE migration_runner_fixture(id integer);');
    assert.deepEqual(await applyDatabaseMigrations(pool,directory),['fixture.sql']);
    assert.deepEqual(await applyDatabaseMigrations(pool,directory),[]);
    const holder=await pool.connect();
    try{
      await holder.query('SELECT pg_advisory_lock(hashtextextended($1,0))',[migrationLock]);
      await assert.rejects(()=>applyDatabaseMigrations(pool,directory),/MIGRATION_EXECUTOR_ALREADY_RUNNING/);
    }finally{await holder.query('SELECT pg_advisory_unlock(hashtextextended($1,0))',[migrationLock]);holder.release();}
    assert.deepEqual(await applyDatabaseMigrations(pool,directory),[]);
  }finally{await rm(directory,{recursive:true,force:true});await dispose();}
});
