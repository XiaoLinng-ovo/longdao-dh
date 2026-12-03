import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { billingTestDatabase } from './billing-test-database.mts';
import { query,withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { withGenerationExecution } from '../apps/server/src/infrastructure/generation-execution.ts';
import { creativeRequestProvider,copyCreativeRequests } from '../apps/server/src/modules/creative-request-journal.ts';
import { generateOriginalPlans } from '../apps/server/src/workers/original-plans.ts';
import { originalProductionExample } from '../apps/server/src/infrastructure/original-production-example.ts';
import { ContentAdaptationError } from '../apps/server/src/infrastructure/original-adaptation.ts';
import { analysisRequestPolicy } from '../apps/server/src/infrastructure/ai-providers/analysis-policy.ts';
import { HttpError } from '../apps/server/src/infrastructure/http.ts';
import { createServer } from 'node:http';
import { OpenAiCompatibleProvider } from '../apps/server/src/infrastructure/ai-providers/openai-compatible.ts';
import { observeChatUsage } from '../apps/server/src/infrastructure/ai-providers/chat-usage-observation.ts';
import type { AiProvider,AiGenerateInput } from '../apps/server/src/infrastructure/ai-providers/types.ts';

test('creative requests preserve paid responses, budgets and unknown execution across recovery',{skip:!process.env.DATABASE_URL,timeout:180000},async t=>{
  const dispose=await billingTestDatabase(),org=randomUUID(),workspace=randomUUID(),other=randomUUID(),user=randomUUID();
  const code=(value:string)=>(error:unknown)=>error instanceof HttpError&&error.code===value;
  const makeTask=async()=>{const id=randomUUID(),token=randomUUID();await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,parameters,execution_token,created_by,input_snapshot) VALUES($1,$2,'storyboard','running',$3,'{\"creativePolicyVersion\":1,\"count\":1}'::jsonb,$4,$5,'{}'::jsonb)",[id,workspace,randomUUID(),token,user]);return {id,token};};
  const input=(id:string,prompt='fixture'):AiGenerateInput=>({taskId:id,workspaceId:workspace,taskType:'storyboard',provider:'fixture',model:'fixture',inputReferences:{},parameters:{userPrompt:prompt}});
  let calls=0;
  const provider:AiProvider={name:'fixture',capabilities:{taskTypes:['storyboard']},generate:async value=>{
    calls++;assert.equal(value.parameters.creativeRequestJournalVersion,1);
    return {status:'succeeded',outputReferences:{structured:{text:'saved response'}},providerRequestId:'request-'+calls,costAmountNumber:.03,costCurrency:'USD',metadata:{usageObservation:observeChatUsage({prompt_tokens:12,completion_tokens:8,total_tokens:20},'received')}};
  }};
  const scoped=(task:{id:string},stage?:'concept'|'script'|'audit',binding='binding',base=provider)=>creativeRequestProvider(base,{workspaceId:workspace,taskId:task.id,binding,variant:()=>1,stage});
  try{
    await query("INSERT INTO organizations(id,name) VALUES($1,'Fixture')",[org]);
    for(const id of [workspace,other])await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')",[id,org]);
    await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Fixture')",[user,user+'@fixture.invalid']);
    await t.test('success replays after execution replacement, canonical ordering does not spend twice',async()=>{
      const task=await makeTask(),wrapped=scoped(task),value=input(task.id);
      const first=await withGenerationExecution(task.token,()=>wrapped.generate(value));assert.equal(first.costAmountNumber,.03);
      task.token=randomUUID();await query('UPDATE generation_tasks SET execution_token=$2 WHERE id=$1',[task.id,task.token]);
      const before=calls;
      const replay=await withGenerationExecution(task.token,()=>wrapped.generate({...value,parameters:{userPrompt:'fixture'}}));
      assert.equal(calls,before);assert.equal(replay.costAmountNumber,undefined);assert.equal(replay.metadata?.creativeRequestReused,true);
      assert.deepEqual(replay.outputReferences,first.outputReferences);
      assert.equal((await query('SELECT cost_amount FROM generation_creative_requests WHERE task_id=$1',[task.id]))!.rows[0].cost_amount,'0.03');
    });
    await t.test('concept/script/audit each enforce their own bounded calls',async()=>{
      const task=await makeTask();
      await withGenerationExecution(task.token,async()=>{
        for(const stage of ['concept','script','audit'] as const){
          const wrapped=scoped(task,stage),limit=stage==='concept'?1:3;
          for(let attempt=1;attempt<=limit;attempt++)await wrapped.generate(input(task.id,stage+'-'+attempt));
          await assert.rejects(()=>wrapped.generate(input(task.id,stage+'-'+(limit+1))),code('CREATIVE_REQUEST_BUDGET_EXHAUSTED'));
        }
      });
      assert.equal((await query('SELECT count(*)::int AS n FROM generation_creative_requests WHERE task_id=$1',[task.id]))!.rows[0].n,7);
    });
    await t.test('two identical adaptation failures produce distinct retry requests and reach the third journaled generation',async()=>{
      const task=await makeTask();let generated=0,validated=0;const attempts:unknown[]=[];
      const candidate={title:'展示',creativeConcept:'展示领口',adaptationNotes:'全新场景',publishCopy:'圆领',shots:[{index:1,durationSeconds:5,visual:'桌面展示圆领',videoPrompt:'桌面展示圆领',voiceover:'圆领条纹',sellingPoint:'圆领',factIds:[1]}]};
      const base:AiProvider={...provider,generate:async request=>{
        generated++;attempts.push(JSON.parse(String(request.parameters.userPrompt)).validationAttempt);
        return {status:'succeeded',outputReferences:{structured:candidate},costAmountNumber:.03,costCurrency:'USD'};
      }};
      const request={...input(task.id),parameters:{productBrief:{name:'毛衣',facts:['圆领'],appearance:'参考图一致',imageAssetIds:[],prohibitedClaims:''},
        creativeMethod:{hookPattern:'细节',pacing:'快剪',demonstration:'领口',conversion:'展示',reusableTechniques:['特写'],avoidCopying:['原话']},durationSeconds:5}};
      Object.assign(candidate, originalProductionExample(candidate.shots, request.parameters.productBrief));
      const result=await withGenerationExecution(task.token,()=>generateOriginalPlans(scoped(task,'script','binding',base),request,1,[],undefined,undefined,async value=>{
        if(validated++<2)throw new ContentAdaptationError('同一个枚举错误');return value as typeof candidate;
      }));
      assert.equal(result.status,'succeeded');assert.equal(generated,3);assert.deepEqual(attempts,[undefined,1,2]);
      const rows=(await query('SELECT request_hash FROM generation_creative_requests WHERE task_id=$1',[task.id]))!.rows;
      assert.equal(rows.length,3);assert.equal(new Set(rows.map(row=>row.request_hash)).size,3);
    });
    await t.test('lost response blocks changed prompts and other creative stages',async()=>{
      const task=await makeTask();let posts=0;
      const broken:AiProvider={...provider,generate:async()=>{posts++;throw new Error('lost response');}};
      await withGenerationExecution(task.token,async()=>{
        await assert.rejects(()=>scoped(task,'script','binding',broken).generate(input(task.id)));
        await assert.rejects(()=>scoped(task).generate(input(task.id,'changed')),code('CREATIVE_EXECUTION_UNKNOWN'));
        await assert.rejects(()=>scoped(task,'audit').generate(input(task.id)),code('CREATIVE_EXECUTION_UNKNOWN'));
      });assert.equal(posts,1);
    });
    await t.test('stale owner cannot save, successor marks unfinished POST unknown',async()=>{
      const task=await makeTask();let posted=0;
      const interrupted:AiProvider={...provider,generate:async()=>{posted++;await query('UPDATE generation_tasks SET execution_token=$2 WHERE id=$1',[task.id,randomUUID()]);return {status:'succeeded'};}};
      await assert.rejects(()=>withGenerationExecution(task.token,()=>scoped(task,'script','binding',interrupted).generate(input(task.id))),code('GENERATION_EXECUTION_REPLACED'));
      const token=(await query('SELECT execution_token FROM generation_tasks WHERE id=$1',[task.id]))!.rows[0].execution_token;
      await assert.rejects(()=>withGenerationExecution(token,()=>scoped(task).generate(input(task.id))),code('CREATIVE_EXECUTION_UNKNOWN'));
      assert.equal(posted,1);assert.equal((await query('SELECT status FROM generation_creative_requests WHERE task_id=$1',[task.id]))!.rows[0].status,'unknown-execution');
    });
    await t.test('configuration changes, cross-workspace and invalid policy are blocked',async()=>{
      const task=await makeTask();await withGenerationExecution(task.token,async()=>{
        await scoped(task).generate(input(task.id));
        await assert.rejects(()=>scoped(task,'script','new-config').generate(input(task.id)),code('CREATIVE_REQUEST_BINDING_CHANGED'));
        await assert.rejects(()=>scoped(task).generate({...input(task.id),workspaceId:other}),code('CREATIVE_REQUEST_SCOPE_CHANGED'));
        await query("UPDATE generation_tasks SET parameters='{}'::jsonb WHERE id=$1",[task.id]);
        await assert.rejects(()=>scoped(task).generate(input(task.id)),code('CREATIVE_REQUEST_POLICY_INVALID'));
      });
    });
    await t.test('confirmed retry inherits responses and limits without duplicating cost',async()=>{
      const from=await makeTask(),to=await makeTask();
      await withGenerationExecution(from.token,()=>scoped(from,'concept').generate(input(from.id)));
      await query("UPDATE generation_tasks SET status='failed' WHERE id=$1",[from.id]);await query("UPDATE generation_tasks SET status='queued' WHERE id=$1",[to.id]);
      await withTransaction(client=>copyCreativeRequests(client,workspace,from.id,to.id));
      await query("UPDATE generation_tasks SET status='running' WHERE id=$1",[to.id]);
      const before=calls,replay=await withGenerationExecution(to.token,()=>scoped(to,'concept').generate(input(to.id)));
      assert.equal(calls,before);assert.equal(replay.costAmountNumber,undefined);
      const row=(await query('SELECT cost_amount,source_request_id,result FROM generation_creative_requests WHERE task_id=$1',[to.id]))!.rows[0];assert.equal(row.cost_amount,null);assert.ok(row.source_request_id);assert.equal(row.result.costAmountNumber,undefined);
      assert.equal(row.result.metadata.usageObservation.totalTokens,20,'inherited observations remain evidence of the original call, not new use');
      await assert.rejects(()=>withGenerationExecution(to.token,()=>scoped(to,'concept').generate(input(to.id,'different'))),code('CREATIVE_REQUEST_BUDGET_EXHAUSTED'));
    });
    await t.test('actual compatible HTTP receipts retain usage and block ambiguous 503 or empty responses',async()=>{
      for(const mode of ['success','http503','empty']) {
        let posts=0;
        const server=createServer((req,res)=>{posts++;req.resume();res.statusCode=mode==='http503'?503:200;
          res.setHeader('x-request-id','gateway-request-'+mode);
          res.end(JSON.stringify({id:'completion-request-'+mode,usage:{prompt_tokens:12,completion_tokens:8,total_tokens:20},choices:mode==='success'?[{message:{content:'{"ok":true}'}}]:[]}));});
        await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
        try {
          const task=await makeTask(),base=new OpenAiCompatibleProvider({baseUrl:'http://127.0.0.1:'+(server.address()as{port:number}).port,apiKey:'private-key',model:'fixture'}),wrapped=scoped(task,'script','actual-http-binding',base);
          const result=await withGenerationExecution(task.token,()=>wrapped.generate(input(task.id)));
          assert.equal(result.status,mode==='success'?'succeeded':'failed');
          const row=(await query('SELECT status,provider_request_id,cost_amount,cost_currency,result FROM generation_creative_requests WHERE task_id=$1',[task.id]))!.rows[0];
          assert.equal(row.status,mode==='success'?'succeeded':'unknown-execution');
          assert.equal(row.result.metadata.usageObservation.totalTokens,20);assert.equal(row.provider_request_id,'completion-request-'+mode);
          assert.equal(row.cost_amount,null);assert.equal(row.cost_currency,null);
          if(mode==='success')await withGenerationExecution(task.token,()=>wrapped.generate(input(task.id)));
          else {
            await assert.rejects(withGenerationExecution(task.token,()=>wrapped.generate(input(task.id,'different'))),code('CREATIVE_EXECUTION_UNKNOWN'));
            await assert.rejects(withGenerationExecution(task.token,()=>scoped(task,'audit','actual-http-binding',base).generate(input(task.id))),code('CREATIVE_EXECUTION_UNKNOWN'));
          }
          assert.equal(posts,1);
        } finally {server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
      }
    });
    await t.test('transport retries disabled only for journaled creative requests',()=>{
      assert.equal(analysisRequestPolicy('storyboard',{creativeRequestJournalVersion:1})?.maxRetries,0);
      assert.equal(analysisRequestPolicy('storyboard',{}),null);
    });
  }finally{await dispose();}
});
