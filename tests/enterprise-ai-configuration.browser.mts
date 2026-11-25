import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir,writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { buildApp } from '../apps/server/src/app.ts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { billingTestDatabase } from './billing-test-database.mts';

const output=new URL('../.local/enterprise-ai-browser/',import.meta.url);await mkdir(output,{recursive:true});
const dispose=await billingTestDatabase(),app=buildApp();app.log.level='silent';
const browser=await chromium.launch({headless:true}),originalFetch=globalThis.fetch;
const organization=randomUUID(),workspace=randomUUID(),admin=randomUUID(),results:unknown[]=[];
let validationFails=false;
globalThis.fetch=async input=>{
 const url=String(input);assert.ok(url.startsWith('https://ai.longdaoec.com/v1/'));
 return new Response(JSON.stringify(url.endsWith('/models')?{data:[{id:'unknown-chat'},{id:'unknown-video'},{id:'other-alias'}]}:{choices:[{message:{content:'OK'}}]}),{status:validationFails&&!url.endsWith('/models')?401:200,headers:{'content-type':'application/json'}});
};
try {
 await query("INSERT INTO organizations(id,name) VALUES($1,'AI 验收企业')",[organization]);
 await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'AI 工作台')",[workspace,organization]);
 await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[admin,admin+'@fixture.invalid','验收管理员']);
 await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')",[admin,workspace]);
 await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'all_features',now()+interval '30 days')",[organization,admin]);
 const token=(await createSession(admin,workspace)).token;
 for(const width of [1440,390,360]) {
  const context=await browser.newContext({viewport:{width,height:width>600?1000:844}}),page=await context.newPage(),errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));page.on('dialog',dialog=>void dialog.accept());
  await page.route('**/api/**',async route=>{
   const req=route.request(),url=new URL(req.url());
   const response=await app.inject({method:req.method() as 'GET',url:url.pathname+url.search,headers:{authorization:'Bearer '+token,'content-type':req.headers()['content-type']??'application/json'},...(req.postData()?{payload:req.postData()!}:{})});
   await route.fulfill({status:response.statusCode,contentType:String(response.headers['content-type']??'application/json'),body:response.body});
  });
  async function fit(){assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);const dialog=page.getByRole('dialog');if(await dialog.count()){const box=await dialog.boundingBox();assert.ok(box&&box.x>=0&&box.x+box.width<=width);assert.equal(await dialog.evaluate(el=>el.scrollWidth>el.clientWidth+1),false);}}
  async function bind(label:string,name:string){await page.getByLabel(label,{exact:true}).getByRole('button',{name:'修改',exact:true}).click();const options=page.getByLabel('使用配置',{exact:true});await options.selectOption({label:name});await page.getByRole('button',{name:'保存分配',exact:true}).click();await page.getByRole('dialog').waitFor({state:'detached'});}
  try {
   await page.goto('http://127.0.0.1:5173/enterprise');await page.getByRole('tab',{name:'AI 配置',exact:true}).click();await page.getByRole('button',{name:'新增配置',exact:true}).waitFor();
   assert.equal(await page.getByLabel('图片对话',{exact:true}).count(),0);assert.equal(await page.getByLabel('图片编辑',{exact:true}).count(),0);await page.getByLabel('图片优化',{exact:true}).waitFor();
   if(width===1440){
    assert.equal(await page.getByLabel('API Key',{exact:true}).count(),0);
    for(const [name,model] of [['GPT 脚本','unknown-chat'],['视频配置','manual-video-alias'],['图片配置','gpt-image-1']]){
     await page.getByRole('button',{name:'新增配置',exact:true}).click();await page.getByLabel('配置名称',{exact:true}).fill(name);await page.getByLabel('API Key',{exact:true}).fill('browser-fixture-secret');
     assert.ok(await page.getByLabel('API 地址',{exact:true}).getAttribute('readonly')!==null);
     await page.getByRole('button',{name:'检测模型',exact:true}).click();await page.getByText(/列表连接成功/).waitFor();assert.equal(await page.getByLabel('检测到的模型',{exact:true}).locator('option').count(),4);
     await page.getByLabel('搜索模型',{exact:true}).fill('video');assert.equal(await page.getByLabel('检测到的模型',{exact:true}).locator('option').count(),2);
     await page.getByLabel('模型 ID',{exact:true}).fill(model);await fit();await page.screenshot({path:fileURLToPath(new URL('create-1440-'+model+'.png',output)),fullPage:true});
     await page.getByRole('button',{name:'保存配置',exact:true}).click();await page.getByRole('dialog').waitFor({state:'detached'});
    }
    await page.getByLabel('启用企业 AI',{exact:true}).click();await page.waitForFunction(()=>(document.querySelector('.enterprise-ai-switch input') as HTMLInputElement)?.checked);await page.getByRole('button',{name:'刷新配置',exact:true}).click();await page.getByRole('status').filter({hasText:'已刷新配置'}).waitFor();
    await bind('脚本 / 分镜','GPT 脚本 · unknown-chat');await bind('视频生成','视频配置 · manual-video-alias');await bind('图片优化','图片配置 · gpt-image-1');
    assert.equal(await page.getByLabel('转写校对',{exact:true}).getByText('未分配配置',{exact:true}).count(),1);
    await page.getByRole('button',{name:'编辑 GPT 脚本',exact:true}).click();await page.getByLabel('配置名称',{exact:true}).fill('GPT 主配置');assert.equal(await page.getByLabel('API Key',{exact:true}).inputValue(),'');await page.getByRole('button',{name:'保存配置',exact:true}).click();await page.getByRole('dialog').waitFor({state:'detached'});
    await page.getByLabel('脚本 / 分镜',{exact:true}).getByText('GPT 主配置',{exact:true}).waitFor();
    validationFails=true;await page.getByRole('button',{name:'验证 脚本 / 分镜',exact:true}).click();await page.getByRole('alert').waitFor();await page.getByLabel('脚本 / 分镜',{exact:true}).getByText('调用验证失败',{exact:true}).waitFor();validationFails=false;
    await page.getByRole('button',{name:'验证 脚本 / 分镜',exact:true}).click();await page.getByLabel('脚本 / 分镜',{exact:true}).getByText('调用验证通过',{exact:true}).waitFor();
   }
   await page.getByLabel('脚本 / 分镜',{exact:true}).getByText('GPT 主配置',{exact:true}).waitFor();await page.getByLabel('视频生成',{exact:true}).getByText('视频配置',{exact:true}).waitFor();
   await page.getByLabel('图片优化',{exact:true}).getByText('图片配置',{exact:true}).waitFor();
   await fit();await page.screenshot({path:fileURLToPath(new URL('configured-'+width+'.png',output)),fullPage:true});
   await page.getByRole('button',{name:'编辑 GPT 主配置',exact:true}).click();await fit();await page.screenshot({path:fileURLToPath(new URL('edit-'+width+'.png',output)),fullPage:true});await page.getByRole('button',{name:'取消',exact:true}).click();
   await page.getByLabel('转写校对',{exact:true}).getByRole('button',{name:'修改',exact:true}).click();await page.getByLabel('使用配置',{exact:true}).selectOption({label:'GPT 主配置 · unknown-chat'});await fit();await page.screenshot({path:fileURLToPath(new URL('binding-'+width+'.png',output)),fullPage:true});await page.getByRole('button',{name:'取消',exact:true}).click();
   assert.deepEqual(errors,[]);assert.equal(await page.locator('vite-error-overlay').count(),0);results.push({width,noPageErrors:true,noOverflow:true,configAndBindingDialogsFit:true});console.log('PASS enterprise named AI browser '+width);
  }catch(error){await page.screenshot({path:fileURLToPath(new URL('failure-'+width+'.png',output)),fullPage:true});await writeFile(new URL('failure-'+width+'.json',output),JSON.stringify({errors,text:await page.locator('body').innerText()},null,2));throw error;}finally{await context.close();}
 }
 await writeFile(new URL('report.json',output),JSON.stringify({disposableDatabase:true,realHandlers:true,mockedUpstream:true,noLiveDatabaseWrites:true,results},null,2));
}finally{globalThis.fetch=originalFetch;await browser.close();await app.close();await dispose();}
