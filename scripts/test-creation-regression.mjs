import {spawn} from 'node:child_process';
import {mkdirSync,writeFileSync,appendFileSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const output=resolve(root,'artifacts/creation-regression/'+new Date().toISOString().replace(/[:.]/g,'-'));
mkdirSync(output,{recursive:true});
const nodeTests=files=>['--import', './scripts/register-runtime-config.mjs','--import','tsx','--test','--test-concurrency=1',...files.map(f=>'tests/'+f)];
const stages=[
  {name:'web',cwd:'apps/web',args:[resolve(root,'node_modules/vitest/vitest.mjs'),'run','--maxWorkers=1','--fileParallelism=false',
    'src/services/reference-image-api.test.ts','src/services/request-identity.test.ts','src/services/creation-entry.test.ts',
    'src/components/ReferenceImageOptimizer.test.tsx','src/pages/content-fission/OriginalCreativePanel.test.tsx','src/app/routes.fission.test.tsx']},
  {name:'api-isolation',args:nodeTests(['product-main-image-cache.integration.test.mts','creation-product-brief.integration.test.mts','creation-privacy.integration.test.mts','recreation-session.integration.test.mts','fission-batch-access.integration.test.mts'])},
  {name:'worker-render-retry',args:nodeTests(['fission-batches-render.integration.test.mts','original-shot-retry.test.mts','original-shot-retry.integration.test.mts','original-native-storyboard.integration.test.mts','original-shot-recovery.integration.test.mts','original-native-timing.test.mts'])},
  {name:'native-faults',args:nodeTests(['original-native-worker-faults.mock.integration.test.mts'])},
  {name:'image-browser',env:{REFERENCE_IMAGE_BROWSER_TEST:'1'},args:nodeTests(['reference-image-optimization.integration.test.mts'])},
  {name:'isolation-browser',args:['tests/creation-isolation.browser.mjs']},
  {name:'server-types',args:['node_modules/typescript/bin/tsc','-p','apps/server/tsconfig.json','--noEmit']},
  {name:'web-types',args:['node_modules/typescript/bin/tsc','-p','apps/web/tsconfig.json','--noEmit']},
];
const report={startedAt:new Date().toISOString(),status:'running',mockOnly:true,stages:[]};
const save=()=>writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));
console.log('Regression artifacts: '+output);save();
for(const stage of stages){
  const row={name:stage.name,status:'running',startedAt:new Date().toISOString(),lastOutputAt:null,args:stage.args,cwd:stage.cwd??'.'};report.stages.push(row);save();
  console.log('[START] '+stage.name);
  const log=resolve(output,stage.name+'.log');
  const code=await new Promise((done,reject)=>{
    const child=spawn(process.execPath,stage.args,{cwd:resolve(root,stage.cwd??''),env:{...process.env,...stage.env},windowsHide:true,stdio:['ignore','pipe','pipe']});
    const consume=chunk=>{const text=chunk.toString();appendFileSync(log,text);row.lastOutputAt=new Date().toISOString();save();process.stdout.write(text);};
    child.stdout.on('data',consume);child.stderr.on('data',consume);
    const heartbeat=setInterval(()=>{console.log('[MONITOR] '+stage.name+' still running; last output '+(row.lastOutputAt??'pending'));save();},30000);
    child.once('error',error=>{clearInterval(heartbeat);reject(error);});
    child.once('close',(code,signal)=>{clearInterval(heartbeat);row.signal=signal;done(code??1);});
  }).catch(error=>{row.error=String(error);return 1;});
  row.exitCode=code;row.finishedAt=new Date().toISOString();row.status=code===0?'passed':'failed';save();
  console.log('['+row.status.toUpperCase()+'] '+stage.name);
  if(code!==0){report.status='failed';break;}
}
if(report.status==='running')report.status='passed';report.finishedAt=new Date().toISOString();save();
console.log('Regression '+report.status+': '+output);process.exitCode=report.status==='passed'?0:1;

