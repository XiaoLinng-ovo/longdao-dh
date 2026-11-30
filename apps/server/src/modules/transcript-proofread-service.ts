import { getConfiguredAiProvider } from '../infrastructure/ai-providers/configured-provider.js';
import { resolveDoubaoSearchRuntimeConfig } from './settings/api-credentials.js';
import { proofreadTranscript, type ProofreadInput } from '../skills/transcript-proofread/index.js';
import { lookupTranscriptReferences } from '../skills/transcript-proofread/references.js';
import type { PoolClient } from 'pg';
import { query } from '../infrastructure/postgres.js';
import { loadLearnedCorrections, type MemoryProduct } from './transcript-correction-memory.js';
import { proofreadBinding, restoreProofreadCheckpoint } from '../skills/transcript-proofread/checkpoint.js';
import { openReferenceReviewJournal,referenceReviewFingerprint,isReferenceReviewFatal,type ReferenceReviewPhase } from './reference-review-journal.js';
import { HttpError } from '../infrastructure/http.js';
import type { AiProvider } from '../infrastructure/ai-providers/types.js';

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

export async function runTranscriptProofread(input: ProofreadInput, checkpoint?: unknown,
  execution?:{version:1;sourceBinding:string;phase:ReferenceReviewPhase}) {
  const startedAt = Date.now();
  const configured = await getConfiguredAiProvider(input.workspaceId, 'transcript_proofread').catch(() => null);
  const product = input.product as MemoryProduct | null | undefined;
  const learnedCorrections = await loadLearnedCorrections(input.workspaceId, product?.id && typeof product.title === 'string' ? product : null);
  const binding = proofreadBinding(input, configured?.model ?? '', configured?.cacheFingerprint ?? '', learnedCorrections,execution?.version===1);
  const search=execution?await resolveDoubaoSearchRuntimeConfig(input.workspaceId):undefined;
  const journal=execution?await openReferenceReviewJournal({workspaceId:input.workspaceId,taskId:input.taskId,
    binding:referenceReviewFingerprint({version:1,sourceBinding:execution.sourceBinding,model:configured?.cacheFingerprint??'',
      search:{enabled:search!.enabled,baseUrl:search!.baseUrl,model:search!.model,endpoint:search!.endpoint,credential:referenceReviewFingerprint(search!.apiKey)}})}):undefined;
  const cached = restoreProofreadCheckpoint(checkpoint, binding, input);
  if (cached) return { ...cached, checkpoint, reused: true, durationMs: Date.now() - startedAt };
  const provider:AiProvider|undefined=configured&&journal&&execution?{...configured.provider,name:configured.provider.name,capabilities:configured.provider.capabilities,
    generate:async request=>{
      if(request.taskId!==input.taskId||request.workspaceId!==input.workspaceId||request.taskType!=='transcript-proofread')throw new HttpError(409,'REFERENCE_REVIEW_SCOPE_CHANGED');
      const saved=await journal.execute(execution.phase,'model',binding,()=>configured.provider.generate({...request,parameters:{...request.parameters,referenceReviewRequestJournalVersion:1}}));
      if(!saved.result||!['succeeded','failed'].includes(saved.result.status))throw new HttpError(409,'REFERENCE_REVIEW_RECEIPT_INVALID');
      if(!saved.reused)return saved.result;
      const {costAmountNumber:_cost,costCurrency:_currency,...result}=saved.result;
      return {...result,metadata:{...result.metadata,referenceReviewRequestReused:true}};
    }}:configured?.provider;
  const result = await proofreadTranscript(input, {
    provider, model: configured?.model,
    ...(journal?{now:journal.now,rethrow:isReferenceReviewFatal}:{}),
    learnedCorrections,
    lookup: async value => {
      const config=search??await resolveDoubaoSearchRuntimeConfig(input.workspaceId);
      const operation=()=>lookupTranscriptReferences(value,{...config,timeoutMs:Math.min(config.timeoutMs||15000,15000)},fetch,
        journal?{now:journal.now,strictExecution:true}:undefined);
      if(!journal||!execution||!config.enabled||!config.apiKey||!config.baseUrl||!config.model||!/(?:^|\/)responses(?:\?|$)/i.test(config.endpoint))return operation();
      const saved=await journal.execute(execution.phase,'lookup',binding,operation);
      if(!saved.result||!['verified','not-configured','unsupported','failed','no-evidence'].includes(saved.result.status)||!Array.isArray(saved.result.items)||saved.result.items.length>10)
        throw new HttpError(409,'REFERENCE_REVIEW_RECEIPT_INVALID');
      return saved.result;
    },
  });
  return { ...result, checkpoint: { binding, result }, reused: false, durationMs: Date.now() - startedAt };
}
