import { Ajv, type ErrorObject, type ValidateFunction } from 'ajv';

export type OutputIssue = { path: string; keyword: string; message: string };
export type OutputContract = { name: string; version: 1; schema: Record<string, unknown> };
export type StructuredOutputMode = 'text' | 'json_object' | 'json_schema';
const ajv = new Ajv({ allErrors: true, strict: true, coerceTypes: false, useDefaults: false, removeAdditional: false });
const validators = new Map<string, ValidateFunction>();

export function validateOutput(value: unknown, contract: OutputContract): OutputIssue[] {
  const key = JSON.stringify(contract);
  let validate = validators.get(key);
  if (!validate) {
    validate = ajv.compile(contract.schema);
    validators.set(key, validate);
  }
  if (validate(value)) return [];
  return (validate.errors ?? []).slice(0, 20).map((error: ErrorObject) => ({
    path: error.instancePath + (error.keyword === 'required' ? '/' + String(error.params.missingProperty) : ''),
    keyword: error.keyword, message: error.message ?? 'invalid',
  }));
}

type OutputNormalization = 'none' | 'code-fence' | 'json-envelope' | 'trailing-commas';

// Remove only syntactically redundant commas, never edit quoted script content.
function withoutTrailingCommas(text: string): string {
  let quoted=false,escaped=false,result='';
  for(let index=0;index<text.length;index++){
    const char=text[index];
    if(quoted){
      result+=char;
      if(escaped)escaped=false;
      else if(char==='\\')escaped=true;
      else if(char==='"')quoted=false;
      continue;
    }
    if(char==='"')quoted=true;
    if(char===','){
      let next=index+1;
      while(/\s/.test(text[next]??'')&&next<text.length)next++;
      const previous=result.trimEnd().at(-1)??'';
      if((text[next]===']'||text[next]==='}')&&/[}\]"0-9el]/.test(previous))continue;
    }
    result+=char;
  }
  return result;
}

function readJsonObject(text:string):unknown {
  try {const value:unknown=JSON.parse(text);return value&&typeof value==='object'?value:undefined;}
  catch {return undefined;}
}

// Select exactly one complete outer object/array. Never extract an inner object from a broken document.
function uniqueJsonEnvelope(text:string):string|undefined {
  if((text.match(/```/g)?.length??0)%2)return undefined;
  let start=-1,quoted=false,escaped=false;
  const stack:string[]=[],candidates:string[]=[];
  for(let index=0;index<text.length;index++){
    const char=text[index];
    if(start<0){
      if(char==='}'||char===']')return undefined;
      if(char==='{'||char==='['){start=index;stack.push(char);}
      continue;
    }
    if(quoted){
      if(escaped)escaped=false;
      else if(char==='\\')escaped=true;
      else if(char==='"')quoted=false;
      continue;
    }
    if(char==='"'){quoted=true;continue;}
    if(char==='{'||char==='[')stack.push(char);
    else if(char==='}'||char===']'){
      if(stack.pop()!==(char==='}'?'{':'['))return undefined;
      if(!stack.length){candidates.push(text.slice(start,index+1));start=-1;}
    }
  }
  return start<0&&candidates.length===1?candidates[0]:undefined;
}

export function decodeStructuredOutput(content: string): { parsed?: unknown; text: string; normalization: OutputNormalization } {
  const text = content.trim();
  const fence = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i.exec(text);
  const candidate = fence ? fence[1].trim() : text;
  const parsed=readJsonObject(candidate);
  if(parsed!==undefined)return {parsed,text,normalization:fence?'code-fence':'none'};
  const normalized=withoutTrailingCommas(candidate),repaired=readJsonObject(normalized);
  if(repaired!==undefined)return {parsed:repaired,text,normalization:'trailing-commas'};
  // An unfinished fence or structured document is not an explanatory wrapper.
  if(!/^(?:[\[{]|```)/.test(candidate)){
    const envelope=uniqueJsonEnvelope(candidate);
    if(envelope){
      const extracted=readJsonObject(envelope);
      if(extracted!==undefined)return {parsed:extracted,text,normalization:'json-envelope'};
      const repairedEnvelope=readJsonObject(withoutTrailingCommas(envelope));
      if(repairedEnvelope!==undefined)return {parsed:repairedEnvelope,text,normalization:'trailing-commas'};
    }
  }
  return { text, normalization: fence ? 'code-fence' : 'none' };
}

// Only deployment-owned connection policies can enable protocol features; task prompts cannot.
export function connectionOutputMode(baseUrl: string, model: string, policyJson = process.env.AI_STRUCTURED_OUTPUT_POLICIES): StructuredOutputMode {
  if (!policyJson) return 'text';
  let policies: unknown;
  try { policies = JSON.parse(policyJson); } catch { throw new Error('AI_STRUCTURED_OUTPUT_POLICIES must be a JSON array'); }
  if (!Array.isArray(policies)) throw new Error('AI_STRUCTURED_OUTPUT_POLICIES must be a JSON array');
  const matches = policies.filter(item => item && typeof item === 'object' && item.baseUrl === baseUrl.replace(/\/+$/, '') && item.model === model);
  if (matches.length > 1) throw new Error('Duplicate structured output connection policy');
  const mode = matches[0]?.mode;
  if (mode === undefined) return 'text';
  if (!['text', 'json_object', 'json_schema'].includes(mode)) throw new Error('Invalid structured output connection mode');
  return mode;
}
