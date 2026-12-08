import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile,cp,copyFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {spawnSync} from 'node:child_process';
import pg from 'pg';
import {createRelease,verifyRelease,hashFile} from './production-artifacts.mjs';
import {evaluateReleaseGate} from './production-release-gate.mjs';
import {atomicJson,verifySite} from './public-test-site.mjs';
import {auditResourceObjects} from './resource-object-audit.mts';
import {inspectRuntime} from './resource-center-release-check.mts';
import {rehearse} from './resource-center-backup-rehearsal.mts';

const root=process.cwd(),id='native-timing-20261124-v1';
const report=join(root,'.local/reports',id),candidate=join(root,'.local/candidate-builds',id);
const pointerPath=join(root,'.local/production-active.json'),manifestPath=join(root,'.local/releases',id,'manifest.json');
const read=async(path:string)=>JSON.parse(await readFile(path,'utf8'));
const save=async(name:string,data:unknown)=>writeFile(join(report,name+'.json'),JSON.stringify(data,null,2)+'\n',{flag:'wx'});
const modules=['infrastructure/recreation-options','infrastructure/original-native-media','infrastructure/original-renderer','modules/original-shot-retry','workers/generation'];
await mkdir(report,{recursive:true});
async function run(name:string,args:string[],env:NodeJS.ProcessEnv={},cwd=root){
  const result=spawnSync(process.execPath,args,{cwd,env:{...process.env,...env},encoding:'utf8',windowsHide:true,timeout:600000,maxBuffer:24*1024*1024});
  await save(name,{checkedAt:new Date().toISOString(),status:result.status===0?'passed':'failed',exitCode:result.status,command:args,stdout:result.stdout,stderr:result.stderr});
  assert.equal(result.status,0,name+': '+result.stderr+'\n'+result.stdout?.slice(-4000));return result.stdout;
}
async function databaseCheck(requireIdle=false){
  const release=await verifyRelease(manifestPath,{projectRoot:root});
  const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,max:1,options:'-c search_path=commerce,public -c default_transaction_read_only=on -c statement_timeout=15000'});
  try{
    const applied=(await pool.query('SELECT version FROM schema_migrations ORDER BY version')).rows.map(r=>r.version);
    assert.deepEqual(applied,release.migrations.map((m:{name:string})=>m.name),'Production schema differs from release');
    const activeTasks=(await pool.query("SELECT id,task_type,status FROM generation_tasks WHERE status IN ('queued','running') ORDER BY created_at")).rows;
    if(requireIdle)assert.ok(!activeTasks.some(task=>task.status==='running'),'Generation work is running; defer switch rather than interrupt');
    return {checkedAt:new Date().toISOString(),status:'passed',database:(await pool.query('SELECT current_database() AS name')).rows[0].name,appliedMigrations:applied.length,missing:[],unknown:[],activeTasks,migrationRequired:false,schemaChanges:0,businessRowsUpdated:0,reason:'Native timing mode and measurement reports use existing JSON fields; no historical task rewrite.'};
  }finally{await pool.end();}
}
const action=process.argv[2];
if(action==='prepare'){
  const pointer=await read(pointerPath);assert.equal(pointer.id,'appeal-entry-20261124-v1','Production changed; review current release');
  await save('previous-production-active',pointer);
  const previous=await verifyRelease(resolve(root,pointer.manifestPath),{projectRoot:root});
  const paths=modules.map(m=>'apps/server/src/'+m+'.ts').concat(['apps/web/src/app/types.ts','apps/web/src/pages/content-fission/RecreationGenerationSettings.tsx','apps/web/src/pages/content-fission/recreation-options.ts','apps/web/src/pages/content-fission/FissionPartialClips.tsx','apps/web/src/pages/content-fission/FissionStageActivity.tsx','apps/web/src/services/generation-shot-retry.ts','apps/web/src/components/ShotRetrySummary.tsx']);
  const sourceHashes=await Promise.all(paths.map(async path=>({path,sha256:await hashFile(join(root,path))})));
  await mkdir(candidate,{recursive:true});
  await run('server-build',['node_modules/typescript/bin/tsc','-p','apps/server/tsconfig.json','--outDir',join(candidate,'compiled-server')]);
  await cp(join(previous.directory,'server'),join(candidate,'server'),{recursive:true,errorOnExist:true,force:false});
  for(const module of modules)for(const extension of ['.js','.js.map','.d.ts'])await copyFile(join(candidate,'compiled-server',module+extension),join(candidate,'server',module+extension));
  const web=join(candidate,'build-'+id);
  await run('web-build',[join(root,'node_modules/vite/bin/vite.js'),'build','--outDir',web],{VITE_API_MODE:'server',VITE_API_BASE_URL:'same-origin',VITE_PUBLIC_WEB_BUILD_ID:'build-'+id},join(root,'apps/web'));
  for(const source of sourceHashes)assert.equal(await hashFile(join(root,source.path)),source.sha256,'Source changed during build');
  const seal=join(candidate,'seal-root');await mkdir(join(seal,'scripts'),{recursive:true});
  await cp(join(previous.directory,'schema'),join(seal,'apps/server/migrations/postgres'),{recursive:true});
  await copyFile(join(previous.directory,'package-lock.json'),join(seal,'package-lock.json'));
  await copyFile(previous.webServerEntry,join(seal,'scripts/serve-public-web.mjs'));
  const release=await createRelease({sourceServerDir:join(candidate,'server'),sourceWebDir:web,destination:join(root,'.local/releases',id),id,projectRoot:seal});
  const changed=release.files.filter((file:{path:string;sha256:string})=>file.path.startsWith('server/')&&previous.files.find((old:{path:string})=>old.path===file.path)?.sha256!==file.sha256).map((file:{path:string})=>file.path);
  assert.ok(changed.every((path:string)=>modules.some(module=>path.startsWith('server/'+module+'.'))));
  assert.deepEqual(release.migrations,previous.migrations);
  await save('scope',{checkedAt:new Date().toISOString(),status:'passed',releaseDigest:release.digest,previous:previous.id,sourceHashes,changed,migrationRequired:false});
  console.log(JSON.stringify({id,changed,migrations:release.migrations.length}));
}else if(action==='tests'){
  await run('server-tests',['--import', './scripts/register-runtime-config.mjs','--import','tsx','--test','--test-concurrency=1','tests/original-native-timing.test.mts','tests/recreation-options.test.mts','tests/original-native-storyboard.integration.test.mts','tests/original-shot-retry.integration.test.mts','tests/original-native-workflow.mock.test.mts','tests/generation-execution-recovery.integration.test.mts']);
  await run('web-tests',['node_modules/vitest/vitest.mjs','--run','--root','apps/web','src/pages/content-fission/RecreationGenerationSettings.test.tsx','src/pages/content-fission/FissionStageActivity.test.tsx','src/components/ShotRetrySummary.test.tsx','src/pages/content-fission/FissionPartialClips.test.tsx']);
  await run('web-typecheck',['node_modules/typescript/bin/tsc','--noEmit','-p','apps/web/tsconfig.json']);
  await run('browser-fixture',['tests/native-timing.browser.mjs']);
  console.log('All native timing regression tests passed');
}else if(action==='backup'){
  await save('database-before',await databaseCheck());
  await save('database-restore',await rehearse('D:/software/pgsql/bin'));
  console.log('Fresh commerce backup and isolated restore verified');
}else if(action==='gate'){
  const release=await verifyRelease(manifestPath,{projectRoot:root});
  const database=await databaseCheck(true);await save('database-check',database);
  const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,max:1,options:'-c search_path=commerce,public -c default_transaction_read_only=on'});
  let audit;try{audit=await auditResourceObjects(pool);}finally{await pool.end();}
  await save('storage-audit',audit);assert.equal(audit.status,'passed');
  const runtime=await inspectRuntime('http://127.0.0.1:4186',id);assert.equal(runtime.status,'release-matched');
  const preflight={checkedAt:new Date().toISOString(),status:'technical-preflight-passed',blockers:[],database,runtime};await save('preflight',preflight);
  const scope=await read(join(report,'scope.json'));assert.equal(scope.releaseDigest,release.digest);
  for(const source of scope.sourceHashes)assert.equal(await hashFile(join(root,source.path)),source.sha256,'Source changed after build');
  const typechecks=[];
  for(const name of ['server-build','web-typecheck']){const path=join(report,name+'.json');assert.equal((await read(path)).status,'passed');typechecks.push({name,evidenceFile:path,evidenceSha256:await hashFile(path)});}
  await save('typecheck',{checkedAt:new Date().toISOString(),status:'passed',checks:typechecks});
  const previous=await read(join(report,'previous-production-active.json'));
  const inherited=await read(resolve(root,previous.gatePath,'..','acceptance.json'));
  assert.ok(Date.now()-Date.parse(inherited.checkedAt)<24*3600000,'Prior unchanged-surface acceptance expired');
  const replacements:Record<string,string>={'web-tests':'web-tests.json','server-tests':'server-tests.json',typecheck:'typecheck.json','browser-desktop':'browser-candidate/deployed-browser.json','browser-mobile':'browser-candidate/deployed-browser.json','database-restore':'database-restore.json'};
  const checks=[];
  for(const check of inherited.checks){
    assert.equal(await hashFile(check.evidenceFile),check.evidenceSha256);
    const evidenceFile=replacements[check.name]?join(report,replacements[check.name]):check.evidenceFile;
    assert.equal((await read(evidenceFile)).status,'passed');
    checks.push({name:check.name,status:'passed',evidenceFile,evidenceSha256:await hashFile(evidenceFile),reusedUnchangedSurface:!replacements[check.name]});
  }
  const acceptance={checkedAt:new Date().toISOString(),releaseDigest:release.digest,checks,limits:['No paid model calls or historical task retries.','Authenticated flows tested against disposable databases; deployed browser checks are unauthenticated.','Unchanged appeal/upload/permissions/media/rollback evidence reused within 24 hours; schema unchanged.']};
  await save('acceptance',acceptance);const gate=evaluateReleaseGate({release,audit,preflight,acceptance});await save('gate',gate);assert.equal(gate.status,'passed',JSON.stringify(gate.blockers));
  console.log(JSON.stringify({status:'passed',release:id,database,storageChecked:audit.checked}));
}else if(action==='switch'){
  const previous=await read(join(report,'previous-production-active.json'));assert.deepEqual(await read(pointerPath),previous,'Production changed');
  await save('pre-switch-database',await databaseCheck(true));
  await run('candidate-stop',['scripts/production-service.mjs','stop','--control-port=4206']);
  await run('production-stop',['scripts/production-service.mjs','stop','--control-port=4202']);
  try{
    await run('production-start',['scripts/production-service.mjs','start','--control-port=4202','--api-port=4212','--web-port=4182','--manifest='+manifestPath,'--gate='+join(report,'gate.json')]);
    atomicJson(pointerPath,{...previous,id,manifestPath:'.local/releases/'+id+'/manifest.json',gatePath:'.local/reports/'+id+'/gate.json',previousManifestPath:previous.manifestPath,previousPointerId:previous.id});
  }catch(error){
    await run('rollback-stop',['scripts/production-service.mjs','stop','--control-port=4202']).catch(()=>{});
    await run('rollback-start',['scripts/production-service.mjs','start','--control-port=4202','--api-port=4212','--web-port=4182','--manifest='+previous.manifestPath,'--gate='+previous.gatePath]);throw error;
  }
  console.log('Production switched to '+id);
}else if(action==='smoke'){
  assert.equal((await read(pointerPath)).id,id);
  const origin=(await read(join(root,'.local/runtime/public-web-origin.json'))).origin,targets=[];
  for(const target of ['http://127.0.0.1:4182',origin]){
    await verifySite(target,id,target===origin,'build-'+id);
    const response=await fetch(target+'/api/ready',{signal:AbortSignal.timeout(15000)}),body=await response.json();
    assert.equal(response.status,200);assert.equal(body.data?.ready,true);assert.equal(body.data?.release,id);
    targets.push({origin:target,status:'passed',readiness:body.data});
  }
  for(const name of ['browser-production','browser-public'])assert.equal((await read(join(report,name,'deployed-browser.json'))).status,'passed');
  const deployment={checkedAt:new Date().toISOString(),status:'passed',release:id,targets,database:await databaseCheck(),modelCallsTriggeredByVerification:0,businessRowsManuallyUpdated:0,historicalTasksAutomaticallyRetried:0};
  await save('deployment',deployment);console.log(JSON.stringify(deployment));
}else throw Error('Use prepare, tests, backup, gate, switch or smoke');
