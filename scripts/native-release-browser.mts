import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {chromium} from 'playwright';

const origin=process.argv[2]??'http://127.0.0.1:4192';
const output=resolve(process.argv[3]??'.local/reports/native-release-browser');
await mkdir(output,{recursive:true});
const browser=await chromium.launch({headless:true}),results=[];
try{
  for(const width of [1440,390,360]){
    const page=await browser.newPage({viewport:{width,height:width>600?1000:844}});
    const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
    const response=await page.goto(origin);assert.equal(response?.status(),200);
    await page.waitForLoadState('networkidle');
    const text=(await page.locator('body').innerText()).trim();assert.ok(text.length>20);
    assert.equal(await page.locator('vite-error-overlay,[data-nextjs-dialog]').count(),0);
    assert.ok(await page.getByRole('button').count()>0);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
    await page.screenshot({path:join(output,'deployed-'+width+'.png'),fullPage:true});
    const health=await page.request.get(origin+'/api/health');assert.equal(health.status(),200);
    const protectedRoute=await page.request.get(origin+'/api/v1/generation-tasks');assert.equal(protectedRoute.status(),401);
    await page.reload();await page.waitForLoadState('networkidle');assert.deepEqual(errors,[]);
    results.push({width,status:'passed',health:health.status(),unauthenticatedTasks:protectedRoute.status(),errors});
    await page.close();
  }
  await writeFile(join(output,'deployed-browser.json'),JSON.stringify({checkedAt:new Date().toISOString(),origin,status:'passed',results},null,2));
  console.log(JSON.stringify({status:'passed',results}));
}finally{await browser.close();}
