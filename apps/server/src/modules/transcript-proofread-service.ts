import { getConfiguredAiProvider } from '../infrastructure/ai-providers/configured-provider.js';
import { resolveDoubaoSearchRuntimeConfig } from './settings/api-credentials.js';
import { proofreadTranscript, type ProofreadInput } from '../skills/transcript-proofread/index.js';
import { lookupTranscriptReferences } from '../skills/transcript-proofread/references.js';
import type { PoolClient } from 'pg';
import { query } from '../infrastructure/postgres.js';
import { loadLearnedCorrections, type MemoryProduct } from './transcript-correction-memory.js';
import { proofreadBinding, restoreProofreadCheckpoint } from '../skills/transcript-proofread/checkpoint.js';

export async function loadTranscriptProofreadContext(workspaceId: string, taskId: string, client?: PoolClient) {
  const execute = client ? client.query.bind(client) : query;
  const result = await execute<{ product: MemoryProduct | null; video: unknown }>(
    'SELECT CASE WHEN p.id IS NOT NULL THEN jsonb_build_object(\'id\',p.id,\'title\',p.title,' +
    '\'brand\',COALESCE(NULLIF(trim(p.metadata->>\'brand\'),\'\'),NULLIF(trim(p.metadata->\'rawCollection\'->>\'brand\'),\'\'),b.name),' +
    '\'categoryPath\',p.category_path,\'tags\',p.metadata->\'tags\') END AS product,' +
    'jsonb_build_object(\'id\',v.id,\'title\',v.title,\'tags\',v.metadata->\'tags\') AS video ' +
    'FROM generation_tasks t JOIN video_materials v ON v.id=t.video_id AND v.workspace_id=t.workspace_id ' +
    'LEFT JOIN products p ON p.id=COALESCE(t.product_id,v.product_id) AND p.workspace_id=t.workspace_id ' +
    'LEFT JOIN brands b ON b.id=p.brand_id WHERE t.id=$1 AND t.workspace_id=$2', [taskId, workspaceId]);
  return result?.rows[0] ?? { product: null, video: null };
}

export async function runTranscriptProofread(input: ProofreadInput, checkpoint?: unknown) {
  const startedAt = Date.now();
  const configured = await getConfiguredAiProvider(input.workspaceId, 'transcript_proofread').catch(() => null);
  const product = input.product as MemoryProduct | null | undefined;
  const learnedCorrections = await loadLearnedCorrections(input.workspaceId, product?.id && typeof product.title === 'string' ? product : null);
  const binding = proofreadBinding(input, configured?.model ?? '', configured?.cacheFingerprint ?? '', learnedCorrections);
  const cached = restoreProofreadCheckpoint(checkpoint, binding, input);
  if (cached) return { ...cached, checkpoint, reused: true, durationMs: Date.now() - startedAt };
  const result = await proofreadTranscript(input, {
    provider: configured?.provider, model: configured?.model,
    learnedCorrections,
    lookup: async value => {
      const config = await resolveDoubaoSearchRuntimeConfig(input.workspaceId);
      return lookupTranscriptReferences(value, { ...config, timeoutMs: Math.min(config.timeoutMs || 15000, 15000) });
    },
  });
  return { ...result, checkpoint: { binding, result }, reused: false, durationMs: Date.now() - startedAt };
}
