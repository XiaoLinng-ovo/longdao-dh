import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const origin=process.env.ACCOUNT_BROWSER_ORIGIN ?? 'http://127.0.0.1:5173';
const output=new URL('../.local/account-browser/',import.meta.url);
await mkdir(output,{recursive:true});
const browser=await chromium.launch({headless:true});
try {
  for(const width of [1440,390,360]) {
    const context=await browser.newContext({viewport:{width,height:width<600?844:1000}});
    try {
      const page=await context.newPage(),errors:string[]=[],writes:string[]=[];
      page.on('pageerror',error=>errors.push(error.message));
      let profile={id:'account-browser-fixture',email:'account@example.test',displayName:'账户测试',phone:'+86 13800138000',passwordMinLength:12};
      const session={...profile,workspaceId:'account-browser-workspace',role:'tenant_admin',organizationName:'账户测试企业'};
      await page.route('**/api/**',async route => {
        const request=route.request(),path=new URL(request.url()).pathname;
        if(request.method()!=='GET') writes.push(path);
        let data:unknown={items:[],total:0};
        if(path==='/api/health') data={status:'healthy',database:'connected'};
        else if(path==='/api/auth/me') data={...session,...profile};
        else if(path==='/api/v1/settings/public') data={general:{platformName:'龙道智能带货',timezone:'Asia/Shanghai',currency:'CNY'}};
        else if(path==='/api/v1/workspaces') data=[{id:session.workspaceId,name:session.organizationName}];
        else if(path==='/api/v1/products') data=[];
        else if(path==='/api/v1/enterprise') data={name:session.organizationName};
        else if(path==='/api/auth/account') {
          if(request.method()==='PUT') {
            const body=request.postDataJSON();
            assert.deepEqual(Object.keys(body),writes.length===1?['displayName']:['phone']);
            profile={...profile,...body};
          }
          data=profile;
        } else if(path.endsWith('/email-code')) data={sent:true,retryAfterSeconds:60};
        else if(path==='/api/auth/email') {profile={...profile,email:request.postDataJSON().email};data={profile,securityNoticeSent:true};}
        else if(path==='/api/auth/password') data={changed:true};
        await route.fulfill({contentType:'application/json',body:JSON.stringify({data,error:null})});
      });
      const screenshot=async(name:string)=>{
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'page overflow '+name);
        const dialog=page.getByRole('dialog');
        if(await dialog.count()){
          const bounds=await dialog.boundingBox();assert.ok(bounds&&bounds.x>=0&&bounds.x+bounds.width<=width+1,'dialog overflow '+name);
          assert.equal(await dialog.evaluate(element=>element.scrollWidth>element.clientWidth+1),false,'dialog content overflow '+name);
        }
        await page.screenshot({path:fileURLToPath(new URL(name+'-'+width+'.png',output)),fullPage:true});
      };
      await page.goto(origin+'/account');
      await page.locator('.account-overview dd').filter({hasText:'账户测试'}).waitFor();
      assert.equal(await page.locator('.enterprise-account input').count(),0);
      assert.equal(await page.locator('.sidebar .user-switcher').count(),0);
      assert.equal(await page.getByRole('navigation',{name:'主导航'}).getByRole('link',{name:'账户信息'}).count(),0);
      assert.equal(await page.getByRole('button',{name:'退出登录',exact:true}).count(),0);
      await screenshot('overview');
      await page.getByRole('button',{name:'打开用户信息'}).click();
      await page.getByRole('link',{name:'账户信息',exact:true}).click();
      await page.getByRole('button',{name:'修改昵称',exact:true}).click();
      let dialog=page.getByRole('dialog',{name:'修改昵称'});
      await dialog.getByLabel('昵称',{exact:true}).fill('更新后的昵称');
      assert.equal(await dialog.getByLabel('联系电话',{exact:true}).count(),0);
      await screenshot('edit-profile');
      await dialog.getByRole('button',{name:'保存昵称',exact:true}).click();
      await page.getByText('昵称已更新',{exact:true}).waitFor();
      assert.equal(await page.getByRole('dialog').count(),0);
      await page.getByRole('button',{name:'打开用户信息'}).click();
      await page.locator('.profile-popover strong').filter({hasText:'更新后的昵称'}).waitFor();
      await page.getByRole('button',{name:'打开用户信息'}).click();
      await page.getByRole('button',{name:'修改联系电话',exact:true}).click();
      dialog=page.getByRole('dialog',{name:'修改联系电话'});
      assert.equal(await dialog.getByLabel('昵称',{exact:true}).count(),0);
      await dialog.getByLabel('联系电话',{exact:true}).fill('13800138000');
      await screenshot('edit-phone');
      await dialog.getByRole('button',{name:'保存联系电话',exact:true}).click();
      await page.getByText('联系电话已更新',{exact:true}).waitFor();
      assert.equal(profile.displayName,'更新后的昵称');
      assert.equal(profile.phone,'13800138000');
      await page.getByRole('button',{name:'更换邮箱',exact:true}).click();
      dialog=page.getByRole('dialog',{name:'更换绑定邮箱'});
      await dialog.getByLabel('新邮箱',{exact:true}).fill('new-account@example.test');
      await dialog.getByLabel('当前密码',{exact:true}).fill('Browser-Password-123');
      await screenshot('email-step-one');
      await dialog.getByRole('button',{name:'下一步',exact:true}).click();
      await dialog.getByRole('button',{name:'发送验证码',exact:true}).click();
      await dialog.getByRole('button',{name:/秒后重发/}).waitFor();
      await screenshot('email-step-two');
      await dialog.getByLabel('邮箱验证码',{exact:true}).fill('123456');
      await dialog.getByRole('button',{name:'验证并更换邮箱',exact:true}).click();
      await page.getByText('邮箱已更新，旧邮箱已发送安全通知，其他设备已退出登录',{exact:true}).waitFor();
      await page.getByText('new-account@example.test',{exact:true}).waitFor();
      await page.getByRole('button',{name:'修改密码',exact:true}).click();
      dialog=page.getByRole('dialog',{name:'修改登录密码'});
      assert.equal(await dialog.getByLabel('新密码',{exact:true}).count(),0);
      assert.equal(await dialog.getByRole('button',{name:'下一步',exact:true}).isDisabled(),true);
      await dialog.getByRole('button',{name:'发送验证码',exact:true}).click();
      await dialog.getByText('验证码已发送，请查收邮箱',{exact:true}).waitFor();
      await dialog.getByLabel('邮箱验证码',{exact:true}).fill('123456');
      await screenshot('password-step-one');
      await dialog.getByRole('button',{name:'下一步',exact:true}).click();
      await dialog.getByLabel('新密码',{exact:true}).fill('New-password-12345');
      await dialog.getByLabel('确认新密码',{exact:true}).fill('Different-password-123');
      await dialog.getByRole('button',{name:'验证并更新密码',exact:true}).click();
      await dialog.getByRole('alert').filter({hasText:'两次输入的密码不一致'}).waitFor();
      await dialog.getByRole('button',{name:'上一步',exact:true}).click();
      assert.ok(await dialog.getByRole('button',{name:/秒后重发/}).isDisabled());
      await dialog.getByRole('button',{name:'下一步',exact:true}).click();
      await dialog.getByLabel('确认新密码',{exact:true}).fill('New-password-12345');
      await screenshot('password-step-two');
      await dialog.getByRole('button',{name:'验证并更新密码',exact:true}).click();
      await page.getByText('密码已更新，其他设备已退出登录',{exact:true}).waitFor();
      await page.getByRole('button',{name:'修改昵称',exact:true}).click();
      await page.getByLabel('昵称',{exact:true}).fill('取消的修改');
      await page.keyboard.press('Escape');
      assert.equal(await page.getByRole('dialog').count(),0);
      assert.equal(await page.getByRole('button',{name:'修改昵称',exact:true}).evaluate(element=>element===document.activeElement),true);
      await page.getByRole('button',{name:'修改昵称',exact:true}).click();
      assert.equal(await page.getByLabel('昵称',{exact:true}).inputValue(),'更新后的昵称');
      await page.getByRole('dialog').getByRole('button',{name:'关闭',exact:true}).focus();
      await page.keyboard.press('Shift+Tab');
      assert.equal(await page.getByRole('dialog').evaluate(element=>element.contains(document.activeElement)),true);
      await page.keyboard.press('Escape');
      await screenshot('overview-updated');
      assert.equal(await page.locator('vite-error-overlay').count(),0);
      assert.deepEqual(errors,[]);assert.deepEqual(writes,['/api/auth/account','/api/auth/account','/api/auth/email/email-code','/api/auth/email','/api/auth/password/email-code','/api/auth/password']);
      console.log('PASS account '+width+': overview, modal editing, email/password steps, cooldown, cancel, focus return and trap, no overflow or runtime errors; isolated API fixtures');
    } finally {await context.close();}
  }
} finally {await browser.close();}
