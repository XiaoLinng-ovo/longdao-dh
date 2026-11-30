import type { PoolClient } from 'pg';
import { query,withTransaction } from '../infrastructure/postgres.js';
import { HttpError } from '../infrastructure/http.js';
import type { Transcript, LearnedCorrection } from '../skills/transcript-proofread/index.js';
import { createHash } from 'node:crypto';
import { generationExecutionToken } from '../infrastructure/generation-execution.js';
import { assertCurrentTaskAccess } from '../infrastructure/task-access-context.js';

export type MemoryProduct = { id: string; title: string; brand?: string | null };
export function correctionCatalogFingerprint(product:MemoryProduct) {
  return createHash('sha256').update(JSON.stringify([product.id,product.title.trim(),product.brand?.trim()??''])).digest('hex');
}
type Rule = { original: string; corrected: string };

const claims = (text: string) => text.match(/\d+(?:[.,]\d+)*|[零〇一二三四五六七八九十百千万亿两点]+(?:元|块|毫升|厘米|毫米|克|斤|倍|个|片|件|天|年|月|日|号)|[不没无未]/g) ?? [];
function editDistance(a: string, b: string) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let last = row[0]; row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const old = row[j]; row[j] = Math.min(row[j] + 1, row[j - 1] + 1, last + Number(a[i - 1] !== b[j - 1])); last = old;
    }
  }
  return row[b.length];
}

// Learn a complete catalog name, never a loose character diff or a model-inferred rewrite.
export function extractConfirmedNameRules(before: Transcript, after: Transcript, product: MemoryProduct | null): Rule[] {
  if (!product || before.segments.length !== after.segments.length) return [];
  const names = [...new Set([product.brand?.trim(), product.title.trim()].filter((name): name is string =>
    Boolean(name && name.length >= 2 && name.length <= 40 && /^[\p{L}\p{N}· -]+$/u.test(name))))];
  const rules = new Map<string, Rule>();
  for (const [index, segment] of before.segments.entries()) {
    const target = after.segments[index];
    if (segment.start !== target.start || segment.end !== target.end || segment.text === target.text ||
      JSON.stringify(claims(segment.text)) !== JSON.stringify(claims(target.text))) continue;
    for (const corrected of names) {
      for (let at = target.text.indexOf(corrected); at >= 0; at = target.text.indexOf(corrected, at + 1)) {
        const prefix = target.text.slice(0, at), suffix = target.text.slice(at + corrected.length);
        if (!segment.text.startsWith(prefix) || !segment.text.endsWith(suffix)) continue;
        const end = segment.text.length - suffix.length;
        const original = segment.text.slice(at, end);
        if (end < at || original === corrected || original.length < 2 || original.length > 40 ||
          !/^[\p{L}\p{N}· -]+$/u.test(original) || Math.abs(original.length - corrected.length) > 2 ||
          editDistance(original, corrected) > Math.min(4, Math.ceil(corrected.length * .6)) ||
          JSON.stringify(claims(original)) !== JSON.stringify(claims(corrected))) continue;
        rules.set(original + '\0' + corrected, { original, corrected });
      }
    }
  }
  return [...rules.values()];
}

export async function recordTranscriptEdits(client: PoolClient, input: {
  workspaceId: string; reviewId: string; before: Transcript; after: Transcript; asr: Transcript; product: MemoryProduct | null;
}) {
  await client.query('INSERT INTO fission_transcript_edit_history(workspace_id,review_id,before_transcript,asr_transcript) VALUES($1,$2,$3::jsonb,$4::jsonb)',
    [input.workspaceId, input.reviewId, JSON.stringify(input.before), JSON.stringify(input.asr)]);
  if (!input.product) return;
  // Serialize learning for the same product across independently confirmed tasks.
  await client.query('SELECT id FROM products WHERE workspace_id=$1 AND id=$2 FOR UPDATE', [input.workspaceId, input.product.id]);
  const previousText = input.before.segments.map(s => s.text).join(' '), confirmedText = input.after.segments.map(s => s.text).join(' ');
  await client.query('UPDATE fission_transcript_correction_memory SET enabled=false WHERE workspace_id=$1 AND product_id=$2 AND enabled=true ' +
    'AND strpos($3,corrected)>0 AND strpos($4,corrected)=0', [input.workspaceId, input.product.id, previousText, confirmedText]);
  const rules = extractConfirmedNameRules(input.before, input.after, input.product);
  for (const rule of rules) {
    await client.query('INSERT INTO fission_transcript_correction_memory(workspace_id,review_id,product_id,original,corrected) VALUES($1,$2,$3,$4,$5)',
      [input.workspaceId, input.reviewId, input.product.id, rule.original, rule.corrected]);
  }
}

export async function loadLearnedCorrections(workspaceId: string, product: MemoryProduct | null): Promise<LearnedCorrection[]> {
  if (!product) return [];
  const result = await query<{ id: string; original: string; corrected: string }>(
    'SELECT min(m.id::text) AS id,m.original,min(m.corrected) AS corrected FROM fission_transcript_correction_memory m ' +
    'WHERE m.workspace_id=$1 AND m.product_id=$2 GROUP BY m.original ' +
    'HAVING bool_and(m.enabled) AND count(DISTINCT m.corrected)=1 ORDER BY m.original LIMIT 200', [workspaceId, product.id]);
  const names = new Set([product.brand?.trim(), product.title.trim()]);
  const automatic=await query<{id:string;original:string;corrected:string}>(
    "SELECT min(m.id::text) AS id,m.original,min(m.corrected) AS corrected FROM reference_name_observations m WHERE m.workspace_id=$1 AND m.product_id=$2 AND m.catalog_fingerprint=$3 AND m.expires_at>now() AND NOT EXISTS(SELECT 1 FROM fission_transcript_correction_memory h WHERE h.workspace_id=m.workspace_id AND h.product_id=m.product_id AND h.original=m.original AND (NOT h.enabled OR h.corrected<>m.corrected)) GROUP BY m.original HAVING bool_and(m.enabled) AND count(DISTINCT m.source_fingerprint)>=2 AND count(DISTINCT m.corrected)=1 ORDER BY m.original LIMIT 100",
    [workspaceId,product.id,correctionCatalogFingerprint(product)]);
  const combined=[...(result?.rows??[]),...(automatic?.rows??[])];
  // Conflicting human and automatic rules disable automatic adoption; no last-write-wins guessing.
  return combined.filter(rule=>names.has(rule.corrected)&&new Set(combined.filter(other=>other.original===rule.original).map(other=>other.corrected)).size===1)
    .filter((rule,index,all)=>all.findIndex(other=>other.original===rule.original)===index).map(rule=>({...rule,productId:product.id}));
}

export async function rememberAcousticNames(input:{workspaceId:string;taskId:string;product:MemoryProduct|null;source:Buffer;
  before:Transcript;after:Transcript;repairs:Record<string,unknown>[];issues:{index:number;kind:string}[]}) {
  if(!input.product||!generationExecutionToken())return;
  const memoryProduct=input.product;
  await assertCurrentTaskAccess();
  const supported=new Set(input.repairs.filter(repair=>repair.eligible===true&&repair.highConfidence===true&&repair.tokensPreserved===true&&
      input.after.segments[Number(repair.index)]?.text===repair.candidate)
    .map(repair=>Number(repair.index)).filter(index=>!input.issues.some(issue=>issue.index===index&&issue.kind==='recognition')));
  const before={...input.before,segments:input.before.segments.map((segment,index)=>supported.has(index)?segment:input.after.segments[index])};
  const rules=extractConfirmedNameRules(before,input.after,input.product);
  if(!rules.length)return;
  await withTransaction(async client=>{
  await assertCurrentTaskAccess();
  const token=generationExecutionToken();
  if(!(await client.query("SELECT 1 FROM generation_tasks WHERE id=$1 AND workspace_id=$2 AND status='running' AND execution_token=$3 FOR UPDATE",[input.taskId,input.workspaceId,token])).rowCount)
    throw new HttpError(409,'GENERATION_EXECUTION_REPLACED');
  const product=(await client.query("SELECT p.id,p.title,COALESCE(NULLIF(trim(p.metadata->>'brand'),''),NULLIF(trim(p.metadata->'rawCollection'->>'brand'),''),b.name) AS brand FROM products p LEFT JOIN brands b ON b.id=p.brand_id WHERE p.id=$1 AND p.workspace_id=$2 FOR SHARE OF p",[memoryProduct.id,input.workspaceId])).rows[0];
  if(!product||correctionCatalogFingerprint(product)!==correctionCatalogFingerprint(input.product!))throw new HttpError(409,'REFERENCE_MEMORY_CATALOG_CHANGED');
  for(const rule of rules)await client.query(
    "INSERT INTO reference_name_observations(workspace_id,product_id,task_id,catalog_fingerprint,source_fingerprint,original,corrected,evidence) SELECT $1,$2,$3,$4,$5,$6,$7,$8::jsonb FROM generation_tasks t JOIN products p ON p.id=$2 AND p.workspace_id=$1 WHERE t.id=$3 AND t.workspace_id=$1 AND t.status='running' AND t.execution_token=$9 ON CONFLICT DO NOTHING",
    [input.workspaceId,memoryProduct.id,input.taskId,correctionCatalogFingerprint(memoryProduct),createHash('sha256').update(input.source).digest('hex'),rule.original,rule.corrected,
      JSON.stringify({policyVersion:1,basis:'local-acoustic+catalog+semantic',repairChunks:input.repairs.filter(repair=>supported.has(Number(repair.index))).map(repair=>repair.chunkId)}),generationExecutionToken()]);
  });
}
