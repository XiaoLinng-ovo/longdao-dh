import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import sharp from 'sharp';
import {buildApp} from '../apps/server/src/app.js';
import {query} from '../apps/server/src/infrastructure/postgres.js';
import {createSession} from '../apps/server/src/infrastructure/session.js';
import {S3CompatibleStorage} from '../apps/server/src/infrastructure/storage.js';
import {billingTestDatabase} from './billing-test-database.mts';
const output=new URL('../artifacts/resource-image-dedup/',import.meta.url);await mkdir(output,{recursive:true});
const dispose=await billingTestDatabase(),app=buildApp();app.log.level='silent';const browser=await chromium.launch({headless:true});
const objects=new Map<string,Buffer>(),methods=S3CompatibleStorage.prototype,original={put:methods.putObject,inspect:methods.inspectObject};let writes=0;
methods.putObject=async function(input){writes++;objects.set(input.objectKey,Buffer.from(input.body));return{bucket:this.defaultBucket,objectKey:input.objectKey,byteSize:Buffer.byteLength(input.body)};};
methods.inspectObject=async(_bucket,key)=>objects.has(key)?{byteSize:objects.get(key)!.length}:null;
const org=randomUUID(),ws=randomUUID(),owner=randomUUID(),report:unknown[]=[];
try{
  await query('INSERT INTO organizations(id,name) VALUES($1,$2)',[org,'Image browser fixture']);
  await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)',[ws,org,'图片去重验收空间']);
  await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[owner,owner+'@fixture.invalid','图片验收']);
  await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[owner,ws]);
  const token=(await createSession(owner,ws)).token;
  const cover=await readFile(new URL('../demo/assets/covers/skincare1.jpg',import.meta.url));
  const image=await sharp(cover).png().toBuffer(),similar=await sharp(cover).resize({width:160}).png().toBuffer();
  const uploaded=await app.inject({method:'POST',url:'/api/v1/assets/images',headers:{authorization:'Bearer '+token,'content-type':'image/png'},payload:similar});assert.equal(uploaded.statusCode,201,uploaded.body);
  for(const width of [1440,390]){
    const context=await browser.newContext({viewport:{width,height:width>600?1000:844}}),page=await context.newPage(),errors:string[]=[],requests:unknown[]=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/api/**',async route=>{
      const req=route.request(),url=new URL(req.url());
      const media=url.pathname.match(/^\/api\/v1\/assets\/([^/]+)\/content$/);
      if(media){const asset=(await query('SELECT object_key,mime_type FROM assets WHERE id=$1',[media[1]]))!.rows[0];return route.fulfill({contentType:asset.mime_type,body:objects.get(asset.object_key)!});}
      const response=await app.inject({method:req.method() as 'POST',url:url.pathname+url.search,headers:{...req.headers(),authorization:'Bearer '+token,host:'localhost:4000'},...(req.postDataBuffer()?{payload:req.postDataBuffer()!}:{})});
      requests.push({path:url.pathname,status:response.statusCode});return route.fulfill({status:response.statusCode,contentType:response.headers['content-type'] as string??'application/json',body:response.body});
    });
    try{
      await page.goto((process.env.RESOURCE_CENTER_UI_URL??'http://127.0.0.1:5174')+'/resource-center');
      await page.getByRole('button',{name:'上传图片',exact:true}).first().click();
      const dialog=page.getByRole('dialog');await dialog.getByLabel('图片文件').setInputFiles({name:'护肤商品.png',mimeType:'image/png',buffer:image});
      await dialog.getByRole('button',{name:'上传',exact:true}).click();
      const expected=width===1440?'已保存到资源中心':'该图片已在资源中心，已复用';
      await page.getByText(expected,{exact:true}).waitFor();const started=Date.now();
      await page.screenshot({path:fileURLToPath(new URL('saved-'+width+'.png',output)),fullPage:true});
      await page.locator('.toast').waitFor({state:'detached',timeout:5000});assert.ok(Date.now()-started>=2800);
      const beforeWrites=writes;
      await page.getByRole('button',{name:'上传图片',exact:true}).first().click();
      await page.getByRole('dialog').getByLabel('图片文件').setInputFiles({name:'改名再传.png',mimeType:'image/png',buffer:image});
      await page.getByRole('dialog').getByRole('button',{name:'上传',exact:true}).click();
      await page.getByText('该图片已在资源中心，已复用',{exact:true}).waitFor();assert.equal(writes,beforeWrites);
      await page.locator('.toast').waitFor({state:'detached',timeout:5000});
      await page.getByRole('button',{name:'相似图片',exact:true}).click();
      await page.locator('.rc-similarity-pair').first().waitFor();
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
      assert.equal(await page.evaluate(()=>[...document.querySelectorAll('.rc-dialog *')].some(e=>e.getBoundingClientRect().right>innerWidth+1)),false);
      await page.screenshot({path:fileURLToPath(new URL('similar-'+width+'.png',output)),fullPage:true});
      if(width===1440){
        await page.locator('.rc-similarity-pair input[type=checkbox]').first().check();
        await page.getByRole('button',{name:'移出所选（1）',exact:true}).click();await page.getByRole('button',{name:'确认移出',exact:true}).click();
        await page.getByText('1 项资源已移出，原文件仍保留',{exact:true}).waitFor();
        const hidden=(await query('SELECT resource_id FROM resource_user_state WHERE workspace_id=$1 AND user_id=$2 AND hidden_at IS NOT NULL',[ws,owner]))!.rows;
        assert.ok(hidden.length>0);
        const restored=await app.inject({method:'POST',url:'/api/v1/resource-center/manage',headers:{authorization:'Bearer '+token},payload:{ids:hidden.map(r=>r.resource_id),action:'restore'}});assert.equal(restored.statusCode,200,restored.body);
      }
      assert.deepEqual(errors,[]);report.push({width,realHandlers:true,isolatedDatabase:true,mockedStorage:true,newAndReuse:true,toastAutoDismiss:true,similarComparison:true,noOverflow:true,errors});
      console.log('PASS image dedup browser '+width);
    }catch(error){await page.screenshot({path:fileURLToPath(new URL('failure-'+width+'.png',output)),fullPage:true});await writeFile(new URL('failure-'+width+'.json',output),JSON.stringify({requests,errors,text:await page.locator('body').innerText()},null,2));throw error;}
    finally{await context.close();}
  }
  await writeFile(new URL('browser-report.json',output),JSON.stringify({report,writes,media:'local fixture image bytes, mocked object storage, no production writes or provider generation'},null,2));
}finally{methods.putObject=original.put;methods.inspectObject=original.inspect;await browser.close();await app.close();await dispose();}

