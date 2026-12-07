import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectionOutputMode, decodeStructuredOutput, validateOutput } from '../apps/server/src/infrastructure/structured-output.ts';
import { fissionAuditContract } from '../apps/server/src/infrastructure/fission-audit-contract.ts';
import { OpenAiCompatibleProvider } from '../apps/server/src/infrastructure/ai-providers/openai-compatible.ts';

const contract = fissionAuditContract({ creativeReview: false, adaptation: false, referenceAdaptation: false, requiredCount: 0, visualAdjustment: false });
const approved = { approved: true, issues: [], warnings: [] };
const input = { workspaceId: 'fixture', taskId: 'fixture', taskType: 'storyboard', provider: 'fixture', model: 'fixture', inputReferences: {},
  parameters: { expectJson: true, structuredOutputVersion: 1, outputContract: contract } };

test('decoder removes only a complete JSON code fence and preserves escaped field contents', () => {
  const value = { line: 'first\nsecond', quote: 'say "hello"', path: 'C:\\new', syntax: '} { ```' };
  for (const text of [JSON.stringify(value), '```json\r\n' + JSON.stringify(value) + '\r\n```']) {
    assert.deepEqual(decodeStructuredOutput(text).parsed, value);
  }
  assert.equal(decodeStructuredOutput('```json\n{}\n```').normalization, 'code-fence');
  for (const text of ['', 'null', 'true', '{"a":', '{"a":1} {"b":2}', '```json\n{}']) {
    assert.equal(decodeStructuredOutput(text).parsed, undefined, text);
  }
});

test('decoder recovers complete explained JSON and trailing commas without rewriting script strings',()=>{
  const value={script:'Keep ,} and ,] and "quoted" text',beats:[{start:0,end:12}]};
  for(const content of ['Here is the script:\n'+JSON.stringify(value),JSON.stringify(value)+'\nDone.','Here is the script:\n```json\n'+JSON.stringify(value)+'\n```\nDone.']){
    const decoded=decodeStructuredOutput(content);
    assert.deepEqual(decoded.parsed,value);assert.equal(decoded.text,content);assert.equal(decoded.normalization,'json-envelope');
  }
  const malformed='{"script":"Keep ,} and ,] and \\"quoted\\" text","beats":[{"start":0,"end":12,},],}';
  const decoded=decodeStructuredOutput(malformed);
  assert.deepEqual(decoded.parsed,value);assert.equal(decoded.text,malformed);assert.equal(decoded.normalization,'trailing-commas');
  for(const content of ['Result: {"a":1} {"b":2}','Result: {"a":{"b":2}','Result: {"a":1} {"b":','{"a":1,,}','Result: [1,2}','Result: ```json\n{}','[,]', '{,}']){
    assert.equal(decodeStructuredOutput(content).parsed,undefined,content);
  }
});

test('provider recovers formatting locally in one call and still enforces contracts and truncation',async()=>{
  const fetch=globalThis.fetch;
  try {
    for(const [content,finish,expected] of [
      ['Here is the result:\n```json\n{"approved":true,"issues":[],"warnings":[],}\n```','stop','succeeded'],
      ['Here is the result:\n{"approved":"true","issues":[],"warnings":[]}','stop','AI_OUTPUT_SCHEMA_INVALID'],
      ['Here is the result:\n{"approved":true,"issues":[],"warnings":[]}','length','AI_OUTPUT_TRUNCATED'],
      ['Result: {"approved":true} Result: {"approved":false}','stop','AI_OUTPUT_JSON_INVALID'],
    ]){
      let calls=0;
      const raw={choices:[{finish_reason:finish,message:{content}}]};
      globalThis.fetch=async()=>{calls++;return new Response(JSON.stringify(raw));};
      const provider=new OpenAiCompatibleProvider({baseUrl:'https://fixture.invalid',apiKey:'private',model:'fixture',maxRetries:3});
      const result=await provider.generate(input);
      assert.equal(calls,1);
      assert.deepEqual(result.rawResponse,raw);
      assert.equal(result.outputReferences?.text,content);
      if(expected==='succeeded'){
        assert.equal(result.status,'succeeded');assert.deepEqual(result.outputReferences?.structured,approved);
        assert.equal(result.metadata?.normalization,'trailing-commas');
      }else {assert.equal(result.status,'failed');assert.equal(result.metadata?.errorCode,expected);}
    }
  }finally{globalThis.fetch=fetch;}
});

test('schema validation reports paths without coercing, defaulting or removing data', () => {
  const value = { approved: 'true', issues: [], extra: 'do not delete' };
  const original = structuredClone(value);
  const issues = validateOutput(value, contract);
  assert.ok(issues.some(issue => issue.path === '/approved'));
  assert.ok(issues.some(issue => issue.path === '/warnings'));
  assert.ok(issues.some(issue => issue.keyword === 'additionalProperties'));
  assert.deepEqual(value, original);
  assert.deepEqual(validateOutput(approved, contract), []);
  assert.deepEqual(validateOutput({ approved: false, issues: ['unsupported price'], warnings: [] }, contract), []);
});

test('connection capability is explicit, exact and defaults to text without probing a provider', () => {
  const policies = JSON.stringify([{ baseUrl: 'https://gateway.invalid/v1', model: 'supported', mode: 'json_schema' }]);
  assert.equal(connectionOutputMode('https://gateway.invalid/v1/', 'supported', policies), 'json_schema');
  assert.equal(connectionOutputMode('https://other.invalid/v1', 'supported', policies), 'text');
  assert.equal(connectionOutputMode('https://gateway.invalid/v1', 'other', policies), 'text');
  assert.throws(() => connectionOutputMode('x', 'y', '{bad'));
  assert.throws(() => connectionOutputMode('x', 'y', JSON.stringify([{ baseUrl: 'x', model: 'y', mode: 'auto' }])));
  assert.throws(() => connectionOutputMode('x', 'y', JSON.stringify([{ baseUrl: 'x', model: 'y', mode: 'text' }, { baseUrl: 'x', model: 'y', mode: 'json_schema' }])));
});

test('provider sends configured response format, validates locally and preserves raw responses', async () => {
  const fetch = globalThis.fetch;
  try {
    for (const mode of ['text', 'json_object', 'json_schema'] as const) {
      let body: any;
      globalThis.fetch = async (_url, init) => {
        body = JSON.parse(String(init?.body));
        return new Response(JSON.stringify({ id: 'saved-request', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(approved) } }] }));
      };
      const provider = new OpenAiCompatibleProvider({ baseUrl: 'https://fixture.invalid', apiKey: 'private', model: 'fixture', maxRetries: 0, structuredOutputMode: mode });
      const result = await provider.generate(input);
      assert.equal(result.status, 'succeeded');
      assert.equal(result.providerRequestId, 'saved-request');
      assert.ok(result.rawResponse);
      if (mode === 'text') assert.equal(body.response_format, undefined);
      else if (mode === 'json_object') assert.deepEqual(body.response_format, { type: 'json_object' });
      else assert.deepEqual(body.response_format, { type: 'json_schema', json_schema: { name: contract.name, strict: true, schema: contract.schema } });
    }
  } finally { globalThis.fetch = fetch; }
});

test('known malformed, truncated and refused responses are classified and never retried by transport', async () => {
  const fetch = globalThis.fetch;
  try {
    for (const [choice, expected] of [
      [{ message: { content: '{"approved":' } }, 'AI_OUTPUT_JSON_INVALID'],
      [{ message: { content: JSON.stringify({ ...approved, approved: 'true' }) } }, 'AI_OUTPUT_SCHEMA_INVALID'],
      [{ finish_reason: 'length', message: { content: JSON.stringify(approved) } }, 'AI_OUTPUT_TRUNCATED'],
      [{ message: { content: '', refusal: 'cannot comply' } }, 'AI_OUTPUT_REFUSED'],
      [{ finish_reason: 'content_filter', message: { content: '' } }, 'AI_OUTPUT_REFUSED'],
    ] as const) {
      let calls = 0;
      globalThis.fetch = async () => { calls++; return new Response(JSON.stringify({ choices: [choice] })); };
      const provider = new OpenAiCompatibleProvider({ baseUrl: 'https://fixture.invalid', apiKey: 'private', model: 'fixture', maxRetries: 3 });
      const result = await provider.generate(input);
      assert.equal(result.status, 'failed');
      assert.equal(result.metadata?.errorCode, expected);
      assert.equal(calls, 1);
      assert.ok(result.rawResponse);
    }
  } finally { globalThis.fetch = fetch; }
});

test('an invalid local contract stops before dispatch instead of becoming a network failure', async () => {
  const fetch = globalThis.fetch;let calls = 0;
  try {
    globalThis.fetch = async () => { calls++; throw new Error('must not dispatch'); };
    const provider = new OpenAiCompatibleProvider({ baseUrl: 'https://fixture.invalid', apiKey: 'private', model: 'fixture' });
    const result = await provider.generate({ ...input, parameters: { ...input.parameters, outputContract: { name: 'broken', version: 1, schema: { type: 'not-a-type' } } } });
    assert.equal(result.metadata?.errorCode, 'AI_OUTPUT_CONTRACT_INVALID');
    assert.equal(result.metadata?.dispatchState, 'not-dispatched');
    assert.equal(calls, 0);
  } finally { globalThis.fetch = fetch; }
});
