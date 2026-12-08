import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import pg from 'pg';

function run(args,env) {
 return new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,args,{env,stdio:'inherit',windowsHide:true});
  child.on('error',reject);child.on('close',code=>code===0?resolve():reject(new Error('Test command exited '+code)));
 });
}
// A running development worker claims all queued workspaces. Use a separate
// temporary database rather than racing it or stopping the user's API server.
const name='longdao_video_test_'+randomBytes(8).toString('hex');
let admin,created=false;
try {
 if(!process.env.DATABASE_URL)throw new Error('DATABASE_URL is required for isolated integration tests');
 admin=new pg.Client({connectionString:process.env.DATABASE_URL,ssl:process.env.DATABASE_SSL==='true'?{rejectUnauthorized:false}:undefined});
 await admin.connect();await admin.query('CREATE DATABASE "'+name+'"');created=true;
 const url=new URL(process.env.DATABASE_URL);url.pathname='/'+name;
 const env={...process.env,DATABASE_URL:url.href};
 await run(['--import','tsx','--input-type=module','-e',
  "import pg from 'pg'; import {applyDatabaseMigrations} from './apps/server/src/migrations/apply.ts'; const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,options:'-c search_path=commerce,public'}); try {await applyDatabaseMigrations(pool,'apps/server/migrations/postgres');} finally {await pool.end();}"],env);
 await run(['--import','tsx','--test','tests/video-ingest.test.mts','tests/video-resolver.test.mts','tests/dysync-client.test.mts','tests/product-video-archive.test.mts','tests/product-video-archive.integration.test.mts','tests/video-downloads.integration.test.mts'],env);
} catch(error) { console.error(error.message);process.exitCode=1; }
finally {try{if(created)await admin.query('DROP DATABASE "'+name+'" WITH (FORCE)');}finally{await admin?.end();}}
