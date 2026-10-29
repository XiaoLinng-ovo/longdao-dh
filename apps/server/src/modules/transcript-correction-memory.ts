import type { PoolClient } from 'pg';
import { query } from '../infrastructure/postgres.js';
import type { Transcript, LearnedCorrection } from '../skills/transcript-proofread/index.js';

export type MemoryProduct = { id: string; title: string; brand?: string | null };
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
  return (result?.rows ?? []).filter(rule => names.has(rule.corrected)).map(rule => ({ ...rule, productId: product.id }));
}
