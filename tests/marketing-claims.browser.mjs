import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {sep} from 'node:path';
import {chromium} from 'playwright';

const origin=process.env.STORYBOARD_UI_URL??'http://127.0.0.1:5174';
const fixture=fileURLToPath(new URL('./fixtures/marketing-claims.html',import.meta.url)).split(sep).join('/');
const output=new URL('../artifacts/marketing-claims/',import.meta.url);
await mkdir(output,{recursive:true});
const browser=await chromium.launch({headless:true});
try{
  for(const width of [1440,390,360]){
    const context=await browser.newContext({viewport:{width,height:1000}});
    try{
      const page=await context.newPage(),errors=[],requests=[];
      page.on('pageerror',error=>errors.push(error.message));
      page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
      await page.route('**/api/**',route=>{requests.push(route.request().url());return route.abort();});
      await page.goto(origin+'/@fs/'+fixture);
      await page.getByRole('tab',{name:'脚本 1',exact:true}).waitFor();
      assert.equal(await page.getByLabel('营销表达提醒').count(),0,'subjective praise has no warning');
      await page.getByRole('tab',{name:'脚本 2',exact:true}).click();
      await page.getByLabel('营销表达提醒').getByText('第1镜头口播“保暖”缺少已确认资料，可补充商品说明核实',{exact:true}).waitFor();
      assert.equal(await page.getByRole('button',{name:'确认分镜',exact:true}).isEnabled(),true);
      assert.equal(await page.getByRole('alert').count(),0,'ordinary reminder is not a failure');
      assert.equal(await page.getByLabel('顶部提示').count(),0,'ordinary reminder does not trigger a failure toast');
      await page.screenshot({path:fileURLToPath(new URL(width+'-reminder.png',output)),fullPage:true});
      await page.getByRole('button',{name:'确认分镜',exact:true}).click();
      await page.getByRole('button',{name:'该条分镜已确认',exact:true}).waitFor();
      await page.getByRole('button',{name:'编辑脚本',exact:true}).click();
      assert.equal(await page.getByLabel('营销表达提醒').count(),0,'hide stale reminders while editing');
      await page.getByLabel('口播',{exact:true}).fill('永久保温');
      await page.getByRole('button',{name:'保存草稿',exact:true}).click();
      await page.getByTestId('content.storyboard.edit-panel').waitFor({state:'hidden'});
      assert.equal(await page.getByLabel('营销表达提醒').count(),0,'saved edit requires a fresh review');
      await page.getByRole('button',{name:'确认分镜',exact:true}).click();
      await page.getByRole('alert',{name:'分镜确认失败原因'}).waitFor();
      await page.getByLabel('顶部提示').waitFor({state:'visible'});
      assert.equal(await page.getByRole('button',{name:'重试确认分镜',exact:true}).isEnabled(),true);
      await page.getByLabel('顶部提示').waitFor({state:'hidden',timeout:5000});
      await page.screenshot({path:fileURLToPath(new URL(width+'-blocked.png',output)),fullPage:true});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'no page overflow');
      assert.equal(await page.locator('.storyboard-actions button').evaluateAll(buttons=>buttons.some(button=>button.scrollWidth>button.clientWidth+1)),false,'button text fits');
      assert.equal(await page.locator('vite-error-overlay').count(),0);
      assert.deepEqual(errors,[]);assert.deepEqual(requests,[]);
      console.log('PASS '+width+'px: praise allowed, reminder nonblocking, confirmation enabled, edit invalidation, guarantee blocked, transient failure notice, no paid requests');
    }finally{await context.close();}
  }
}finally{await browser.close();}
