import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { buildApp } from '../apps/server/src/app.ts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { hashPassword } from '../apps/server/src/infrastructure/password.ts';
import { billingTestDatabase } from './billing-test-database.mts';

const output=new URL('../artifacts/enterprise-invitation-transfer/',import.meta.url);
await mkdir(output,{recursive:true});
const dispose=await billingTestDatabase(),app=buildApp();app.log.level='silent';
let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined;
const results:unknown[]=[];
try {
  browser=await chromium.launch({headless:true});
  const targetOrganization=randomUUID(),targetWorkspace=randomUUID(),targetAdmin=randomUUID();
  await query('INSERT INTO organizations(id,name) VALUES($1,$2)',[targetOrganization,'目标验收企业']);
  await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)',[targetWorkspace,targetOrganization,'目标工作台']);
  await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[targetAdmin,'target@transfer-browser.test','目标管理员']);
  await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')",[targetAdmin,targetWorkspace]);
  await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'all_features',now()+interval '30 days')",[targetOrganization,targetAdmin]);
  const password='Transfer-Browser-123',passwordHash=await hashPassword(password);
  let index=1;
  for(const width of [1440,390,360]) for(const hasOthers of [false,true]) {
    const scenario=(hasOthers?'handover-required':'single-member')+'-'+width;
    const user=randomUUID(),organization=randomUUID(),workspace=randomUUID(),email=scenario+'@transfer-browser.test';
    const code=randomBytes(32).toString('base64url'),address='192.0.2.'+index++;
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)',[organization,scenario]);
    await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)',[workspace,organization,scenario]);
    await query('INSERT INTO users(id,email,display_name,password_hash) VALUES($1,$2,$3,$4)',[user,email,'原企业管理员',passwordHash]);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')",[user,workspace]);
    await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'all_features',now()+interval '30 days')",[organization,user]);
    if(hasOthers) {
      const other=randomUUID();
      await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[other,'other-'+email,'其他成员']);
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[other,workspace]);
    }
    await query("INSERT INTO enterprise_invitations(workspace_id,email,role,token_hash,created_by) VALUES($1,$2,'brand_operator',$3,$4)",[targetWorkspace,email,createHash('sha256').update(code).digest('hex'),targetAdmin]);
    const context=await browser.newContext({viewport:{width,height:width>600?1000:844}}),page=await context.newPage();
    const errors:string[]=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/api/**',async route=>{
      const request=route.request(),url=new URL(request.url());
      const response=await app.inject({method:request.method() as 'GET',url:url.pathname+url.search,headers:await request.allHeaders(),remoteAddress:address,...(request.postData()?{payload:request.postData()!}:{})});
      for(const cookie of response.cookies) await context.addCookies([{name:cookie.name,value:cookie.value,domain:'127.0.0.1',path:'/',httpOnly:cookie.httpOnly??false,sameSite:'Lax',...(cookie.maxAge===0?{expires:1}:{})}]);
      const headers=Object.fromEntries(Object.entries(response.headers).filter(([key])=>['access-control-allow-origin','access-control-allow-credentials','access-control-expose-headers','x-csrf-token'].includes(key)).map(([key,value])=>[key,String(value)]));
      await route.fulfill({status:response.statusCode,contentType:String(response.headers['content-type']??'application/json'),headers,body:response.body});
    });
    try {
      await page.goto('http://127.0.0.1:5173/join-enterprise#code='+code);
      await page.getByLabel('原登录密码',{exact:true}).fill(password);
      await page.getByText(/接受邀请后将自动解散并停用原企业/).waitFor();
      const submit=page.getByRole('button',{name:'退出原企业并加入新企业',exact:true});
      assert.equal(await submit.isDisabled(),true);
      await page.getByRole('checkbox',{name:/我确认退出原企业/}).check();
      assert.equal(await submit.isEnabled(),true);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,scenario+' overflow');
      assert.equal(await page.locator('vite-error-overlay').count(),0);
      await page.screenshot({path:fileURLToPath(new URL(scenario+'-confirmation.png',output)),fullPage:true});
      const responsePromise=page.waitForResponse(response=>response.url().endsWith('/api/auth/enterprise/accept'));
      await submit.click();
      const response=await responsePromise;
      if(hasOthers) {
        assert.equal(response.status(),409);
        await page.getByRole('alert').filter({hasText:'原企业仍有其他成员，请先转交企业管理员，再接受邀请'}).waitFor();
        await page.screenshot({path:fileURLToPath(new URL(scenario+'-blocked.png',output)),fullPage:true});
      } else {
        assert.equal(response.status(),200);
        await page.waitForURL('http://127.0.0.1:5173/');
        const session=await app.inject({method:'GET',url:'/api/auth/me',headers:{cookie:(await context.cookies()).map(cookie=>cookie.name+'='+cookie.value).join('; ')}});
        assert.equal(session.json().data.workspaceId,targetWorkspace);
      }
      assert.equal((await query('SELECT status FROM organizations WHERE id=$1',[organization]))!.rows[0].status,hasOthers?'active':'suspended');
      assert.equal((await query('SELECT status FROM memberships WHERE user_id=$1 AND workspace_id=$2',[user,workspace]))!.rows[0].status,hasOthers?'active':'removed');
      assert.equal((await query('SELECT used_at FROM enterprise_invitations WHERE token_hash=$1',[createHash('sha256').update(code).digest('hex')]))!.rows[0].used_at!==null,!hasOthers);
      assert.deepEqual(errors,[]);
      results.push({scenario,passed:true});
    } finally {await context.close();}
  }
  await writeFile(new URL('report.json',output),JSON.stringify(results,null,2));
  console.log(JSON.stringify(results,null,2));
} finally {await browser?.close();await app.close();await dispose();}
