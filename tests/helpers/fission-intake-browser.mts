import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import type {FastifyInstance} from 'fastify';

export async function runFissionIntakeBrowser(app:FastifyInstance,input:{token:string;productId:string;video:Buffer;image:Buffer;viewportWidth?:number;drain():Promise<void>}){
  const url=await app.listen({host:'127.0.0.1',port:0}),browser=await chromium.launch({headless:true,args:['--renderer-process-limit=1','--js-flags=--max-old-space-size=128']});
  const viewportWidth=input.viewportWidth??1440;
  const directory='.local/fission-first-intake'+(viewportWidth===1440?'':'-'+viewportWidth);await mkdir(directory,{recursive:true});
  const context=await browser.newContext({viewport:{width:viewportWidth,height:1000},isMobile:viewportWidth<600,hasTouch:viewportWidth<600}),page=await context.newPage();
  const checkpoints:string[]=[];
  const checkpoint=async(name:string)=>{
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),viewportWidth,name+' must not overflow the viewport');
    await page.screenshot({path:directory+'/'+name+'.png',fullPage:true});checkpoints.push(name);
  };
  const errors:string[]=[],external:string[]=[],mutations:string[]=[],briefRequests:{method:string;path:string;body:unknown}[]=[],failures:{url:string;status:number;body:string}[]=[];
  page.on('response',async response=>{if(response.status()>=400&&response.url().startsWith(url+'/api/'))failures.push({url:new URL(response.url()).pathname,status:response.status(),body:(await response.text().catch(()=>'' )).slice(0,2000)});});
  page.on('pageerror',error=>errors.push(String(error)));
  page.on('request',request=>{if(!['GET','HEAD','OPTIONS'].includes(request.method()))mutations.push(request.method()+' '+new URL(request.url()).pathname);if(request.url().includes('/product-brief'))briefRequests.push({method:request.method(),path:new URL(request.url()).pathname,body:request.postData()});});
  await page.route('**/*',route=>{const target=route.request().url();if(target.startsWith(url+'/')||target.startsWith('blob:')||target.startsWith('data:'))return route.continue();external.push(target);return route.abort();});
  page.setDefaultTimeout(20000);
  try{
    await context.addCookies([{name:'ld_session',value:input.token,url,httpOnly:true},{name:'ld_csrf',value:'intake-fixture',url}]);
    await page.goto(url+'/resource-center');
    await page.getByRole('heading',{name:'暂无图片',exact:true}).waitFor();
    await page.getByRole('button',{name:'上传视频',exact:true}).first().click();
    const upload=page.getByRole('dialog',{name:'上传视频'});
    await upload.getByLabel('视频文件',{exact:true}).setInputFiles({name:'first-intake.mp4',mimeType:'video/mp4',buffer:input.video});
    await upload.getByLabel('资源名称',{exact:true}).fill('首次上传原片');
    await upload.getByRole('combobox').selectOption(input.productId);
    await checkpoint('upload-ready');
    const registered=page.waitForResponse(response=>response.url().endsWith('/api/v1/video-materials')&&response.request().method()==='POST');
    await upload.getByRole('button',{name:'上传',exact:true}).click();
    const response=await registered;assert.equal(response.status(),201,await response.text());
    const material=(await response.json()).data;
    assert.equal(material.durationSeconds,5,'upload must propagate server-measured duration');
    await upload.waitFor({state:'hidden'});
    await page.goto(url+'/video-materials');
    await page.getByTestId('video.select.'+material.id).click();
    await checkpoint('source-selected');
    await page.getByRole('button',{name:'进入裂变 ↗',exact:true}).click();
    await page.getByRole('region',{name:'参考素材',exact:true}).waitFor();
    assert.match(new URL(page.url()).pathname,/^\/content-fission\/batches\/[^/]+$/,'editable workspace must open only at its durable batch address');
    await page.getByLabel('商品名称',{exact:true}).fill('白色水杯');
    await page.getByLabel('已确认的商品事实',{exact:true}).fill('容量500ml');
    await page.getByLabel('商品外观约束',{exact:true}).fill('White cylinder cup');
    const imageSaved=page.waitForResponse(r=>r.url().endsWith('/assets/images')&&r.request().method()==='POST');
    await page.locator('.fission-brief-upload input[type=file]').setInputFiles({name:'product.png',mimeType:'image/png',buffer:input.image});
    assert.equal((await imageSaved).status(),201);
    assert.equal(await page.getByLabel('商品名称',{exact:true}).inputValue(),'白色水杯','image upload must preserve the product name');
    assert.equal(await page.getByRole('textbox',{name:/^已确认的商品事实/}).inputValue(),'容量500ml','image upload must preserve confirmed facts');
    assert.equal(await page.getByRole('textbox',{name:/^商品外观约束/}).inputValue(),'White cylinder cup','image upload must preserve appearance constraints');
    const briefSaved=page.waitForResponse(r=>r.url().endsWith('/product-brief')&&r.request().method()==='PUT');
    await page.getByRole('button',{name:'确认并保存商品资料',exact:true}).click();assert.equal((await briefSaved).status(),200);
    await page.getByRole('button',{name:'重新确认商品资料',exact:true}).waitFor();
    await page.getByLabel('视频时长',{exact:true}).selectOption('5');
    const voice=page.getByRole('checkbox',{name:'中文配音',exact:true});if(await voice.isChecked())await voice.uncheck();
    await checkpoint('creation-ready');
    await page.getByTestId('content.storyboard.generate').click();
    const dialog=page.getByRole('dialog',{name:'确认仿写脚本创作'});await dialog.waitFor();
    await checkpoint('creation-confirmation');
    const committed=page.waitForResponse(r=>r.url().endsWith('/commit')&&r.request().method()==='POST');
    await dialog.getByRole('button',{name:'确认并开始',exact:true}).click();assert.equal((await committed).status(),200);
    await input.drain();await page.reload();
    const confirm=page.getByRole('button',{name:'确认分镜',exact:true});await confirm.waitFor({timeout:30000});
    await checkpoint('storyboard-ready');
    const confirmed=page.waitForResponse(r=>r.url().endsWith('/confirm-storyboard')&&r.request().method()==='POST');
    await confirm.click();assert.equal((await confirmed).status(),200);
    await page.getByRole('button',{name:'该条分镜已确认',exact:true}).waitFor();
    const productionMutations=()=>mutations.filter(value=>value.includes('/fission-batches')||value==='POST /api/v1/assets'||value==='POST /api/v1/video-materials'||value==='POST /api/v1/assets/images');
    const mutationCount=productionMutations().length;
    await page.reload();await page.getByRole('button',{name:'该条分镜已确认',exact:true}).waitFor();
    assert.equal(productionMutations().length,mutationCount,'refresh must not recreate analysis or scripts');
    for(const width of [1440,390]){
      await page.setViewportSize({width,height:1000});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
      await page.screenshot({path:directory+'/confirmed-'+width+'.png',fullPage:true});
      await page.getByRole('button',{name:'该条分镜已确认',exact:true}).scrollIntoViewIfNeeded();
      await page.screenshot({path:directory+'/script-confirmed-'+width+'.png',fullPage:false});
    }
    assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
    await writeFile(directory+'/report.json',JSON.stringify({actualApplicationEntry:true,cookieAuthentication:true,initialViewportWidth:viewportWidth,checkpoints,upload:true,sourceSelection:true,analysis:'actual worker/local mock provider',scriptConfirmation:true,paidVideoSubmission:false,mutations,errors,external},null,2));
    return material.id as string;
  }catch(error){await page.screenshot({path:directory+'/failed.png',fullPage:true}).catch(()=>undefined);await writeFile(directory+'/failed.html',await page.content());await writeFile(directory+'/failed-requests.json',JSON.stringify({errors,external,mutations,failures,briefRequests},null,2));throw error;}
  finally{await context.close();await browser.close();}
}
