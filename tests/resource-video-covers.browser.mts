import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {extractVideoPoster} from '../apps/server/src/infrastructure/video-ingest.js';

const origin=process.env.RESOURCE_CENTER_UI_URL??'http://127.0.0.1:5174';
const output=new URL('../artifacts/resource-video-covers/',import.meta.url);
await mkdir(output,{recursive:true});
const covers=await Promise.all(['bottle-1.mp4','bottle-2.mp4'].map(async name=>extractVideoPoster(await readFile(new URL('../demo/assets/videos/'+name,import.meta.url)))));
const timestamp='2026-11-19T01:00:00Z',results:unknown[]=[];
const browser=await chromium.launch({headless:true});
try{
  for(const width of [1440,390,320]){
    const context=await browser.newContext({viewport:{width,height:width>600?1000:844}});
    try{
      const page=await context.newPage(),errors:string[]=[];let failCover=false,mutations=0;
      const items=['video','video','ai-video'].map((category,index)=>({
        id:'qa-'+index,title:['产品展示视频','使用效果视频','AI裂变成片'][index],category,
        assetId:'asset-'+index,assetIds:['asset-'+index],materialId:null,generationTaskId:null,variantIndex:null,
        subtype:null,productId:null,coverUrl:'/api/v1/resource-center/items/qa-'+index+'/cover',savedAt:timestamp,createdAt:timestamp,
        sources:[{type:category==='ai-video'?'generation':'upload',id:'source-'+index,slot:'default',createdAt:timestamp}],
        duplicateCount:index===0?2:index===1?3:1,favorite:false,liked:false,width:720,height:1280,durationSeconds:6,
        mimeType:'video/mp4',byteSize:100,status:'ready',permittedActions:{preview:true,download:true,openWorkspace:false},
      }));
      page.on('pageerror',error=>errors.push(error.message));
      await page.route('**/api/**',async route=>{
        const request=route.request(),url=new URL(request.url()),path=url.pathname;
        if(!['GET','HEAD'].includes(request.method())){mutations++;return route.abort();}
        if(path.endsWith('/cover')){
          if(failCover)return route.fulfill({status:503,body:'temporarily unavailable'});
          const index=Number(path.split('/').at(-2)!.replace('qa-',''));
          return route.fulfill({contentType:covers[index%2].mimeType,body:covers[index%2].buffer});
        }
        let data:unknown={items:[],total:0};
        if(path==='/api/health')data={status:'healthy',database:'connected'};
        else if(path==='/api/auth/me')data={id:'qa-user',workspaceId:'qa-workspace',role:'brand_operator',email:'qa@test.invalid',displayName:'测试运营'};
        else if(path==='/api/v1/settings/public')data={general:{platformName:'龙道智能带货',timezone:'Asia/Shanghai',currency:'CNY'}};
        else if(path==='/api/v1/workspaces')data=[{id:'qa-workspace',name:'视频封面测试空间'}];
        else if(path==='/api/v1/products')data=[];
        else if(path==='/api/v1/resource-center/summary')data={categories:{image:0,video:2,'ai-video':1},total:3};
        else if(path==='/api/v1/resource-center/items'){
          const selected=items.filter(item=>item.category===url.searchParams.get('category'));
          data={items:selected,total:selected.length,pageInfo:{hasMore:false,nextCursor:null}};
        }else if(path.startsWith('/api/v1/resource-center/items/'))data=items.find(item=>path.endsWith('/'+item.id));
        await route.fulfill({contentType:'application/json',body:JSON.stringify({data,error:null})});
      });
      await page.goto(origin+'/resource-center');
      await page.getByRole('tab',{name:/视频素材/}).click();
      await page.getByRole('heading',{name:'产品展示视频',exact:true}).waitFor();
      assert.equal(await page.locator('.rc-grid article').count(),2);
      for(const image of await page.locator('.rc-cover img').all()){
        await image.scrollIntoViewIfNeeded();
        await image.evaluate((element:HTMLImageElement)=>element.decode());
        assert.ok(await image.evaluate((element:HTMLImageElement)=>element.naturalWidth>0));
      }
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
      await page.screenshot({path:fileURLToPath(new URL('video-'+width+'.png',output)),fullPage:true});
      failCover=true;
      await page.getByRole('tab',{name:/AI视频/}).click();
      await page.getByText('封面暂不可用',{exact:true}).waitFor();
      await page.locator('.toast').filter({hasText:'封面暂不可用'}).waitFor();
      await page.locator('.toast').waitFor({state:'detached',timeout:5000});
      failCover=false;
      await page.getByRole('button',{name:'刷新资源',exact:true}).click();
      const aiCover=page.locator('.rc-cover img');await aiCover.waitFor();
      await aiCover.evaluate((element:HTMLImageElement)=>element.decode());
      assert.ok(await aiCover.evaluate((element:HTMLImageElement)=>element.naturalWidth>0));
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
      await page.screenshot({path:fileURLToPath(new URL('ai-video-'+width+'.png',output)),fullPage:true});
      assert.deepEqual(errors,[]);assert.equal(mutations,0);
      assert.equal(await page.locator('vite-error-overlay').count(),0);
      results.push({width,videoCoversDecoded:2,aiCoverDecoded:true,failureToastDismissed:true,refreshRetry:true,noOverflow:true,mutations});
      console.log('PASS video covers '+width);
    }finally{await context.close();}
  }
  await writeFile(new URL('report.json',output),JSON.stringify({mode:'isolated API fixtures and real ffmpeg video frames',results},null,2));
}finally{await browser.close();}
