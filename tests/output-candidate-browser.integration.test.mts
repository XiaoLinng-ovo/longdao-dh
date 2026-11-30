import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir,writeFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { billingTestDatabase } from './billing-test-database.mts';
import { buildApp } from '../apps/server/src/app.ts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { withGenerationExecution } from '../apps/server/src/infrastructure/generation-execution.ts';
import { storeOutputCandidate } from '../apps/server/src/modules/output-candidate-repository.ts';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.ts';

test('authenticated browser previews real private candidate through actual API without publication',{skip:!process.env.DATABASE_URL,timeout:120000},async()=>{
  const dispose=await billingTestDatabase(),app=buildApp();app.log.level='silent';
  const storage=getObjectStorage(),saved={putObject:storage.putObject,readObject:storage.readObject,inspectObject:storage.inspectObject,deleteObject:storage.deleteObject},objects=new Map<string,Buffer>();
  storage.putObject=async input=>{objects.set(input.objectKey,Buffer.from(input.body));return {bucket:'fixture',objectKey:input.objectKey,byteSize:input.body.length};};
  storage.inspectObject=async(_bucket,key)=>objects.has(key)?{byteSize:objects.get(key)!.length,mimeType:'video/mp4'}:null;
  storage.readObject=async(_bucket,key)=>{const value=objects.get(key);if(!value)throw Error('Missing fixture');return value;};
  storage.deleteObject=async(_bucket,key)=>objects.delete(key);
  const fetch=globalThis.fetch;globalThis.fetch=async()=>{throw Error('External model/network request forbidden in browser fixture');};
  let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined;
  try{
    const org=randomUUID(),workspace=randomUUID(),other=randomUUID(),user=randomUUID(),task=randomUUID(),token=randomUUID();
    await query("INSERT INTO organizations(id,name) VALUES($1,'Browser fixture')",[org]);
    for(const id of [workspace,other])await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')",[id,org]);
    await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Browser administrator')",[user,user+'@fixture.invalid']);
    await query('INSERT INTO platform_administrators(user_id) VALUES($1)',[user]);
    for(const id of [workspace,other])await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin')",[user,id]);
    const session=await createSession(user,workspace),otherSession=await createSession(user,other);
    await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,execution_token,parameters,created_by) VALUES($1,$2,'product-video','running',$3,$4,'{\"outputQualityPolicyVersion\":1}'::jsonb,$5)",[task,workspace,randomUUID(),token,user]);
    const bytes=execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=160x90:r=24:d=2','-c:v','libx264','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],{timeout:20000,windowsHide:true});
    const candidate=await withGenerationExecution(token,()=>storeOutputCandidate(workspace,task,1,'browser-fixture',{buffer:bytes,mimeType:'video/mp4',byteSize:bytes.length,width:160,height:90,durationSeconds:2,subtitleTiming:'not-applicable',voice:'',speechModel:'',timeline:[{index:1,visual:'Fixture',durationSeconds:2,frameTiming:{startFrame:0,endFrame:48}}],assemblyIntegrity:{},audioIntegrity:{}} as any));
    const entry='import React from "react";import {createRoot} from "react-dom/client";import {OutputCandidateDiagnostics} from "./apps/web/src/pages/model-config/OutputCandidateDiagnostics.tsx";import {setRequestIdentity} from "./apps/web/src/services/request-identity.ts";import "./apps/web/src/styles.css";setRequestIdentity('+JSON.stringify({userId:user,workspaceId:workspace})+');createRoot(document.getElementById("root")).render(<OutputCandidateDiagnostics/>);';
    const bundle=await build({stdin:{contents:entry,resolveDir:process.cwd(),loader:'tsx'},bundle:true,write:false,outfile:'fixture.js',jsx:'automatic',
      define:{'import.meta.env':JSON.stringify({VITE_API_BASE_URL:'same-origin',VITE_API_MODE:'server',DEV:false})},plugins:[{name:'scope-only',setup(builder){
        builder.onResolve({filter:/useSavedResourceAssets$/},()=>({path:'scope',namespace:'fixture'}));builder.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export const useResourceScope=()=>"fixture";',loader:'js'}));
      }}]});
    const js=bundle.outputFiles!.find(file=>file.path.endsWith('.js'))!.contents,css=bundle.outputFiles!.find(file=>file.path.endsWith('.css'))!.contents;
    app.get('/fixture.js',(_request,reply)=>reply.type('text/javascript').send(Buffer.from(js)));app.get('/fixture.css',(_request,reply)=>reply.type('text/css').send(Buffer.from(css)));
    app.get('/fixture',(_request,reply)=>reply.type('text/html').send('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><style>body{margin:0;padding:16px}#root{max-width:1000px;margin:auto}.card{min-width:0}</style><div id="root"></div><script src="/fixture.js"></script>'));
    const url=await app.listen({host:'127.0.0.1',port:0});
    browser=await chromium.launch({headless:true});const out='.local/candidate-authenticated-browser';await mkdir(out,{recursive:true});
    const results=[];
    for(const width of [1440,390]){
      const context=await browser.newContext({viewport:{width,height:1000}});
      await context.addCookies([{name:'ld_session',value:session.token,url,httpOnly:true},{name:'ld_csrf',value:'fixture-csrf',url}]);
      const page=await context.newPage(),errors:string[]=[];page.on('pageerror',error=>errors.push(String(error)));
      await page.route('**/*',route=>route.request().url().startsWith(url)||route.request().url().startsWith('blob:')?route.continue():route.abort());
      await page.goto(url+'/fixture');await page.getByText('未评估',{exact:true}).waitFor();
      await page.getByRole('button',{name:'预览候选第1版'}).click();await page.getByLabel('私有候选视频').waitFor();
      await page.waitForFunction(()=>document.querySelector('video')!.readyState>=2);
      const geometry=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,width:innerWidth,video:document.querySelector('video')!.getBoundingClientRect().toJSON()}));
      assert.equal(geometry.scroll,width);assert.ok(geometry.video.right<=width);assert.deepEqual(errors,[]);
      await page.screenshot({path:out+'/preview-'+width+'.png',fullPage:true});
      const generic=await page.request.get(url+'/api/v1/assets/'+candidate.candidate.assetId+'/content');assert.equal(generic.status(),404);
      await page.getByRole('button',{name:'关闭候选预览'}).click();
      await context.addCookies([{name:'ld_session',value:otherSession.token,url,httpOnly:true}]);
      await page.getByRole('button',{name:'预览候选第1版'}).click();await page.getByRole('alert').waitFor();assert.equal(await page.getByLabel('私有候选视频').count(),0);
      results.push({width,geometry,errors,workspaceSwitchBlocked:true});await context.close();
    }
    assert.equal((await query("SELECT count(*)::int AS n FROM audit_logs WHERE action='output.candidate.preview' AND resource_id=$1",[candidate.candidate.id]))!.rows[0].n,2);
    assert.deepEqual((await query('SELECT decision,published_asset_id FROM generation_output_candidates WHERE id=$1',[candidate.candidate.id]))!.rows[0],{decision:'not-assessed',published_asset_id:null});
    assert.equal((await query('SELECT count(*)::int AS n FROM billing_ledger'))!.rows[0].n,0);
    await writeFile(out+'/report.json',JSON.stringify({componentOnly:true,actualCookieAuthentication:true,actualApi:true,disposableDatabase:true,results},null,2));
  }finally{await browser?.close();await app.close();globalThis.fetch=fetch;Object.assign(storage,saved);await dispose();}
});
