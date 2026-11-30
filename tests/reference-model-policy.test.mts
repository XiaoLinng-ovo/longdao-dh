import assert from 'node:assert/strict';
import {test} from 'node:test';
import {OpenAiCompatibleProvider} from '../apps/server/src/infrastructure/ai-providers/openai-compatible.ts';
import {analysisRequestPolicy} from '../apps/server/src/infrastructure/ai-providers/analysis-policy.ts';

test('journal controlled visual and narrative calls never retry inside the HTTP adapter',async t=>{
  let calls=0;
  t.mock.method(globalThis,'fetch',async()=>{calls++;return new Response('{}',{status:503});});
  const provider=new OpenAiCompatibleProvider({baseUrl:'https://offline.invalid',apiKey:'fixture',model:'fixture',maxRetries:3});
  const input={workspaceId:'fixture',taskId:'fixture',taskType:'frame-analysis',provider:'fixture',model:'fixture',inputReferences:{},parameters:{systemPrompt:'fixture',userPrompt:'fixture',referenceModelRequestJournalVersion:1}};
  const result=await provider.generate(input);assert.equal(result.status,'failed');assert.equal(calls,1,'provider maxRetries must not override journal policy even without workflowVersion');
  assert.deepEqual(analysisRequestPolicy('frame-analysis',input.parameters),{timeoutMs:180000,maxRetries:0});
});
