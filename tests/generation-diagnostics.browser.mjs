import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const origin=process.env.DIAGNOSTICS_UI_URL??'http://127.0.0.1:5173';
const output=new URL('../artifacts/task-diagnostics/',import.meta.url);
await mkdir(output,{recursive:true});
const browser=await chromium.launch({headless:true});
try { for(const width of [1440,390,360]) {
  const context=await browser.newContext({viewport:{width,height:1000}});
  try {
    await context.grantPermissions(['local-network-access'],{origin});
    const page=await context.newPage(), errors=[], writes=[], reads=[];
    let role='platform_admin',listState='normal',saveConflict=false;
    const stamp='2026-11-26T02:00:00Z',id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const task={id,workspaceId:'fixture-workspace',workspaceName:'服装测试企业',userId:'fixture-user',userName:'测试创建者',type:'product-video',status:'failed',progress:20,
      productName:'秋冬针织服装样品',videoTitle:'商品穿搭展示素材',provider:'openai-compatible',model:'gpt-6.1-sol',errorCode:'VIDEO_SUBMISSION_UNCERTAIN',errorMessage:'服务商提交结果不明确，需核对任务号',
      createdAt:stamp,updatedAt:stamp,handling:'pending',assigneeId:null,assigneeName:'',version:0,taskRevision:'a'.repeat(32),attempt:{stage:'submit',model:'fixture-video-model',sourceName:'gpt-6.1-sol connection',provider:'hidden-provider',httpStatus:429},
      providerRequestId:'fixture-provider-job',retryCount:0,transitionMode:'tail-reference',durationSeconds:30,usage:{total_tokens:42},
      recovery:'提交结果待核对，禁止直接重新提交；先核对服务商任务。',shots:[],events:[],history:[],appeals:[{id:'appeal-1',status:'pending'}]};
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/api/**',async route=>{
      const request=route.request(),path=new URL(request.url()).pathname,method=request.method();
      let data={items:[],total:0};
      if(method==='GET')reads.push(request.url()); else if(method!=='OPTIONS')writes.push(path);
      if(path==='/api/auth/me')data={id:'fixture-user',workspaceId:'fixture-workspace',role,isPlatformAdmin:role==='platform_admin',email:'qa@example.invalid',displayName:'测试用户'};
      else if(path==='/api/health')data={status:'healthy',database:'connected'};
      else if(path==='/api/v1/settings/public')data={general:{platformName:'龙道智能带货',timezone:'Asia/Shanghai',currency:'CNY'}};
      else if(path==='/api/v1/workspaces')data=[{id:'fixture-workspace',name:'服装测试企业'}];
      else if(path==='/api/v1/platform/generation-diagnostics/options')data={workspaces:[{id:'fixture-workspace',name:'服装测试企业'}],users:[],admins:[]};
      else if(path==='/api/v1/platform/generation-diagnostics'){
        if(listState==='error')return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:{code:'FIXTURE_ERROR',message:'诊断读取暂时失败'}})});
        data={items:listState==='empty'?[]:[task],total:listState==='empty'?0:1,pageInfo:{page:1,hasNextPage:false,hasPreviousPage:false}};
      }else if(path==='/api/v1/platform/generation-diagnostics/'+id)data=task;
      else if(path==='/api/v1/platform/generation-diagnostics/'+id+'/events'){
        if(saveConflict)return route.fulfill({status:409,contentType:'application/json',body:JSON.stringify({error:{code:'DIAGNOSTIC_VERSION_CHANGED',message:'处理记录已更新，请刷新后重新提交'}})});
        const body=request.postDataJSON();assert.equal(body.version,task.version);assert.equal(body.taskRevision,task.taskRevision);
        task.version++;task.handling=body.status;task.history.unshift({id:'event-'+task.version,status:body.status,actor:'管理员',assigneeId:null,note:body.note,createdAt:stamp,taskRevision:task.taskRevision});data={saved:true};
      }else if(path==='/api/v1/generation-tasks')data={items:[{...task,errorMessage:'api_key=must-not-display https://private.invalid/request'}],total:1,pageInfo:{hasNextPage:false,hasPreviousPage:false}};
      else if(path==='/api/v1/video-downloads/active')data=null;
      else if(!['GET','OPTIONS'].includes(method)&&!path.endsWith('/selection-context')&&!path.endsWith('/asset-status'))throw new Error('Unexpected write: '+path);
      await route.fulfill({contentType:'application/json',body:JSON.stringify({data,error:null})});
    });
    await page.goto(origin+'/review-center');await page.getByRole('heading',{name:'任务诊断',exact:true}).waitFor();
    assert.ok(page.url().includes('/platform-admin/tasks'));
    await page.getByLabel('错误码',{exact:true}).fill('VIDEO_SUBMISSION_UNCERTAIN');
    const filtered=page.waitForResponse(r=>r.url().includes('generation-diagnostics?')&&r.url().includes('errorCode='));
    await page.getByRole('button',{name:'查询',exact:true}).click();await filtered;
    await page.getByRole('button',{name:'查看诊断',exact:true}).click();await page.getByText('fixture-provider-job',{exact:true}).waitFor();
    await page.screenshot({path:fileURLToPath(new URL(width+'-overview.png',output)),fullPage:true});
    const aside=page.getByRole('complementary',{name:'任务诊断详情'});
    assert.equal(await page.getByLabel('模型',{exact:true}).count(),0);
    assert.equal(await page.getByText(/openai-compatible|gpt-6\.1-sol|fixture-video-model|hidden-provider/).count(),0);
    assert.equal(await aside.getByText(/^(模型|视频模型|配置名称|provider)$/).count(),0);
    assert.equal(await aside.getByText('submit',{exact:true}).isVisible(),true);
    assert.equal(await aside.getByText('429',{exact:true}).isVisible(),true);
    assert.ok(!reads.some(url=>new URL(url).searchParams.has('model')));
    assert.equal(await aside.getByRole('link',{name:/查看工单/}).getAttribute('href'),'/admin/appeals/appeal-1');
    assert.equal(await aside.getByRole('button',{name:/重试|恢复|生成视频/}).count(),0);
    await aside.getByLabel('处理说明',{exact:true}).fill('已核对服务商任务，等待核查结果');
    await aside.getByRole('button',{name:'保存处理记录',exact:true}).click();await page.getByText('处理记录已保存',{exact:true}).waitFor();
    assert.equal(task.version,1);assert.equal(writes.filter(p=>p.endsWith('/events')).length,1);
    saveConflict=true;await aside.getByLabel('处理说明',{exact:true}).fill('此结论需要保留以便刷新后复核');
    await aside.getByRole('button',{name:'保存处理记录',exact:true}).click();await page.getByText('处理记录已更新，请刷新后重新提交',{exact:true}).waitFor();
    assert.equal(await aside.locator('textarea').inputValue(),'此结论需要保留以便刷新后复核');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'admin page overflow '+width);
    await page.locator('.task-diagnostics-page').evaluate(el=>el.scrollIntoView({block:'start'}));
    await page.screenshot({path:fileURLToPath(new URL(width+'-admin.png',output)),fullPage:true});
    listState='empty';await page.getByRole('button',{name:'刷新任务诊断'}).click();await page.getByText('暂无符合条件的任务').waitFor();
    listState='error';await page.getByRole('button',{name:'刷新任务诊断'}).click();await page.getByText('诊断读取暂时失败',{exact:true}).waitFor();
    role='brand_operator';await page.goto(origin+'/review-center');await page.getByRole('heading',{name:'生成任务',exact:true}).waitFor();
    assert.ok(page.url().includes('/generation-tasks'));await page.getByRole('button',{name:'重试',exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'重试',exact:true}).isDisabled(),true);
    assert.equal(await page.getByText(/must-not-display|private.invalid/).count(),0);
    assert.equal(await page.getByRole('link',{name:/任务与成本|审核与成本/}).count(),0);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'user page overflow '+width);
    await page.screenshot({path:fileURLToPath(new URL(width+'-user.png',output)),fullPage:true});
    await page.goto(origin+'/platform-admin/tasks');await page.getByRole('heading',{name:'暂无访问权限',exact:true}).waitFor();
    assert.deepEqual(errors,[]);assert.ok(!reads.some(p=>p.includes('/analytics/ai-cost')));
    assert.ok(writes.every(p=>p.endsWith('/events')||p.endsWith('/selection-context')||p.endsWith('/asset-status')));
    console.log('PASS '+width+': hidden model identifiers, redirects, filters, diagnostics, save/conflict, empty/error, user isolation; no paid calls');
  } finally {await context.close();}
} } finally {await browser.close();}
