import {createServer} from 'vite';
import {resolve} from 'node:path';
const root=resolve('.').split(String.fromCharCode(92)).join('/');
let server;
const handler=async(req,res,next)=>{
  if(req.url==='/__qa/shot-retry'){
    const html='<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body class="app" style="display:block;overflow:auto;height:auto"><main id="root" style="padding:16px"></main><script type="module" src="/@fs/'+root+'/tests/fixtures/shot-retry.tsx"></script></body></html>';
    res.setHeader('Content-Type','text/html');res.end(await server.transformIndexHtml(req.url,html));return;
  }
  if(req.url?.includes('/api/v1/generation-tasks/retry-fixture/retry-plan')){
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify({data:{operationId:'mock-confirmation',reusableShots:1,regenerateShots:1,resumeShots:0,downloadShots:0,newShots:0,legacySnapshot:false,shots:[{variantIndex:1,shotIndex:1,providerJobId:'old-first',action:'reuse'},{variantIndex:1,shotIndex:2,providerJobId:'old-second',action:'regenerate',reason:'上游执行凭证未激活'}]},error:null}));return;
  }
  if(req.url?.startsWith('/api/')){res.statusCode=403;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({error:{message:'QA fixture blocks all generation submissions'}}));return;}
  next();
};
server=await createServer({root:'apps/web',define:{'import.meta.env.VITE_API_BASE_URL':JSON.stringify('same-origin')},plugins:[{name:'mock-retry-qa',configureServer(s){s.middlewares.use(handler);}}],server:{host:'127.0.0.1',port:5285,strictPort:true,fs:{allow:[root]}}});
await server.listen();console.log('Mock-only QA http://127.0.0.1:5285/__qa/shot-retry');
