import { originalPrompt, validateOriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
import { adaptationDimensions, adaptationSubject } from '../apps/server/src/infrastructure/reference-adaptation-plan.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { billingTestDatabase } from './billing-test-database.mts';
import { query,withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { withGenerationExecution } from '../apps/server/src/infrastructure/generation-execution.ts';
import { creativeRequestProvider,copyCreativeRequests } from '../apps/server/src/modules/creative-request-journal.ts';
import { acknowledgeCreativeRecovery, assertCreativeRetryAllowed } from '../apps/server/src/modules/creative-request-recovery.ts';
import { generateOriginalPlans } from '../apps/server/src/workers/original-plans.ts';
import { originalProductionExample } from '../apps/server/src/infrastructure/original-production-example.ts';
import { ContentAdaptationError } from '../apps/server/src/infrastructure/original-adaptation.ts';
import { analysisRequestPolicy } from '../apps/server/src/infrastructure/ai-providers/analysis-policy.ts';
import { HttpError } from '../apps/server/src/infrastructure/http.ts';
import { createServer } from 'node:http';
import { OpenAiCompatibleProvider } from '../apps/server/src/infrastructure/ai-providers/openai-compatible.ts';
import { observeChatUsage } from '../apps/server/src/infrastructure/ai-providers/chat-usage-observation.ts';
import { auditFissionFacts, fissionImageEvidence } from '../apps/server/src/infrastructure/fission-facts.ts';
import { creativeAuditDimensions } from '../apps/server/src/infrastructure/fission-audit-contract.ts';
import { expressionPlanFields } from '../apps/server/src/infrastructure/copywriting-policy.ts';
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
    await t.test('efficient tasks reserve audit recovery per script candidate without expanding script retries',async()=>{
      const task=await makeTask();
      await query("UPDATE generation_tasks SET parameters=parameters||'{\"creativeEfficiencyVersion\":1,\"structuredOutputVersion\":1,\"evidenceReferenceVersion\":1}'::jsonb WHERE id=$1",[task.id]);
      await withGenerationExecution(task.token,async()=>{
        const wrapped=scoped(task,'audit');
        for(let attempt=1;attempt<=9;attempt++)await wrapped.generate(input(task.id,'audit-efficient-'+attempt));
        await assert.rejects(()=>wrapped.generate(input(task.id,'audit-efficient-10')),code('CREATIVE_REQUEST_BUDGET_EXHAUSTED'));
      });
      assert.equal((await query('SELECT count(*)::int AS n FROM generation_creative_requests WHERE task_id=$1',[task.id]))!.rows[0].n,9);
    });
    await t.test('draft-first receipts allow one integration, one script and zero audit requests',async()=>{
      const task=await makeTask();
      await query("UPDATE generation_tasks SET parameters=parameters||'{\"draftFirstVersion\":1}'::jsonb WHERE id=$1",[task.id]);
      const before=calls;
      await withGenerationExecution(task.token,async()=>{
        for(const stage of ['concept','script'] as const) {
          const wrapped=scoped(task,stage);
          const first=await wrapped.generate(input(task.id,stage));
          const replay=await wrapped.generate(input(task.id,stage));
          assert.deepEqual(first.outputReferences,replay.outputReferences);
          await assert.rejects(()=>wrapped.generate(input(task.id,stage+'-rewrite')),code('CREATIVE_REQUEST_BUDGET_EXHAUSTED'));
        }
        await assert.rejects(()=>scoped(task,'audit').generate(input(task.id,'audit')),code('CREATIVE_REQUEST_BUDGET_EXHAUSTED'));
      });
      assert.equal(calls-before,2);
    });
    await t.test('audit format recovery reuses paid receipts without generating another script or increasing the journal budget',async()=>{
      const task=await makeTask();let dispatched=0;
      const base:AiProvider={...provider,generate:async()=>{
        dispatched++;
        return dispatched===1 ? {status:'failed',metadata:{errorCode:'AI_OUTPUT_SCHEMA_INVALID',outputIssues:[{path:'/warnings',keyword:'required',message:'missing'}]},
          outputReferences:{structured:{approved:true,issues:[]}},costAmountNumber:.03,costCurrency:'USD'}
          : {status:'succeeded',outputReferences:{structured:{approved:true,issues:[],warnings:[]}},costAmountNumber:.03,costCurrency:'USD'};
      }};
      const plan={title:'fixture',shots:[{voiceover:'first\nsecond',visual:'show product',videoPrompt:'show product'}]} as any;
      const brief={name:'fixture',facts:['cotton'],appearance:'as pictured',imageAssetIds:[],prohibitedClaims:''};
      const evidence=fissionImageEvidence([{bytes:Buffer.from('offline image'),mimeType:'image/jpeg'}]);
      const run=()=>auditFissionFacts(scoped(task,'audit','audit-format-v1',base),input(task.id),brief,plan,[],evidence,{structuredOutputVersion:1});
      await withGenerationExecution(task.token,run);
      assert.equal(dispatched,2);
      await withGenerationExecution(task.token,run);
      assert.equal(dispatched,2,'replaying malformed and corrected receipts must not send any new POST');
      const rows=(await query('SELECT stage,status,request_hash,cost_amount FROM generation_creative_requests WHERE task_id=$1 ORDER BY started_at',[task.id]))!.rows;
      assert.equal(rows.length,2);assert.ok(rows.every(row=>row.stage==='audit'));
      assert.deepEqual(rows.map(row=>row.status),['failed','succeeded']);
      assert.equal(new Set(rows.map(row=>row.request_hash)).size,2);
      assert.ok(rows.every(row=>row.cost_amount==='0.03'));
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
    await t.test('reference adaptation shares one concept and three script/audit request budgets with replay',async()=>{
      const task=await makeTask();
      const brief={name:'上衣',facts:['圆领'],appearance:'参考图一致',imageAssetIds:[],prohibitedClaims:''};
      const params={referenceAdaptationVersion:1,creativePolicyVersion:1,directorPlanVersion:1,productBrief:brief,durationSeconds:5,videoGenerationModel:'seedance-2.0',
        creativeMethod:{hookPattern:'揭示',pacing:'递进',demonstration:'领口',conversion:'整体',reusableTechniques:['局部整体'],avoidCopying:['原人物']},sourceEvidence:{shotMatches:[{visual:'先局部后整体'}]}};
      const candidate=JSON.parse(originalPrompt('storyboard',params).userPrompt).requiredOutput;
      delete candidate.adaptation;
      candidate.timelineTrace=candidate.storyTimeline.beats.map((b:any)=>({beatId:b.id,mechanismIds:['m1'],audienceChange:'看见整体',audioVisualRelation:'口播提示与画面揭示配合'}));
      const concept={mechanisms:[{id:'m1',function:'揭示',relationship:'局部到整体',interpretation:'可能吸引注意',evidence:[{observationId:'shot-1',quote:'先局部后整体'}]}],
        concepts:['结构','对照','视角'].map(angle=>({angle,hook:'局部',demonstration:'当前圆领',payoff:'整体',factIds:[1],whyItFitsProduct:'展示圆领',mappings:[{mechanismId:'m1',decision:'replace',reason:'目标商品不同',productFactIds:[1],expression:'展示目标领口'}]})),selectedIndex:0,selectionReason:'结构关系最适合'};
      let requests=0;
      const base:AiProvider={...provider,generate:async request=>{requests++;return {status:'succeeded',outputReferences:{structured:request.taskType==='creative-screening'?concept:request.taskType==='fixture-audit'?{approved:true}:{...candidate,title:'稿'+(JSON.parse(String(request.parameters.userPrompt)).validationAttempt??0)}}};}};
      const wrapped=scoped(task,undefined,'reference-adaptation-v1',base),audit=scoped(task,'audit','reference-adaptation-v1',base);
      const run=()=>generateOriginalPlans(wrapped,{...input(task.id),parameters:params},1,[],undefined,undefined,async value=>{
        const plan=validateOriginalPlan(value,brief);
        await audit.generate({...input(task.id),taskType:'fixture-audit',parameters:{plan}});
        return {...plan,referenceAdaptation:{...plan.referenceAdaptation!,review:{subject:adaptationSubject(plan),checks:adaptationDimensions.map(dimension=>({dimension,passed:dimension!=='progression',reason:'可加强揭示',evidence:[plan.shots[0].voiceover]}))}}};
      });
      await withGenerationExecution(task.token,run);
      assert.equal(requests,7,'one concept plus three bounded script/audit pairs');
      await withGenerationExecution(task.token,run);
      assert.equal(requests,7,'same paid responses and quality repairs are replayed without new POSTs');
      const rows=(await query('SELECT stage,count(*)::int AS n FROM generation_creative_requests WHERE task_id=$1 GROUP BY stage',[task.id]))!.rows;
      assert.deepEqual(Object.fromEntries(rows.map(r=>[r.stage,r.n])),{concept:1,script:3,audit:3});
    });
    await t.test('copywriting and audit-format recovery share persisted budgets and replay without extra spend',async()=>{
      const task=await makeTask();
      const params={creativePolicyVersion:1,directorPlanVersion:1,structuredOutputVersion:1,generationContractVersion:1,evidenceReferenceVersion:1,copywritingPolicyVersion:1,
        productBrief:{name:'杯子',facts:['500ml'],appearance:'参考图一致',imageAssetIds:[],prohibitedClaims:''},durationSeconds:5,
        creativeMethod:{hookPattern:'观察',pacing:'自然',demonstration:'杯身',conversion:'展示',reusableTechniques:['特写'],avoidCopying:['原话']}};
      await query('UPDATE generation_tasks SET parameters=$2::jsonb WHERE id=$1',[task.id,JSON.stringify({...params,count:1})]);
      const example=JSON.parse(originalPrompt('storyboard',params).userPrompt).requiredOutput;
      const normalized=validateOriginalPlan(example,params.productBrief);
      example.creativeBible=normalized.creativeBible;example.storyTimeline=normalized.storyTimeline;
      const project=(value:any,schema:any):any=>{
        if(schema.anyOf&&value===undefined)return null;
        if(schema.type==='object')return Object.fromEntries(Object.entries(schema.properties).map(([key,child])=>[key,project(value[key],child)]));
        if(schema.type==='array')return value.map((item:any)=>project(item,schema.items));
        return value;
      };
      let posts=0,audits=0;
      const base:AiProvider={...provider,generate:async request=>{
        posts++;
        const data=JSON.parse(String(request.parameters.userPrompt)),schema=(request.parameters.outputContract as any).schema;
        let value:any;
        if(request.taskType==='creative-screening')value={concepts:[0,1,2].map(i=>({angle:'角度'+i,hook:'开场'+i,demonstration:'展示杯子',payoff:'整体',factIds:[1],
          expressionPlan:Object.fromEntries(expressionPlanFields.map(key=>[key,'基于画面的具体观察'])),scores:{hook:4,evidence:4,naturalness:4,feasibility:4,distinctness:4}}))};
        else if(data.purpose==='fission-fact-audit'){
          if(++audits===1)return{status:'succeeded',outputReferences:{structured:{approved:true,issues:[]}},costAmountNumber:.03,costCurrency:'USD'};
          const entry=data.evidenceCatalog.entries.find((item:any)=>item.field==='voiceover');
          value={approved:true,issues:[],warnings:[],contentReview:{requiredFit:true,actionFeasible:true,narrativeComplete:true,readable:true,planConsistent:true},
            creativeReview:Object.fromEntries(creativeAuditDimensions.map(key=>[key,{passed:key!=='spokenNaturalness',reason:'第1镜头泛泛赞美，改为有依据的具体观察',evidence:[entry.id]}]))};
        } else value={...example,title:'稿'+(data.validationAttempt??0)};
        return{status:'succeeded',outputReferences:{structured:project(value,schema)},costAmountNumber:.03,costCurrency:'USD'};
      }};
      const creator=scoped(task,undefined,'copywriting-v1',base),auditor=scoped(task,'audit','copywriting-v1',base);
      const evidence=fissionImageEvidence([{bytes:Buffer.from('offline image'),mimeType:'image/jpeg'}]);
      const run=()=>generateOriginalPlans(creator,{...input(task.id),parameters:params},1,[],undefined,undefined,async value=>
        auditFissionFacts(auditor,input(task.id),params.productBrief,value as any,[],evidence,{creativeReview:true,structuredOutputVersion:1,evidenceReferenceVersion:1,copywritingPolicyVersion:1}));
      const first=await withGenerationExecution(task.token,run);
      assert.equal(first.status,'succeeded');assert.equal(posts,7);
      const replay=await withGenerationExecution(task.token,run);
      assert.equal(replay.status,'succeeded');assert.equal(posts,7,'all receipts replay, including malformed audit and retained best draft');
      assert.deepEqual(replay.outputReferences,first.outputReferences);
      const rows=(await query('SELECT stage,count(*)::int AS n,sum(cost_amount)::text AS cost FROM generation_creative_requests WHERE task_id=$1 GROUP BY stage',[task.id]))!.rows;
      assert.deepEqual(Object.fromEntries(rows.map(row=>[row.stage,row.n])),{concept:1,script:3,audit:3});
      assert.ok(rows.every(row=>Number(row.cost)===row.n*.03));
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
    await t.test('explicit recovery preserves unknown receipt, blocks stale consent and replays the new result',async()=>{
      const task=await makeTask();
      const broken:AiProvider={...provider,generate:async()=>({status:'failed',metadata:{errorCode:'AI_PROVIDER_TIMEOUT'}})};
      await withGenerationExecution(task.token,()=>scoped(task,'concept','binding',broken).generate(input(task.id)));
      const receipt=(await query('SELECT id FROM generation_creative_requests WHERE task_id=$1',[task.id]))!.rows[0].id;
      await assert.rejects(()=>withTransaction(c=>acknowledgeCreativeRecovery(c,workspace,task.id,user,[receipt])),code('CREATIVE_RECOVERY_NOT_FAILED'));
      await query("UPDATE generation_tasks SET status='failed' WHERE id=$1",[task.id]);
      await assert.rejects(()=>withTransaction(c=>assertCreativeRetryAllowed(c,workspace,task.id)),code('CREATIVE_RECOVERY_CONFIRMATION_REQUIRED'));
      await assert.rejects(()=>withTransaction(c=>acknowledgeCreativeRecovery(c,other,task.id,user,[receipt])),code('TASK_NOT_FOUND'));
      await assert.rejects(()=>withTransaction(c=>acknowledgeCreativeRecovery(c,workspace,task.id,user,[randomUUID()])),code('CREATIVE_RECOVERY_CHANGED'));
      await withTransaction(c=>acknowledgeCreativeRecovery(c,workspace,task.id,user,[receipt]));
      await withTransaction(c=>assertCreativeRetryAllowed(c,workspace,task.id));
      const clone=await makeTask();
      await query("UPDATE generation_tasks SET status='queued' WHERE id=$1",[clone.id]);
      await withTransaction(c=>copyCreativeRequests(c,workspace,task.id,clone.id));
      await withTransaction(c=>assertCreativeRetryAllowed(c,workspace,clone.id));
      await query("UPDATE generation_tasks SET status='running' WHERE id=ANY($1::uuid[])",[[task.id,clone.id]]);
      const before=calls;
      await withGenerationExecution(task.token,()=>scoped(task,'concept').generate(input(task.id)));
      await withGenerationExecution(task.token,()=>scoped(task,'concept').generate(input(task.id)));
      assert.equal(calls,before+1);
      const rows=(await query('SELECT status FROM generation_creative_requests WHERE task_id=$1 ORDER BY started_at',[task.id]))!.rows;
      assert.deepEqual(rows.map(row=>row.status),['unknown-execution','succeeded']);
      await withGenerationExecution(clone.token,()=>scoped(clone,'concept').generate(input(clone.id)));
      assert.equal(calls,before+2);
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
    await t.test('evidence-ID audit receipts replay across explicitly copied retry lineage without another POST',async()=>{
      const from=await makeTask(),to=await makeTask();let posts=0;
      const plan={title:'fixture',shots:[{voiceover:'first\nsecond',visual:'show product',videoPrompt:'show product'}]} as any;
      const brief={name:'fixture',facts:['cotton'],appearance:'as pictured',imageAssetIds:[],prohibitedClaims:''};
      const evidence=fissionImageEvidence([{bytes:Buffer.from('offline'),mimeType:'image/jpeg'}]);
      const base:AiProvider={...provider,generate:async value=>{
        posts++;
        const data=JSON.parse(String(value.parameters.userPrompt));
        const id=data.evidenceCatalog.entries.find((entry:any)=>entry.field==='voiceover').id;
        return {status:'succeeded',costAmountNumber:.03,costCurrency:'USD',outputReferences:{structured:{approved:true,issues:[],warnings:[],
          creativeReview:Object.fromEntries(creativeAuditDimensions.map(key=>[key,{passed:true,reason:'grounded',evidence:[id]}]))}}};
      }};
      const run=(task:{id:string;token:string})=>withGenerationExecution(task.token,()=>auditFissionFacts(scoped(task,'audit','evidence-id-binding',base),input(task.id),brief,plan,[],evidence,
        {structuredOutputVersion:1,evidenceReferenceVersion:1,evidenceScope:from.id,creativeReview:true}));
      await run(from);
      await query("UPDATE generation_tasks SET status='failed' WHERE id=$1",[from.id]);
      await query("UPDATE generation_tasks SET status='queued' WHERE id=$1",[to.id]);
      await withTransaction(client=>copyCreativeRequests(client,workspace,from.id,to.id));
      await query("UPDATE generation_tasks SET status='running' WHERE id=$1",[to.id]);
      const result=await run(to);
      assert.equal(posts,1);assert.deepEqual(result.shots,plan.shots);
      assert.equal((await query('SELECT cost_amount FROM generation_creative_requests WHERE task_id=$1',[to.id]))!.rows[0].cost_amount,null);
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
      assert.equal(analysisRequestPolicy('creative-screening',{creativeRequestJournalVersion:1})?.timeoutMs,300000);
      assert.equal(analysisRequestPolicy('storyboard',{creativeEfficiencyVersion:1})?.timeoutMs,600000);
      assert.equal(analysisRequestPolicy('storyboard',{}),null);
    });
  }finally{await dispose();}
});
