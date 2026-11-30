import assert from 'node:assert/strict';
import { createServer, type RequestListener } from 'node:http';
import { test } from 'node:test';
import { observeChatUsage,isChatUsageObservation,safeChatRequestId } from '../apps/server/src/infrastructure/ai-providers/chat-usage-observation.ts';
import { OpenAiCompatibleProvider } from '../apps/server/src/infrastructure/ai-providers/openai-compatible.ts';

const identity={sourceConfigId:'00000000-0000-4000-8000-000000000001',sourceRevision:7,sourceName:'private-source-name',configUpdatedAt:new Date()};

test('token observations retain declared counts, zero and frozen source without price inference',()=>{
  const result=observeChatUsage({prompt_tokens:12,completion_tokens:8,total_tokens:20,prompt_tokens_details:{cached_tokens:10,secret:'private'},completion_tokens_details:{reasoning_tokens:6},cost:'99',api_key:'private'},'received',identity);
  assert.equal(result.availability,'reported');assert.equal(result.promptTokens,12);assert.equal(result.cachedPromptTokens,10);
  assert.equal(result.reasoningCompletionTokens,6);assert.equal(result.sourceConfigId,identity.sourceConfigId);assert.equal(result.sourceRevision,7);
  assert.equal(result.supplierCostVerified,false);assert.equal(isChatUsageObservation(result),true);
  assert.ok(!JSON.stringify(result).includes('private'));assert.ok(!JSON.stringify(result).includes('99'));
  const zero=observeChatUsage({prompt_tokens:0,completion_tokens:0,total_tokens:0},'received');
  assert.equal(zero.availability,'reported');assert.equal(zero.totalTokens,0);assert.equal(zero.sourceConfigId,null);
  assert.equal(observeChatUsage(undefined,'received',{...identity,sourceConfigId:null}).sourceRevision,null);
});

for(const [usage,status] of [
  [undefined,'unavailable'],[null,'unavailable'],[{},'unavailable'],[{cost:'10'},'unavailable'],
  [{total_tokens:500},'partial'],[{prompt_tokens:12,completion_tokens:8},'partial'],
  [{prompt_tokens:12,completion_tokens:8,total_tokens:19},'inconsistent'],
  [{prompt_tokens:12,completion_tokens:8,total_tokens:20,prompt_tokens_details:{cached_tokens:13}},'inconsistent'],
  [{prompt_tokens:12,completion_tokens:8,total_tokens:20,completion_tokens_details:{reasoning_tokens:9}},'inconsistent'],
  [[], 'invalid'],['500','invalid'],[{prompt_tokens:'12'},'invalid'],[{prompt_tokens:-1},'invalid'],
  [{prompt_tokens:1.5},'invalid'],[{prompt_tokens:Infinity},'invalid'],[{prompt_tokens:1_000_000_000_001},'invalid'],
  [{prompt_tokens:null},'invalid'],[{prompt_tokens_details:null},'invalid'],[{completion_tokens_details:[]},'invalid'],
] as const) {
  test('reported token fields distinguish '+status+': '+String(JSON.stringify(usage)),()=>{
    const result=observeChatUsage(usage,'received');assert.equal(result.availability,status);assert.equal(isChatUsageObservation(result),true);
    assert.equal(result.supplierCostVerified,false);
    if(usage&&typeof usage==='object'&&'total_tokens'in usage&&usage.total_tokens===500){assert.equal(result.promptTokens,null);assert.equal(result.completionTokens,null);}
  });
}

test('observation validator rejects additional payloads, fake money verification and fabricated completeness',()=>{
  const partial=observeChatUsage({total_tokens:500},'received');
  const complete=observeChatUsage({prompt_tokens:12,completion_tokens:8,total_tokens:20},'received');
  const inconsistent=observeChatUsage({prompt_tokens:12,completion_tokens:8,total_tokens:19},'received');
  for(const value of [{...partial,apiKey:'secret'},{...partial,supplierCostVerified:true},{...partial,totalTokens:'500'},
    {...partial,availability:'reported'},{...partial,sourceConfigId:'secret'}, {...partial,responseState:'headers-only'},
    {...complete,availability:'partial'},{...complete,availability:'inconsistent'},
    {...inconsistent,availability:'partial'},{...partial,availability:'inconsistent'},
    {...partial,totalTokens:null}])assert.equal(isChatUsageObservation(value),false);
  assert.equal(isChatUsageObservation(observeChatUsage({prompt_tokens:12,completion_tokens:8,total_tokens:20,prompt_tokens_details:null},'received')),true,'invalid raw detail is discarded without losing valid counts');
  for(const state of ['headers-only','not-received'] as const){const result=observeChatUsage({total_tokens:500},state);assert.equal(result.totalTokens,null);assert.equal(result.availability,'unavailable');assert.equal(isChatUsageObservation(result),true);}
});

test('request identifiers are bounded and never copy keys, URLs or arbitrary response objects',()=>{
  assert.equal(safeChatRequestId('chatcmpl-request-123','private-key'),'chatcmpl-request-123');
  for(const value of ['sk-secret-123','prefix-private-key-suffix','https://fixture.invalid/secret','abc','abc123\n','x'.repeat(129),{},null])assert.equal(safeChatRequestId(value,'private-key'),undefined);
});

async function fixture(handler:RequestListener,run:(provider:OpenAiCompatibleProvider)=>Promise<void>,maxRetries=0){
  const server=createServer(handler);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {await run(new OpenAiCompatibleProvider({baseUrl:'http://127.0.0.1:'+(server.address()as{port:number}).port,apiKey:'private-key',model:'fixture',identity,maxRetries}));}
  finally {server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
}
const input={workspaceId:'fixture',taskId:'fixture',taskType:'storyboard',provider:'fixture',model:'fixture',inputReferences:{},parameters:{creativeRequestJournalVersion:1,userPrompt:'private-prompt'}};

for(const mode of ['success','http-error','empty-content','bad-json','invalid-id'] as const){
  test('actual compatible adapter preserves bounded usage and request identity on '+mode,async()=>{
    let posts=0;
    await fixture((req,res)=>{posts++;req.resume();res.setHeader('x-request-id','gateway-request-123');
      if(mode==='http-error')res.statusCode=503;
      if(mode==='bad-json'){res.end('<html>private-key</html>');return;}
      res.end(JSON.stringify({id:mode==='invalid-id'?'prefix-private-key-suffix':'completion-request-123',usage:{prompt_tokens:12,completion_tokens:8,total_tokens:20},
        choices:mode==='empty-content'||mode==='http-error'?[]:[{message:{content:'{"ok":true}'}}]}));
    },async provider=>{
      const result=await provider.generate(input),usage=result.metadata?.usageObservation;
      assert.equal(isChatUsageObservation(usage),true);if(!isChatUsageObservation(usage))throw new Error('missing usage');
      assert.equal(usage.availability,mode==='bad-json'?'unavailable':'reported');
      assert.equal(usage.totalTokens,mode==='bad-json'?null:20);assert.equal(usage.sourceRevision,7);
      assert.equal(result.status,['success','invalid-id'].includes(mode)?'succeeded':'failed');
      assert.equal(result.providerRequestId,['bad-json','invalid-id'].includes(mode)?'gateway-request-123':'completion-request-123');
      assert.equal(result.metadata?.upstreamRequestId,'gateway-request-123','gateway and completion identifiers must remain distinguishable');
      assert.equal(result.costAmountNumber,undefined);assert.equal(result.costCurrency,undefined);
      assert.ok(!JSON.stringify(usage).includes('private'));assert.equal(posts,1,'usage collection never retries a journaled request');
    });
  });
}

test('interrupted response body retains header identity but never claims known token usage',async()=>{
  let posts=0;
  await fixture((req,res)=>{posts++;req.resume();res.writeHead(200,{'x-request-id':'interrupted-request-123','content-type':'application/json','content-length':'10000'});res.write('{"usage":');setTimeout(()=>res.destroy(),20);},async provider=>{
    const result=await provider.generate(input),usage=result.metadata?.usageObservation;
    assert.equal(result.status,'failed');assert.equal(result.providerRequestId,'interrupted-request-123');
    assert.equal(isChatUsageObservation(usage),true);if(!isChatUsageObservation(usage))throw new Error('missing usage');
    assert.equal(usage.responseState,'headers-only');assert.equal(usage.availability,'unavailable');assert.equal(usage.totalTokens,null);assert.equal(posts,1);
  });
});

test('transport loss records missing usage without inventing a supplier request',async t=>{
  t.mock.method(globalThis,'fetch',async()=>{throw new TypeError('fixture disconnected');});
  const result=await new OpenAiCompatibleProvider({baseUrl:'http://127.0.0.1:1',apiKey:'private-key',model:'fixture',maxRetries:0}).generate(input);
  const usage=result.metadata?.usageObservation;assert.equal(isChatUsageObservation(usage),true);if(!isChatUsageObservation(usage))throw new Error('missing usage');
  assert.equal(usage.responseState,'not-received');assert.equal(usage.totalTokens,null);assert.equal(result.providerRequestId,undefined);
});

test('legacy transport retry reports only the final attempt, never fabricates earlier token use',async()=>{
  let posts=0;
  await fixture((req,res)=>{posts++;req.resume();res.statusCode=posts===1?503:200;
    res.end(JSON.stringify({id:'legacy-request-'+posts,usage:{prompt_tokens:posts===1?999:12,completion_tokens:8,total_tokens:posts===1?1007:20},choices:[{message:{content:'{"ok":true}'}}]}));
  },async provider=>{
    const result=await provider.generate({...input,taskType:'legacy-custom',parameters:{userPrompt:'fixture'}});
    assert.equal(result.status,'succeeded');assert.equal(posts,2);assert.equal(result.metadata?.attempts,2);
    const usage=result.metadata?.usageObservation;assert.equal(isChatUsageObservation(usage),true);if(!isChatUsageObservation(usage))throw new Error('missing usage');
    assert.equal(usage.totalTokens,20);assert.equal(usage.scope,'final-http-attempt-only');assert.equal(result.costAmountNumber,undefined);
  },1);
});
