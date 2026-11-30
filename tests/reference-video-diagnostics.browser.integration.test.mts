import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir,writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { billingTestDatabase } from './billing-test-database.mts';
import { prepareFissionWorkbenchBrowser } from './helpers/fission-workbench-browser.mts';
import { buildApp } from '../apps/server/src/app.ts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { encryptSecret } from '../apps/server/src/modules/settings/secrets.ts';
import { authorizeReferenceVideo } from '../apps/server/src/modules/reference-video-settings.ts';

test('native video diagnostics and explicit enterprise authorization remain workspace scoped',{skip:!process.env.DATABASE_URL,timeout:180000},async t=>{
  const dispose=await billingTestDatabase(),app=buildApp(),org=randomUUID(),otherOrg=randomUUID(),workspace=randomUUID(),other=randomUUID(),actor=randomUUID(),tenant=randomUUID(),source=randomUUID();
  t.mock.method(globalThis,'fetch',async()=>{throw new Error('Read-only diagnostics must never call providers');});
  let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined;
  const directory=resolve('.local/fission-native-video-ui-browser');
  try{
    await mkdir(directory,{recursive:true});
    for(const id of [org,otherOrg])await query("INSERT INTO organizations(id,name) VALUES($1,'Native video UI fixture')",[id]);
    for(const [id,organization]of [[workspace,org],[other,otherOrg]])await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')",[id,organization]);
    await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Fixture admin')",[actor,actor+'@fixture.invalid']);
    for(const id of [workspace,other])await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin')",[actor,id]);
    await query('INSERT INTO platform_administrators(user_id) VALUES($1)',[actor]);
    await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Fixture enterprise admin')",[tenant,tenant+'@fixture.invalid']);
    for(const id of [workspace,other])await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')",[tenant,id]);
    await query('INSERT INTO enterprise_ai_settings(organization_id,enabled) VALUES($1,true)',[org]);
    await query("INSERT INTO enterprise_ai_configs(id,organization_id,name,model,secret) VALUES($1,$2,'Private fixture model','private-model',$3::jsonb)",[source,org,JSON.stringify(encryptSecret('never-render-this-secret'))]);
    await query("INSERT INTO enterprise_ai_bindings(organization_id,capability,config_id) VALUES($1,'video_analysis',$2)",[org,source]);
    const token=(await createSession(actor,workspace)).token,otherToken=(await createSession(actor,other)).token;
    const tenantToken=(await createSession(tenant,workspace)).token,otherTenantToken=(await createSession(tenant,other)).token;
    await prepareFissionWorkbenchBrowser(app);
    const url=await app.listen({host:'127.0.0.1',port:0});
    const agentCli=process.env.AGENT_BROWSER_NPX_CLI;
    if(agentCli){
      const run=promisify(execFile),observations:string[]=[];
      const agent=async(...args:string[])=>{const output=await run(process.execPath,[agentCli,'--no-install','agent-browser','--session','native-video-diagnostics',...args],{windowsHide:true,timeout:45000,maxBuffer:1024*1024});observations.push(output.stdout);return output.stdout;};
      try{
        await agent('open',url+'/model-config');
        const snapshot=await agent('snapshot','-i');assert.match(snapshot,/登录|Login|邮箱|账号/);
        await agent('screenshot',resolve(directory,'agent-browser-login.png'));
        const content=await agent('eval','document.body.innerText.trim().length > 0 && !document.querySelector("vite-error-overlay")');assert.match(content,/true/);
      }finally{await agent('close');await writeFile(resolve(directory,'agent-browser-smoke.log'),observations.join('\n'));}
    }
    browser=await chromium.launch({headless:true});
    const observations:unknown[]=[];
    for(const width of [1440,390,320]){
      const context=await browser.newContext({viewport:{width,height:1000}});
      try{
        await context.addCookies([{name:'ld_session',value:token,url,httpOnly:true},{name:'ld_csrf',value:'native-video-ui-fixture',url}]);
        const page=await context.newPage(),errors:string[]=[],forbidden:string[]=[],mutations:string[]=[];
        page.on('pageerror',error=>errors.push(String(error)));
        await page.route('**/*',route=>{const target=route.request().url();if(target.startsWith(url+'/')||target.startsWith('blob:')||target.startsWith('data:'))return route.continue();forbidden.push(target);return route.abort();});
        page.on('request',request=>{if(!['GET','HEAD','OPTIONS'].includes(request.method())&&request.url().includes('/api/'))mutations.push(request.method()+' '+new URL(request.url()).pathname);});
        await page.goto(url+'/model-config');
        const panel=page.getByRole('region',{name:'当前工作空间视频语义诊断'});
        await panel.getByText(width===1440?'未配置':'授权有效（未验真）',{exact:true}).waitFor({timeout:30000});
        await panel.getByRole('button',{name:'管理视频语义授权'}).waitFor();
        assert.equal(await panel.getByRole('button').count(),2);assert.equal(await panel.getByRole('checkbox').count(),0);
        if(width===1440)await authorizeReferenceVideo({workspaceId:workspace,actorId:actor,sourceConfigId:source,sourceRevision:1,bindingRevision:1,enterpriseRevision:1,expectedRevision:0,enabled:true,compatibilitySha256:'a'.repeat(64),outboundAuthorizationSha256:'b'.repeat(64),validUntil:new Date(Date.now()+3600000).toISOString()});
        await panel.getByRole('button',{name:'刷新视频语义诊断'}).click();await panel.getByText('授权有效（未验真）',{exact:true}).waitFor();
        await panel.getByText('未验真',{exact:true}).waitFor();await panel.getByText('未验证',{exact:true}).waitFor();
        assert.ok(!(await panel.innerText()).includes('never-render-this-secret'));
        await panel.scrollIntoViewIfNeeded();
        const geometry=await panel.evaluate(element=>({viewport:innerWidth,scroll:document.documentElement.scrollWidth,rect:element.getBoundingClientRect().toJSON(),cells:[...element.querySelectorAll('dt,dd')].map(cell=>({client:cell.clientWidth,scroll:cell.scrollWidth}))}));
        assert.equal(geometry.scroll,width);assert.ok(geometry.rect.x>=0&&geometry.rect.right<=width);
        assert.ok(geometry.cells.every(cell=>cell.scroll<=cell.client+1));
        const policyCells=await page.locator('.quality-policy-limits dd').evaluateAll(cells=>cells.map(cell=>({client:cell.clientWidth,scroll:cell.scrollWidth})));
        assert.ok(policyCells.every(cell=>cell.client>=64&&cell.scroll<=cell.client+1),'policy values need readable columns, not single-character vertical wrapping');
        await page.screenshot({path:resolve(directory,'authorized-'+width+'.png'),fullPage:true});
        await query('UPDATE enterprise_ai_bindings SET revision=2 WHERE organization_id=$1',[org]);
        await panel.getByRole('button',{name:'刷新视频语义诊断'}).click();await panel.getByText('用途绑定已变化',{exact:true}).waitFor();
        await query('UPDATE enterprise_ai_bindings SET revision=1 WHERE organization_id=$1',[org]);
        await context.addCookies([{name:'ld_session',value:otherToken,url,httpOnly:true}]);await page.reload();
        await panel.getByText('未配置',{exact:true}).waitFor();assert.equal(await panel.getByText('已登记',{exact:true}).count(),0);
        await page.screenshot({path:resolve(directory,'other-workspace-'+width+'.png'),fullPage:true});
        assert.deepEqual(errors,[]);assert.deepEqual(forbidden,[]);assert.deepEqual(mutations,[]);
        observations.push({width,geometry,actualCookieAuthentication:true,actualApi:true,crossWorkspaceStateCleared:true,errors,forbidden,mutations});
      }finally{await context.close();}
    }
    for(const width of [1440,390,320]){
      const context=await browser.newContext({viewport:{width,height:1000}});
      try{
        await context.addCookies([{name:'ld_session',value:tenantToken,url,httpOnly:true},{name:'ld_csrf',value:'enterprise-diagnostics-fixture',url}]);
        const page=await context.newPage(),errors:string[]=[],forbidden:string[]=[],mutations:string[]=[];
        page.on('pageerror',error=>errors.push(String(error)));
        await page.route('**/*',route=>{const target=route.request().url();if(target.startsWith(url+'/')||target.startsWith('blob:')||target.startsWith('data:'))return route.continue();forbidden.push(target);return route.abort();});
        page.on('request',request=>{if(!['GET','HEAD','OPTIONS'].includes(request.method())&&request.url().includes('/api/'))mutations.push(request.method()+' '+new URL(request.url()).pathname);});
        await page.goto(url+'/enterprise');
        await page.getByRole('tab',{name:'AI 配置',exact:true}).click();
        const panel=page.getByRole('region',{name:'当前工作空间视频语义诊断'});
        await panel.getByText('授权有效（未验真）',{exact:true}).waitFor({timeout:30000});
        await panel.getByRole('button',{name:'管理视频语义授权'}).waitFor();
        assert.equal(await panel.getByRole('button').count(),2);assert.equal(await panel.getByRole('checkbox').count(),0);
        assert.ok(!(await page.locator('body').innerText()).includes('never-render-this-secret'));
        await panel.scrollIntoViewIfNeeded();
        const geometry=await panel.evaluate(element=>({viewport:innerWidth,scroll:document.documentElement.scrollWidth,rect:element.getBoundingClientRect().toJSON(),cells:[...element.querySelectorAll('dt,dd')].map(cell=>({client:cell.clientWidth,scroll:cell.scrollWidth}))}));
        assert.equal(geometry.scroll,width);assert.ok(geometry.rect.x>=0&&geometry.rect.right<=width);assert.ok(geometry.cells.every(cell=>cell.scroll<=cell.client+1));
        await page.screenshot({path:resolve(directory,'enterprise-authorized-'+width+'.png'),fullPage:true});
        await panel.getByRole('button',{name:'管理视频语义授权'}).click();
        const editor=page.getByRole('region',{name:'当前工作空间视频语义授权'});
        await editor.getByText('Private fixture model / private-model',{exact:true}).waitFor();
        assert.deepEqual(mutations,[],'opening the editor must remain read-only');
        const editorGeometry=await editor.evaluate(element=>({scroll:document.documentElement.scrollWidth,rect:element.getBoundingClientRect().toJSON(),inputs:[...element.querySelectorAll('input')].map(input=>input.getBoundingClientRect().toJSON())}));
        assert.equal(editorGeometry.scroll,width);assert.ok(editorGeometry.rect.x>=0&&editorGeometry.rect.right<=width);
        assert.ok(editorGeometry.inputs.every(input=>input.x>=0&&input.right<=width));
        await editor.screenshot({path:resolve(directory,'enterprise-editor-'+width+'.png')});
        await editor.getByLabel('当前工作空间启用视频语义输入').uncheck();
        await editor.getByRole('button',{name:'保存视频语义授权'}).click();
        await panel.getByText('已停用',{exact:true}).waitFor();
        await panel.getByRole('button',{name:'管理视频语义授权'}).click();
        await editor.getByText('Private fixture model / private-model',{exact:true}).waitFor();
        await editor.getByLabel('当前工作空间启用视频语义输入').check();
        assert.equal(await editor.getByRole('button',{name:'保存视频语义授权'}).isEnabled(),false);
        await editor.getByLabel('网关兼容及本工作空间素材外发授权已核对').check();
        await editor.getByRole('button',{name:'保存视频语义授权'}).click();
        await panel.getByText('授权有效（未验真）',{exact:true}).waitFor();
        assert.deepEqual(mutations,['PUT /api/v1/enterprise/ai/native-video-authorization','PUT /api/v1/enterprise/ai/native-video-authorization']);
        mutations.length=0;
        await context.addCookies([{name:'ld_session',value:otherTenantToken,url,httpOnly:true}]);await page.reload();
        await page.getByRole('tab',{name:'AI 配置',exact:true}).click();await panel.getByText('未配置',{exact:true}).waitFor();
        assert.equal(await panel.getByText('已登记',{exact:true}).count(),0);
        assert.deepEqual(errors,[]);assert.deepEqual(forbidden,[]);assert.deepEqual(mutations,[]);
        observations.push({width,entry:'enterprise-ai',actualTenantAdmin:true,actualCookieAuthentication:true,actualApi:true,crossWorkspaceStateCleared:true,geometry,errors,forbidden,mutations});
      }finally{await context.close();}
    }
    assert.equal((await query('SELECT count(*)::int AS n FROM platform_administrators WHERE user_id=$1',[tenant]))!.rows[0].n,0);
    assert.equal((await query('SELECT count(*)::int AS n FROM reference_model_requests'))!.rows[0].n,0);
    await writeFile(resolve(directory,'report.json'),JSON.stringify({actualApplicationEntry:true,agentBrowserSmoke:!!agentCli,providers:'none',observations},null,2));
  }finally{await browser?.close();await app.close();await dispose();}
});
