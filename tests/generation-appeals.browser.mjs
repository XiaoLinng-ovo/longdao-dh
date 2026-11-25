import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
const origin=process.env.STORYBOARD_UI_URL??'http://127.0.0.1:5283';
const output=new URL('../artifacts/generation-appeals/',import.meta.url);await mkdir(output,{recursive:true});
const browser=await chromium.launch({headless:true});
try{for(const width of [1440,390,360]){
  const context=await browser.newContext({viewport:{width,height:1000}});
  try{
    await context.grantPermissions(['local-network-access'],{origin});
    const page=await context.newPage(),errors=[],writes=[];
    let role='brand_operator',appeal=null,read=false;
    const task='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const stamp='2026-11-23T02:00:00Z';
    const view=admin=>({...appeal,events:appeal.events.filter(e=>admin||e.public),...(admin?{evidence:{capturedAt:stamp,task:{id:task,status:'failed',errorCode:'FIXTURE_FAILURE'},shots:[],events:[],attempt:{},storyboard:{title:'保存的分镜'},fee:{status:'pending'}}}:{})});
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/api/**',async route=>{
      const request=route.request(),path=new URL(request.url()).pathname,method=request.method();let data={items:[],total:0};
      if(!['GET','OPTIONS'].includes(method))writes.push(path);
      if(path==='/api/auth/me')data={id:'fixture-user',workspaceId:'fixture-workspace',role,isPlatformAdmin:role==='platform_admin',email:'qa@example.invalid',displayName:'测试用户'};
      else if(path==='/api/health')data={status:'healthy',database:'connected'};
      else if(path==='/api/v1/settings/public')data={general:{platformName:'龙道智能带货',timezone:'Asia/Shanghai',currency:'CNY'}};
      else if(path==='/api/v1/workspaces')data=[{id:'fixture-workspace',name:'测试企业'}];
      else if(path==='/api/v1/generation-tasks')data={items:[{id:task,type:'product-video',status:'failed',progress:12,errorCode:'FIXTURE_FAILURE',errorMessage:'第二镜头生成失败，第一镜头已保存',createdAt:stamp,updatedAt:stamp}],total:1,pageInfo:{hasNextPage:false,hasPreviousPage:false}};
      else if(path==='/api/v1/my/appeals'&&method==='GET')data={items:appeal?[view(false)]:[],total:appeal?1:0,page:1};
      else if(path==='/api/v1/my/appeals'&&method==='POST'){
        const body=request.postDataJSON();assert.equal(body.taskId,task);
        appeal={id,taskId:task,category:body.category,description:body.description,status:'pending',version:1,assigneeId:null,createdAt:stamp,updatedAt:stamp,canAccessTask:true,taskLink:'/generation-tasks?taskId='+task,batch:null,feeMode:'manual',usage:[],adjustments:[],attachments:[],events:[{id:'e1',action:'submitted',message:'申诉已提交，等待受理',public:true,createdAt:stamp}]};data=view(false);
      }else if(path==='/api/v1/my/notifications')data={items:appeal?[{id:'n1',appealId:id,title:'申诉进度已更新',readAt:read?stamp:null,createdAt:stamp}]:[],total:appeal?1:0,unread:appeal&&!read?1:0,page:1};
      else if(path==='/api/v1/my/notifications/read'){read=true;data={saved:true};}
      else if(path.endsWith('/'+id)&&path.includes('appeals'))data=view(path.includes('/platform/'));
      else if(path.endsWith('/events')&&path.includes('appeals')){
        const body=request.postDataJSON();assert.equal(body.version,appeal.version);
        const action=body.action;appeal.version++;
        if(['processing','needs-info','awaiting-confirmation'].includes(action))appeal.status=action;
        if(action==='confirm')appeal.status='resolved';
        appeal.events.push({id:'e'+appeal.version,action,message:body.message,public:action!=='internal',createdAt:stamp});data=view(path.includes('/platform/'));
      }else if(path==='/api/v1/video-downloads/active')data=null;
      else if(method!=='GET'&&method!=='OPTIONS'&&!path.endsWith('/selection-context')&&!path.endsWith('/asset-status'))throw new Error('Unexpected write '+path);
      await route.fulfill({contentType:'application/json',body:JSON.stringify({data,error:null})});
    });
    await page.goto(origin+'/generation-tasks');await page.getByRole('button',{name:'申诉 / 查看进度'}).click();
    const dialog=page.getByRole('dialog',{name:'任务异常申诉'});await dialog.waitFor();
    await dialog.getByLabel('问题类型').selectOption('billing');await dialog.getByLabel('问题说明').fill('第一段成功，第二段失败，希望核对费用并继续生成');
    await dialog.getByRole('button',{name:'提交申诉',exact:true}).click();await page.getByRole('heading',{name:'申诉详情',exact:true}).waitFor();
    assert.equal(writes.filter(path=>path==='/api/v1/my/appeals').length,1);
    assert.equal(appeal.status,'pending');
    await page.getByRole('button',{name:'通知',exact:true}).click();
    await page.getByRole('region',{name:'消息通知'}).getByRole('link',{name:'全部消息'}).click();await page.getByRole('main').getByRole('heading',{name:'消息中心',exact:true}).waitFor();assert.equal(read,false);
    await page.getByRole('button',{name:/申诉进度已更新/}).click();await page.getByRole('heading',{name:'申诉详情',exact:true}).waitFor();assert.equal(read,true);
    role='platform_admin';await page.goto(origin+'/admin/appeals/'+id);await page.getByRole('heading',{name:'执行证据',exact:true}).waitFor();
    await page.getByLabel('操作').selectOption('processing');await page.getByLabel('处理说明',{exact:true}).fill('已受理，正在核对执行和费用证据');await page.getByRole('button',{name:'提交',exact:true}).click();await page.getByText('已受理，正在核对执行和费用证据',{exact:true}).waitFor();
    await page.getByLabel('操作').selectOption('internal');await page.getByLabel('内部备注',{exact:true}).fill('内部诊断备注不可给用户');await page.getByRole('button',{name:'提交',exact:true}).click();await page.getByText('内部诊断备注不可给用户',{exact:true}).waitFor();
    await page.getByLabel('操作').selectOption('awaiting-confirmation');await page.getByLabel('处理说明',{exact:true}).fill('已核对处理结果，请查看并确认');await page.getByRole('button',{name:'提交',exact:true}).click();await page.getByText('已核对处理结果，请查看并确认',{exact:true}).waitFor();
    await page.screenshot({path:fileURLToPath(new URL(width+'-admin.png',output)),fullPage:true});
    role='brand_operator';await page.goto(origin+'/appeals/'+id);await page.getByRole('heading',{name:'申诉详情',exact:true}).waitFor();
    assert.equal(await page.getByText('内部诊断备注不可给用户',{exact:true}).count(),0);
    await page.getByLabel('操作').selectOption('confirm');await page.getByLabel('处理说明',{exact:true}).fill('已查看结果，确认问题处理完成');await page.getByRole('button',{name:'提交',exact:true}).click();await page.getByText('已解决',{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'page overflow '+width);
    assert.equal(await page.locator('.appeal-page button,.appeal-page select').evaluateAll(nodes=>nodes.some(node=>node.scrollWidth>node.clientWidth+1)),false,'control overflow '+width);
    await page.screenshot({path:fileURLToPath(new URL(width+'-user.png',output)),fullPage:true});
    assert.deepEqual(errors,[]);assert.ok(writes.every(path=>path.startsWith('/api/v1/my/')||path.includes('/generation-appeals/')||path.endsWith('/selection-context')||path.endsWith('/asset-status')));
    console.log('PASS '+width+': task appeal -> persistent bell -> support reply/internal note -> user confirmation; no paid calls');
  }finally{await context.close();}
}}finally{await browser.close();}

