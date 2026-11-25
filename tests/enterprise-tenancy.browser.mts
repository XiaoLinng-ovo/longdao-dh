import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { buildApp } from '../apps/server/src/app.ts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { billingTestDatabase } from './billing-test-database.mts';

const output=new URL('../artifacts/enterprise-tenancy/',import.meta.url);
await mkdir(output,{recursive:true});
const dispose=await billingTestDatabase(),app=buildApp();app.log.level='silent';
const browser=await chromium.launch({headless:true});
const platform=randomUUID(),organization=randomUUID(),workspace=randomUUID(),admin=randomUUID(),employee=randomUUID();
const results:unknown[]=[];
try {
  await query("INSERT INTO organizations(id,name) VALUES($1,'验收企业')",[organization]);
  await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'企业工作台')",[workspace,organization]);
  for(const [id,name] of [[platform,'平台管理员'],[admin,'企业管理员'],[employee,'带货员工']])await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[id,id+'@fixture.invalid',name]);
  await query('INSERT INTO platform_administrators(user_id) VALUES($1)',[platform]);
  await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin'),($3,$2,'brand_operator')",[admin,workspace,employee]);
  await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'all_features',now()+interval '30 days')",[organization,admin]);
  await query('INSERT INTO platform_billing_operators(user_id) VALUES($1)',[platform]);
  await query("INSERT INTO billing_products(name,price_fen,credits,plan_code,duration_days,enabled) VALUES('全部功能月订阅',9900,0,'all_features',30,true)");
  await query("INSERT INTO enterprise_model_catalog(model,capabilities) VALUES('test-chat',ARRAY['storyboard'])");
  for(const width of [1440,390,360])for(const [role,id,ws] of [['platform',platform,null],['admin',admin,workspace],['employee',employee,workspace]] as const) {
    const token=(await createSession(id,ws)).token;
    const context=await browser.newContext({viewport:{width,height:width>600?1000:844}}),page=await context.newPage();
    const errors:string[]=[],requests:{path:string;status:number}[]=[];page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/api/**',async route=>{
      const req=route.request(),url=new URL(req.url());
      const response=await app.inject({method:req.method() as 'GET',url:url.pathname+url.search,
        headers:{authorization:'Bearer '+token,'content-type':req.headers()['content-type']??'application/json'},
        ...(req.postData()?{payload:req.postData()!}:{})});
      requests.push({path:url.pathname,status:response.statusCode});
      await route.fulfill({status:response.statusCode,contentType:String(response.headers['content-type']??'application/json'),body:response.body});
    });
    try {
      await page.goto('http://127.0.0.1:5173'+(role==='platform'?'/enterprises':role==='admin'?'/enterprise':'/billing'));
      if(role==='platform') {
        await page.getByRole('heading',{name:'平台企业管理',exact:true}).waitFor();
        await page.getByRole('tab',{name:'全部账号',exact:true}).click();
        await page.getByRole('cell',{name:admin+'@fixture.invalid',exact:true}).waitFor();
        await page.getByRole('tab',{name:'模型目录',exact:true}).click();
        await page.getByRole('cell',{name:'test-chat',exact:true}).waitFor();
        await page.getByRole('tab',{name:'语音配额',exact:true}).click();
        await page.getByRole('combobox',{name:/^企业/}).selectOption(organization);
        await page.getByRole('button',{name:'保存月度配额',exact:true}).waitFor({state:'visible'});
        await page.getByRole('button',{name:'保存月度配额',exact:true}).click();
        await page.getByRole('status').filter({hasText:'已保存'}).waitFor();
        await page.getByRole('tab',{name:'企业',exact:true}).click();
        assert.equal(await page.getByRole('button',{name:'管理 验收企业',exact:true}).count(),0);
        assert.equal(await page.getByRole('link',{name:'数据选品',exact:true}).count(),0);
        assert.equal(await page.getByRole('search').count(),0);
        await page.goto('http://127.0.0.1:5173/enterprise');
        await page.getByRole('heading',{name:'暂无访问权限',exact:true}).waitFor();
        assert.equal(requests.some(request=>request.path==='/api/v1/enterprise'),false);
        await page.goto('http://127.0.0.1:5173/platform-billing');
        await page.getByRole('heading',{name:'订阅管理',exact:true,level:2}).waitFor();
        await page.getByRole('tab',{name:'时长套餐',exact:true}).click();
        await page.getByRole('textbox',{name:'套餐名称',exact:true}).fill('验收全功能 '+width);
        await page.getByRole('textbox',{name:'售价 / 元',exact:true}).fill('99');
        await page.getByRole('spinbutton',{name:'有效天数',exact:true}).fill('30');
        await page.getByRole('button',{name:'发布套餐',exact:true}).click();
        await page.getByRole('status').filter({hasText:'时长套餐已发布'}).waitFor();
        await page.getByRole('cell',{name:new RegExp('^验收全功能 '+width+'\\s*全部功能$')}).waitFor();
        const me=await app.inject({method:'GET',url:'/api/auth/me',headers:{authorization:'Bearer '+token}});
        assert.equal(me.json().data.workspaceId,null);
        assert.equal(requests.some(request=>request.path==='/api/v1/platform/context'),false);
      } else if(role==='admin') {
        await page.getByRole('heading',{name:'验收企业',exact:true}).waitFor();
        await page.getByRole('cell',{name:employee+'@fixture.invalid',exact:true}).waitFor();
        await page.getByLabel('员工邮箱',{exact:true}).fill(`invite-${width}@fixture.invalid`);
        await page.getByRole('button',{name:'创建邀请',exact:true}).click();
        await page.getByLabel('企业邀请链接',{exact:true}).waitFor();
        await page.getByRole('tab',{name:'AI 配置',exact:true}).click();
        await page.getByLabel('API 地址',{exact:true}).waitFor();
        assert.equal(await page.getByLabel('API 地址',{exact:true}).inputValue(),'https://ai.longdaoec.com');
        assert.equal(await page.getByLabel('API 地址',{exact:true}).isEditable(),false);
        await page.getByLabel('API Key',{exact:true}).fill('fixture-enterprise-key');
        await page.getByRole('combobox',{name:/^脚本 \/ 分镜/}).selectOption('test-chat');
        await page.getByRole('button',{name:'保存配置',exact:true}).click();
        await page.waitForFunction(()=>document.querySelector<HTMLInputElement>('input[type=password]')?.placeholder.includes('尾号'));
        assert.equal(await page.locator('body').innerText().then(text=>text.includes('fixture-enterprise-key')),false);
        await page.goto('http://127.0.0.1:5173/billing');
        await page.getByRole('heading',{name:'订阅中心',exact:true,level:1}).waitFor();
        await page.getByText('使用中',{exact:true}).waitFor();
        await page.getByRole('tab',{name:'续费订阅',exact:true}).click();
        const monthly=page.getByRole('article').filter({has:page.getByRole('heading',{name:'全部功能月订阅',exact:true})});
        await monthly.getByRole('button',{name:'购买订阅',exact:true}).click();
        await page.getByRole('region',{name:'确认购买',exact:true}).waitFor();
        await page.getByRole('button',{name:'确认提交订单',exact:true}).click();
        await page.getByRole('status').filter({hasText:'等待平台人工核验收款'}).waitFor();
        assert.equal(await page.getByRole('tab',{name:'订阅订单',exact:true}).getAttribute('aria-selected'),'true');
      } else {
        await page.getByRole('heading',{name:'订阅中心',exact:true,level:1}).waitFor();
        await page.getByText('使用中',{exact:true}).waitFor();
        assert.equal(await page.getByRole('tab',{name:'续费订阅',exact:true}).count(),0);
        assert.equal(await page.getByRole('tab',{name:'我的任务',exact:true}).count(),1);
      }
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
      for(const checkbox of await page.locator('.enterprise-form label.check').all()) {
        const dimensions=await checkbox.boundingBox();
        assert.ok(dimensions&&dimensions.width>100&&dimensions.height>=38,'checkbox label must not inherit product selector dimensions');
      }
      assert.deepEqual(errors,[]);
      await page.evaluate(()=>{document.querySelector('.content')?.scrollTo(0,0);});
      await page.screenshot({path:fileURLToPath(new URL(role+'-'+width+'.png',output)),fullPage:true});
      if(role!=='platform') {
        assert.equal(await page.getByRole('link',{name:'平台企业管理',exact:true}).count(),0);
        await page.goto('http://127.0.0.1:5173/enterprises');
        await page.getByRole('heading',{name:'暂无访问权限',exact:true}).waitFor();
        assert.equal(await page.getByRole('heading',{name:'平台企业管理',exact:true}).count(),0);
        await page.goto('http://127.0.0.1:5173/platform-billing');
        await page.getByRole('heading',{name:'暂无访问权限',exact:true}).waitFor();
      }
      assert.deepEqual(errors,[]);
      results.push({role,width,noOverflow:true,noPageErrors:true,realHandlers:true,disposableDatabase:true,requests});
      console.log('PASS enterprise browser '+role+' '+width);
    } catch(error) {
      await page.screenshot({path:fileURLToPath(new URL('failure-'+role+'-'+width+'.png',output)),fullPage:true});
      await writeFile(new URL('failure-'+role+'-'+width+'.json',output),JSON.stringify({errors,requests,text:await page.locator('body').innerText()},null,2));throw error;
    } finally {await context.close();}
  }
  assert.equal((await query('SELECT count(*)::int AS n FROM generation_tasks'))!.rows[0].n,0);
  assert.equal((await query('SELECT count(*)::int AS n FROM billing_ledger'))!.rows[0].n,0);
  await writeFile(new URL('browser-report.json',output),JSON.stringify({noExternalModelCalls:true,noLiveDatabaseWrites:true,noGenerationTasks:true,noBillingLedgerWrites:true,results},null,2));
} finally {await browser.close();await app.close();await dispose();}
