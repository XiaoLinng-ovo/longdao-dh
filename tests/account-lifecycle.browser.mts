import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir,writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium,type BrowserContext,type Page } from 'playwright';
import { createServer } from 'vite';
import nodemailer from 'nodemailer';
import { mock } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { hashPassword } from '../apps/server/src/infrastructure/password.ts';
import { hashAccountVerificationCode } from '../apps/server/src/modules/auth/email-verification.ts';
import { sweepAccountLifecycle } from '../apps/server/src/workers/account-lifecycle.ts';
import { encryptSecret } from '../apps/server/src/modules/settings/secrets.ts';
import { billingTestDatabase } from './billing-test-database.mts';

const dispose=await billingTestDatabase();
const envNames=['ACCOUNT_CLOSURE_ENABLED','VITE_API_MODE','VITE_API_BASE_URL','SMTP_HOST','SMTP_FROM','SMTP_USER','SMTP_PASS'];
const previous=Object.fromEntries(envNames.map(key=>[key,process.env[key]]));
process.env.ACCOUNT_CLOSURE_ENABLED='true';process.env.VITE_API_MODE='server';process.env.VITE_API_BASE_URL='same-origin';
process.env.SMTP_HOST='127.0.0.1';process.env.SMTP_FROM='fixture@browser.test';delete process.env.SMTP_USER;delete process.env.SMTP_PASS;
const transport=mock.method(nodemailer,'createTransport',()=>({sendMail:async()=>({})}) as any);
const app=buildApp();app.log.level='silent';
const web=await createServer({root:fileURLToPath(new URL('../apps/web/',import.meta.url)),server:{host:'127.0.0.1',port:5186,strictPort:true}});
const browser=await chromium.launch({headless:true});
const output=new URL('../artifacts/account-lifecycle/',import.meta.url);await mkdir(output,{recursive:true});
const results:any[]=[];const password='Browser-Account-Test-123';let address=1;
async function fixture(platform=false){
  const id=randomUUID(),email=id+'@browser.test';
  await query('INSERT INTO users(id,email,display_name,password_hash) VALUES($1,$2,$3,$4)',[id,email,platform?'平台治理测试':'资源成员测试',await hashPassword(password)]);
  if(platform)await query('INSERT INTO platform_administrators(user_id) VALUES($1)',[id]);
  return{id,email,token:(await createSession(id,null)).token};
}
async function connect(context:BrowserContext,token:string){
  const ip='192.0.2.'+address++;
  await context.addCookies([{name:'ld_session',value:token,domain:'127.0.0.1',path:'/',httpOnly:true,sameSite:'Lax'},{name:'ld_csrf',value:'fixture-csrf',domain:'127.0.0.1',path:'/',sameSite:'Lax'}]);
  await context.route('**/api/**',async route=>{
    const request=route.request(),url=new URL(request.url());
    const response=await app.inject({method:request.method() as any,url:url.pathname+url.search,headers:await request.allHeaders(),remoteAddress:ip,...(request.postData()?{payload:request.postData()!}:{})});
    for(const cookie of response.cookies)await context.addCookies([{name:cookie.name,value:cookie.value,domain:'127.0.0.1',path:'/',httpOnly:cookie.httpOnly??false,sameSite:'Lax',...(cookie.maxAge===0?{expires:1}:{})}]);
    await route.fulfill({status:response.statusCode,contentType:'application/json',body:response.body});
  });
}
async function shot(page:Page,name:string,width:number){
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'overflow: '+name+' '+width);
  assert.equal(await page.locator('vite-error-overlay').count(),0);
  await page.screenshot({path:fileURLToPath(new URL(name+'-'+width+'.png',output)),fullPage:true});
}
try{
  await web.listen();
  for(const width of [1440,390,320]){
    const context=await browser.newContext({viewport:{width,height:960}}),adminContext=await browser.newContext({viewport:{width,height:960}});
    const user=await fixture(),admin=await fixture(true);await connect(context,user.token);await connect(adminContext,admin.token);
    const page=await context.newPage(),adminPage=await adminContext.newPage();const errors:string[]=[];
    page.on('pageerror',error=>errors.push(error.message));adminPage.on('pageerror',error=>errors.push(error.message));
    adminPage.on('console',message=>{if(message.type()==='error'&&/Invalid regular expression|pattern attribute|Uncaught|TypeError/.test(message.text()))errors.push(message.text());});
    try{
      await page.goto('http://127.0.0.1:5186/account');
      await page.getByRole('button',{name:'注销账号',exact:true}).waitFor();await shot(page,'account',width);
      await page.getByRole('button',{name:'注销账号',exact:true}).click();await page.getByLabel('当前密码',{exact:true}).waitFor();
      await shot(page,'closure-confirmation',width);
      await page.getByLabel('当前密码',{exact:true}).fill(password);await page.getByLabel('注销验证码',{exact:true}).fill('000000');
      await page.getByLabel('输入“注销账号”确认').fill('注销账号');await page.getByRole('checkbox',{name:'我确认已了解注销影响'}).check();
      await page.getByRole('button',{name:'确认注销账号',exact:true}).click();
      await page.locator('.toast').waitFor();assert.equal(await page.locator('.toast').innerText(),'验证码无效或已过期，请重新获取');
      await page.locator('.toast').waitFor({state:'hidden',timeout:5000});
      assert.equal(await page.getByRole('dialog').getByRole('alert').innerText(),'验证码无效或已过期，请重新获取');
      await page.keyboard.press('Escape');await page.getByRole('dialog').waitFor({state:'hidden'});
      const created=(await app.inject({method:'POST',url:'/api/auth/enterprise/create',headers:{authorization:'Bearer '+user.token},payload:{name:'浏览器企业 '+width}})).json().data;
      const workspace=created.workspaceId;const member=await fixture();
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[member.id,workspace]);
      const memberToken=(await createSession(member.id,workspace)).token;
      await context.addCookies([{name:'ld_session',value:memberToken,domain:'127.0.0.1',path:'/',httpOnly:true,sameSite:'Lax'}]);
      await page.reload();await page.getByRole('button',{name:'退出企业',exact:true}).click();await page.getByRole('button',{name:'确认退出企业',exact:true}).waitFor();await shot(page,'leave-confirmation',width);
      await page.getByRole('button',{name:'确认退出企业',exact:true}).click();await page.waitForURL('**/account?accountNotice=left');await page.getByText('已退出企业',{exact:true}).waitFor();
      assert.equal((await query("SELECT status FROM memberships WHERE user_id=$1 AND workspace_id=$2",[member.id,workspace]))!.rows[0].status,'removed');
      await page.getByRole('button',{name:'注销账号',exact:true}).click();await page.getByLabel('当前密码',{exact:true}).fill(password);
      await query("INSERT INTO registration_email_verification_codes(email,purpose,code_hash,expires_at,subject_user_id,source_email) VALUES($1,'account_closure',$2,now()+interval '10 minutes',$3,$1)",[member.email,hashAccountVerificationCode(member.email,'123456',{purpose:'account_closure',userId:member.id,currentEmail:member.email}),member.id]);
      await page.getByLabel('注销验证码',{exact:true}).fill('123456');await page.getByLabel('输入“注销账号”确认').fill('注销账号');await page.getByRole('checkbox',{name:'我确认已了解注销影响'}).check();
      await page.getByRole('button',{name:'确认注销账号',exact:true}).click();await page.waitForURL('**/account-closure');await sweepAccountLifecycle(30);
      await page.getByRole('button',{name:'查询处理状态'}).click();await page.getByText('账号关闭已完成',{exact:true}).waitFor();await shot(page,'closure-result',width);
      await adminPage.goto('http://127.0.0.1:5186/platform-admin');
      await adminPage.getByLabel('搜索用户',{exact:true}).fill(user.email);await adminPage.getByRole('button',{name:'查看 '+user.email,exact:true}).click();
      await adminPage.getByRole('button',{name:'停用账号',exact:true}).click();await adminPage.getByRole('button',{name:'确认停用账号',exact:true}).waitFor();
      await adminPage.getByLabel('若该用户是最后一名企业管理员，确认停用并进入待接管').check();await shot(adminPage,'suspend-confirmation',width);
      await adminPage.getByRole('button',{name:'确认停用账号',exact:true}).click();await adminPage.getByRole('button',{name:'恢复账号',exact:true}).waitFor();
      assert.equal((await query('SELECT status FROM user_access_policies WHERE user_id=$1',[user.id]))!.rows[0].status,'suspended');
      await adminPage.getByRole('button',{name:'恢复账号',exact:true}).click();await adminPage.getByRole('button',{name:'确认恢复并允许访问',exact:true}).click();await adminPage.getByRole('button',{name:'停用账号',exact:true}).waitFor();
      await shot(adminPage,'admin-restored',width);
      const noticeId=randomUUID();
      await query("INSERT INTO account_lifecycle_jobs(id,user_id,kind,status,notification_state,attempts,last_error,payload) VALUES($1,$2,'notification','failed','unknown',1,'ACCOUNT_NOTIFICATION_UNKNOWN',$3)",[noticeId,user.id,JSON.stringify({recipient:encryptSecret(user.email),subject:'隔离通知核验',text:'仅模拟提交'})]);
      await adminPage.getByRole('button',{name:'刷新账号治理'}).click();
      const notificationRow=adminPage.locator('.account-governance-row').filter({hasText:noticeId});
      assert.equal(await notificationRow.getByRole('button',{name:'重试后台处理'}).count(),0);
      await notificationRow.getByRole('button',{name:'核验通知结果'}).click();
      await adminPage.getByLabel('邮件服务核验结果').selectOption('not_submitted');await adminPage.getByLabel('核验工单编号').fill('SMTP/browser-'+width);
      assert.equal(await adminPage.getByLabel('核验工单编号').evaluate((input:HTMLInputElement)=>new RegExp('^(?:'+input.pattern+')$','v').test(input.value)),true);
      await shot(adminPage,'notification-reconcile',width);
      await query('UPDATE account_lifecycle_jobs SET revision=revision+1 WHERE id=$1',[noticeId]);
      await adminPage.getByRole('button',{name:'保存核验结果'}).click();
      const noticeDialog=adminPage.getByRole('dialog',{name:'核验通知结果'});
      await noticeDialog.locator('.toast').waitFor();await shot(adminPage,'notification-stale-failure',width);
      await noticeDialog.locator('.toast').waitFor({state:'hidden'});await noticeDialog.getByRole('alert').waitFor();
      await noticeDialog.getByRole('button',{name:'关闭',exact:true}).click();await adminPage.getByRole('button',{name:'刷新账号治理'}).click();
      await notificationRow.getByRole('button',{name:'核验通知结果'}).click();await adminPage.getByLabel('邮件服务核验结果').selectOption('not_submitted');await adminPage.getByLabel('核验工单编号').fill('SMTP/browser-'+width);
      await adminPage.getByRole('button',{name:'保存核验结果'}).click();await noticeDialog.waitFor({state:'hidden'});
      assert.equal((await query('SELECT attempts FROM account_lifecycle_jobs WHERE id=$1',[noticeId]))!.rows[0].attempts,5);
      await notificationRow.getByRole('button',{name:'重试后台处理'}).click();
      await sweepAccountLifecycle(30);
      assert.equal((await query('SELECT notification_state FROM account_lifecycle_jobs WHERE id=$1',[noticeId]))!.rows[0].notification_state,'submitted');
      const reviewRow=adminPage.locator('.account-governance-row').filter({hasText:member.id}).filter({hasText:'备份保留范围'});
      await reviewRow.getByRole('button',{name:'登记资料核验'}).click();await adminPage.getByRole('combobox',{name:/^核验结果/}).selectOption('retained');await adminPage.getByLabel('核验工单编号').fill('OPS/browser-'+width);
      await shot(adminPage,'cleanup-review',width);await adminPage.getByRole('button',{name:'保存核验结果'}).click();await adminPage.getByRole('dialog').waitFor({state:'hidden'});
      assert.equal((await query("SELECT outcome FROM account_cleanup_reviews WHERE user_id=$1 AND scope='backups'",[member.id]))!.rows[0].outcome,'retained');
      await page.getByRole('button',{name:'查询处理状态'}).click();await page.getByText('2 项待核验',{exact:true}).waitFor();await shot(page,'closure-partial-review',width);
      await adminPage.getByRole('button',{name:'记录处理结果',exact:true}).click();await adminPage.getByLabel('处理说明',{exact:true}).fill('已核对管理员恢复状态');
      await adminPage.getByRole('button',{name:'保存结果',exact:true}).click();await adminPage.getByRole('dialog').waitFor({state:'hidden'});
      const successor=await fixture();await adminPage.getByRole('button',{name:'移交平台职责',exact:true}).click();
      await adminPage.getByLabel('接任账号邮箱',{exact:true}).fill(successor.email);await adminPage.getByLabel('当前密码',{exact:true}).fill(password);
      await shot(adminPage,'platform-handover',width);await adminPage.getByRole('button',{name:'确认移交并退出登录',exact:true}).click();
      await adminPage.waitForURL('http://127.0.0.1:5186/');await adminPage.getByRole('button',{name:'登录',exact:true}).waitFor();
      assert.equal((await query('SELECT count(*)::int n FROM platform_administrators WHERE user_id=$1',[successor.id]))!.rows[0].n,1);
      assert.equal((await query('SELECT count(*)::int n FROM platform_administrators WHERE user_id=$1',[admin.id]))!.rows[0].n,0);
      assert.deepEqual(errors,[]);results.push({width,status:'passed',flows:['failure-toast','leave','closure','suspend','restore','unknown-notification-reconciliation','stale-revision-feedback','safe-notification-retry','manual-retention-review','governance-resolution','platform-handover'],pageErrors:errors});
    }catch(error){
      console.error({width,url:page.url(),adminUrl:adminPage.url(),errors,body:(await page.locator('body').innerText()).slice(0,4000)});
      await page.screenshot({path:fileURLToPath(new URL('failure-'+width+'.png',output)),fullPage:true});
      throw error;
    }finally{await context.close();await adminContext.close();}
  }
  await writeFile(new URL('report.json',output),JSON.stringify({results},null,2));console.log(JSON.stringify({results}));
}finally{
  await browser.close();await web.close();await app.close();transport.mock.restore();for(const name of envNames){if(previous[name]===undefined)delete process.env[name];else process.env[name]=previous[name];}await dispose();
}
