import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {resolve} from 'node:path';
const browser=await chromium.launch({headless:true});
try {
  const page=await browser.newPage();
  const errors=[];
  let commits=0;
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/api/**',async route=>{
    if(route.request().url().endsWith('/retry-plan'))return route.continue();
    if(route.request().url().endsWith('/retry'))commits++;
    return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({data:{id:'retry-fixture',status:'queued'},error:null})});
  });
  for(const width of [1440,390,360]) {
    await page.setViewportSize({width,height:900});
    await page.goto('http://127.0.0.1:5285/__qa/shot-retry');
    await page.getByRole('button',{name:'重试',exact:true}).click();
    const dialog=page.getByRole('dialog');
    await dialog.waitFor();
    assert.match(await dialog.innerText(),/保留 1 段，重新生成 1 段/);
    assert.match(await dialog.innerText(),/可能再次产生算力费用/);
    const bounds=await dialog.boundingBox();
    assert.ok(bounds.x>=0&&bounds.x+bounds.width<=width+1);
    await page.screenshot({path:resolve('.local/shot-retry-'+width+'.png')});
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'detached'});
    assert.equal(await page.getByRole('button',{name:'重试',exact:true}).evaluate(el=>el===document.activeElement),true);
    await page.getByRole('button',{name:'重试',exact:true}).click();
    await page.getByRole('button',{name:'确认并开始',exact:true}).click();
    await dialog.waitFor({state:'detached'});
    console.log('PASS retry confirmation viewport '+width);
  }
  assert.equal(commits,3);
  assert.deepEqual(errors,[]);
} finally {await browser.close();}

