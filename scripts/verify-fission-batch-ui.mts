// UI-only fixture server. It never connects to the application database or model providers.
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
const product='33333333-3333-4333-8333-333333333333';
const sources=['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222'];
const batch:any={id:'44444444-4444-4444-8444-444444444444',paused:false,stopped:false,status:'waiting',planned:3,completed:0,items:sources.map((id,position)=>({
  id:'item-'+position,sourceVideoId:id,productId:product,position,count:position+1,revision:1,draft:{frameIndex:0,analysisByFrame:{},renderMode:'ai-original'},state:'pending',completed:0,readiness:'待准备',storyboardToken:null,storyboardConfirmed:false,
  source:{title:position?'办公室水杯使用场景与细节展示':'日常水杯开箱与商品外观展示',productName:'真实商品测试水杯',available:true,creatorName:'本地测试素材',platform:'抖音',metadata:{coverAssetId:'fixture'}},tasks:[],
}))};
const envelope=(data:unknown)=>JSON.stringify({data,error:null});
if(process.env.FISSION_UI_RESULTS==='1') {
  const output={variants:[{title:'通勤桌边的新搭档',creativeConcept:'用晨间办公场景呈现杯身与容量',adaptationNotes:'内部参考分析不可见',shots:[{index:1,durationSeconds:5,visual:'白色水杯放在办公桌边，镜头由全景推进杯身细节',voiceover:'桌边放一只五百毫升的水杯，工作时喝水更顺手。',subtitle:'500ml 日常容量',camera:'缓慢推进',transition:'自然切换',analysis:'内部原片拆解不可见',videoPrompt:'Internal diagnostic prompt'}],publishCopy:'桌边一杯水，开启工作日',performanceDirection:'自然轻快'}]};
  batch.items[0].draft={storyboard:true,storyboardOutput:output};
  batch.items[0].storyboardToken='fixture-token';batch.items[0].state='storyboard-confirmation';
  batch.items[0].tasks=[{id:'reference',stage:'transcript',status:'succeeded',progress:100},{id:'board',stage:'storyboard',status:'succeeded',progress:100}];
}
if(process.env.FISSION_UI_PROGRESS==='1') {
  batch.items[0].state='analyzing';
  batch.items[0].tasks=[
    {id:'local-analysis',stage:'analysis',status:'running',progress:30},
    {id:'local-transcript',stage:'transcript',status:'queued',progress:0},
    {id:'local-storyboard',stage:'storyboard',status:'queued',progress:0},
    {id:'local-generate',stage:'generate',variant:1,status:'queued',progress:0},
  ];
}
const entry='/@fs/'+new URL('../artifacts/fission-batch-preview.tsx',import.meta.url).pathname.replace(/^\//,'');
const html=()=> '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module">import RefreshRuntime from "http://localhost:5173/@react-refresh";RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;</script><script type="module" src="http://localhost:5173'+entry+'"></script></html>';
const server=createServer(async(req,res)=>{
  try{
    const url=new URL(req.url!,'http://localhost:5192'),path=url.pathname;
    if(path==='/mobile'){res.setHeader('content-type','text/html;charset=utf-8');res.end('<iframe title="390px mobile verification" src="/frame" style="width:390px;height:844px;border:0"></iframe>');return;}
    if(path==='/'||path==='/frame'){res.setHeader('content-type','text/html;charset=utf-8');res.end(html());return;}
    if(path.endsWith('/cover')||path==='/fixture.png'||path==='/api/v1/assets/fixture/content'){res.setHeader('content-type','image/png');res.end(await readFile(new URL('../artifacts/fission-pipeline-fixture.png',import.meta.url)));return;}
    if(path==='/fixture.mp4'){res.setHeader('content-type','video/mp4');res.end(await readFile(new URL('../artifacts/fission-pipeline-fixture.mp4',import.meta.url)));return;}
    const chunks:Buffer[]=[];for await(const part of req)chunks.push(Buffer.from(part));const raw=Buffer.concat(chunks).toString();const body=raw?JSON.parse(raw):{};
    let data:unknown={};
    if(path==='/api/auth/me')data={id:'fixture-user',email:'fixture@test.invalid',displayName:'测试运营账号',role:'brand_operator',workspaceId:'fixture-workspace'};
    else if(path==='/api/v1/workspaces')data=[];
    else if(path.endsWith('/settings/public'))data={general:{platformName:'龙道智能带货',timezone:'Asia/Shanghai',currency:'CNY',refreshIntervalMinutes:30},dataSources:{productSelectionSource:'doubao_search',thirdPartyEnabled:false},generatedAt:new Date().toISOString()};
    else if(path.startsWith('/api/health'))data={status:'ok',database:'connected',service:'local-ui-fixture'};
    else if(path.endsWith('/selection-context'))data={products:[{selectedId:product,productId:product,externalId:product,title:'真实商品测试水杯',categoryPath:[],allowTitleMatch:true}]};
    else if(path==='/api/v1/video-materials')data={items:[],total:0,includeLegacyCatalogue:false,pageInfo:{hasNextPage:false}};
    else if(path.startsWith('/api/v1/video-materials/')){const id=path.split('/').at(-1)!;const i=sources.indexOf(id);data={id,productId:product,assetId:id,title:batch.items[i]?.source.title,creatorName:'本地测试素材',platform:'抖音',durationSeconds:3,sourceUrl:'http://localhost:5192/fixture.mp4',previewUrl:'http://localhost:5192/fixture.mp4',coverUrl:'http://localhost:5192/fixture.png',metadata:{mediaValidated:true,downloadStatus:'downloaded'}};}
    else if(path.endsWith('/video-config'))data={configId:'platform:video_generation',model:'fixture-model',size:'720x1280',durationSeconds:5,allowedDurations:[5],canEdit:false,connections:[]};
    else if(path.startsWith('/api/v1/fission-pipeline/products/'))data={name:'真实商品测试水杯',facts:['容量500ml'],appearance:'白色圆柱杯身',prohibitedClaims:'',imageAssetIds:['fixture'],revision:'fixture-brief'};
    else if(path==='/api/v1/fission-batches'||path==='/api/v1/fission-batches/'+batch.id)data=batch;
    else if(path.endsWith('/plan'))data={operationId:'local-plan',stage:body.stage,total:3,durationSeconds:5,maxCredits:0,available:null,committed:false,specs:batch.items.flatMap((i:any)=>Array.from({length:body.stage==='generate'?i.count:1},(_,index)=>({itemId:i.id,stage:body.stage,variant:index+1}))),skipped:[]};
    else if(path.endsWith('/commit')){batch.items[0].tasks=[{id:'local-task',stage:'analysis',variant:0,status:'running',progress:35}];batch.items[0].state='analyzing';data=batch;}
    else if(path.includes('/items/')){const item=batch.items.find((i:any)=>i.id===path.split('/').at(-1));Object.assign(item,{revision:item.revision+1,draft:{...item.draft,...body.draft},count:body.count??item.count});batch.planned=batch.items.reduce((n:number,i:any)=>n+i.count,0);data=batch;}
    else if(path.endsWith('/control')){batch.paused=body.action==='pause';data=batch;}
    else if(path.startsWith('/api/v1/generation-tasks/'))data=[];
    else if(path.endsWith('/config'))data={configId:'platform',transcriptionModel:'fixture',speechModel:'fixture',voice:'fixture',connections:[],canEdit:false,platformManaged:true};
    else if(path.endsWith('/speech-status'))data={ready:true,verified:true,voices:[],models:[]};
    res.setHeader('content-type','application/json');res.end(envelope(data));
  }catch(e){res.statusCode=500;res.end(JSON.stringify({error:{message:String(e)}}));}
});
await new Promise<void>(r=>server.listen(5192,'127.0.0.1',r));
console.log('UI fixture: http://localhost:5192/ and http://localhost:5192/mobile');
await new Promise<void>(r=>{process.stdin.once('data',()=>r());setTimeout(r,180000).unref();});
process.stdin.pause();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));console.log('UI fixture closed');
