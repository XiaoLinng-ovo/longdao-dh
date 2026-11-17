import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { workspaceUser, writerRoles, HttpError, uuidSchema, idParams, audit } from '../infrastructure/http.js';
import { ok } from '../types.js';
import { createGenerationTaskInTransaction, type CreateTask, type GenerationUser } from './generation-task-create.js';
import { createQuote, accountForWorkspace, freeGenerationAccess, requireActive } from './billing/service.js';

import { videoConfig, videoSettings, productBrief, requireFissionBrief, loadFissionProductEvidence } from './fission-original.js';
import { assertOriginalVideoResume } from './original-shot-service.js';
import { recreationBrief } from './recreation-sessions.js';
import { loadTranscriptReview } from './transcript-review-service.js';
import { loadFissionReference } from './fission-reference.js';
import { originalPlanValues, validateOriginalPlan, validateDistinctOriginalPlans } from '../infrastructure/original-plan.js';
import { auditFissionFacts, fissionImageEvidence, factAuditVersion, missingFissionFacts, requiredFactCode, requiredFissionFacts } from '../infrastructure/fission-facts.js';
import { getConfiguredAiProvider } from '../infrastructure/ai-providers/configured-provider.js';
import { taskCapability } from '../infrastructure/ai-providers/platform-config.js';
import { insertOutboxEvent } from '../infrastructure/outbox/index.js';
import { outboxTopics, outboxEventTypes } from '../infrastructure/outbox/events.js';
import { DEFAULT_TASK_MAX_RETRIES, DEFAULT_TASK_TIMEOUT_SECONDS } from './generation-controls.js';
import { isLegacyRejectedVideoSubmission } from '../infrastructure/ai-providers/video-submission.js';
import { registerCreationHistoryRoutes } from './creation-history.js';

type Batch = { id: string; workspace_id: string; created_by: string; paused: boolean; stopped: boolean; selection_key: string; recreation_session_id: string | null; title:string; archived_at:Date|null; deleted_at:Date|null; copied_from_batch_id:string|null };
type Item = { id: string; batch_id: string; workspace_id: string; source_video_id: string; product_id: string | null;
  position: number; variant_count: number; revision: number; draft: Record<string, unknown>; storyboard_confirmation: string | null };
type Task = { id: string; item_id: string; stage: string; variant: number; revision: number; status: string; progress: number;
  error_code: string | null; error_message: string | null; progress_info?: unknown; coverage?: unknown; missing_facts?: string[]; parameters: Record<string, unknown> };
type Spec = { itemId: string; stage: string; variant: number; revision: number; body: CreateTask; retryTaskId?:string; reuseReservation?:boolean; quote?: Awaited<ReturnType<typeof createQuote>> };
type Stage = 'prepare' | 'storyboard' | 'generate' | 'retry' | 'create';
function canonical(value:unknown):string {
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
  if(value&&typeof value==='object')return '{'+Object.entries(value).filter(([,v])=>v!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>JSON.stringify(k)+':'+canonical(v)).join(',')+'}';
  return JSON.stringify(value)??'null';
}
const hash = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex');
const active = (t: Task) => ['queued','running'].includes(t.status);

function sourceProblem(source: { productId: string | null; productStatus: string | null; fileAvailable: boolean } | undefined, recreationSessionId: string | null) {
  if (!source) return '原视频素材不存在或不可访问，请重新选择素材';
  if (!recreationSessionId && !source.productId) return '该素材未关联商品，请返回选品页选择对应商品和关联素材，或改用复刻流程';
  if (!recreationSessionId && source.productStatus !== 'active') return '关联商品已停用或不可访问，请重新选择有效商品和素材';
  if (!source.fileAvailable) return '原视频文件缺失或素材已归档，请返回素材页补充文件或重新选择';
  return '';
}

async function ownBatch(c: PoolClient, user: GenerationUser, id: string, lock = true): Promise<Batch> {
  const r = await c.query<Batch>('SELECT * FROM fission_batches WHERE id=$1 AND workspace_id=$2 AND created_by=$3 AND deleted_at IS NULL' + (lock ? ' FOR UPDATE' : ''), [id,user.workspaceId,user.id]);
  if (!r.rows[0]) throw new HttpError(404,'FISSION_BATCH_NOT_FOUND');
  return r.rows[0];
}
async function itemsOf(c: PoolClient, id: string) {
  return (await c.query<Item>('SELECT * FROM fission_batch_items WHERE batch_id=$1 ORDER BY position', [id])).rows;
}
async function tasksOf(c: PoolClient, id: string) {
  return (await c.query<Task>(`SELECT * FROM (SELECT DISTINCT ON(bt.item_id,bt.stage,bt.variant) g.id,g.status,g.progress,g.provider_result->'metadata'->'progressInfo' AS progress_info,
    g.provider_result->'metadata'->'referenceCoverage' AS coverage,g.provider_result->'metadata'->'missingRequiredFacts' AS missing_facts,g.error_code,g.error_message,g.parameters,bt.item_id,bt.stage,bt.variant,bt.revision,g.created_at
    FROM (SELECT task_id,item_id,stage,variant,revision,workspace_id,batch_id,false AS reused FROM fission_batch_tasks
      UNION ALL SELECT task_id,item_id,stage,variant,revision,workspace_id,batch_id,true AS reused FROM fission_batch_reused_tasks) bt
    JOIN generation_tasks g ON g.id=bt.task_id AND g.workspace_id=bt.workspace_id
    WHERE bt.batch_id=$1 ORDER BY bt.item_id,bt.stage,bt.variant,g.created_at DESC,g.id DESC) current_tasks ORDER BY created_at DESC,id DESC`, [id])).rows;
}
function latest(tasks: Task[], item: Item, stage: string) { return tasks.find(t => t.item_id===item.id && t.stage===stage); }
function currentTask(task: Task, storyboard: Task | undefined) {
  return task.stage!=='generate' || active(task) || !storyboard ||
    typeof task.parameters.storyboardTaskId!=='string' || task.parameters.storyboardTaskId===storyboard.id;
}
async function videoTasksOf(c:PoolClient,batchId:string,itemId:string) {
  return (await c.query<Task>(`SELECT g.id,g.status,g.progress,g.error_code,g.error_message,g.parameters,bt.item_id,bt.stage,bt.variant,bt.revision
    FROM (SELECT task_id,item_id,stage,variant,revision,workspace_id,batch_id FROM fission_batch_tasks
      UNION ALL SELECT task_id,item_id,stage,variant,revision,workspace_id,batch_id FROM fission_batch_reused_tasks) bt
    JOIN generation_tasks g ON g.id=bt.task_id AND g.workspace_id=bt.workspace_id
    WHERE bt.batch_id=$1 AND bt.item_id=$2 AND bt.stage='generate'`,[batchId,itemId])).rows;
}

async function confirmation(c: PoolClient, item: Item, tasks: Task[], user: GenerationUser, recreationSessionId?: string | null, durationSeconds?: number) {
  const speech = latest(tasks,item,'transcript'), storyboard = latest(tasks,item,'storyboard');
  if (!speech || speech.status!=='succeeded') throw new HttpError(409,'TRANSCRIPT_REQUIRED','请先完成口播转写');
  const machine = storyboard?.parameters.workflowVersion === 2;
  const reference = machine ? await loadFissionReference(item.workspace_id,speech.id,c) : null;
  const review = reference ? { evidence:reference.evidence, data:{confirmed:true, revision:reference.revision} } : await loadTranscriptReview(item.workspace_id,speech.id,c);
  if (!review.data.confirmed) throw new HttpError(409,'TRANSCRIPT_CONFIRM_REQUIRED','请逐条核查并确认口播文字');
  const source=(await c.query('SELECT asset_id FROM video_materials WHERE id=$1 AND workspace_id=$2',[item.source_video_id,item.workspace_id])).rows[0];
  if(review.evidence.videoId!==undefined&&(review.evidence.videoId!==item.source_video_id||review.evidence.inputAssetId!==source?.asset_id)) {
    throw new HttpError(409,'TRANSCRIPT_SOURCE_CHANGED','原视频文件已变化，请重新分析');
  }
  const brief = recreationSessionId ? await recreationBrief(item.workspace_id,recreationSessionId) : await productBrief(item.workspace_id,item.product_id!);
  requireFissionBrief(brief, Boolean(recreationSessionId));
  if (!storyboard || storyboard.status!=='succeeded') throw new HttpError(409,'STORYBOARD_REQUIRED','请先生成分镜');
  if (item.draft.staleImageStoryboardId===storyboard.id) throw new HttpError(409,'FISSION_PRODUCT_IMAGE_CHANGED','商品参考图内容已变化，请重新创作脚本');
  const v = (await c.query(`SELECT id,parameters FROM generation_versions WHERE task_id=$1 AND workspace_id=$2 AND origin<>'manual-edit' ORDER BY version DESC LIMIT 1`,[storyboard.id,item.workspace_id])).rows[0];
  const p=v?.parameters;
  if(machine&&p?.durationSeconds!==(durationSeconds??(await videoSettings(item.workspace_id)).durationSeconds))throw new HttpError(409,'STORYBOARD_DURATION_CHANGED','成片时长已变化，请重新生成并确认脚本');
  const draftOutput=item.draft?.storyboardOutput;
  const output=draftOutput && typeof draftOutput==='object' && !Array.isArray(draftOutput) ? draftOutput : p?.aiStructuredOutput;
  const plans=Array.isArray(output?.variants)?output.variants:output?.shots?[output]:[];
  if (plans.length<item.variant_count || p?.productBrief?.revision!==brief.revision ||
      p?.transcriptRevision!==review.data.revision || p?.analysisTaskId!==speech.id || p?.sourceContext?.videoId!==item.source_video_id) {
    throw new HttpError(409,'STORYBOARD_STALE','商品、口播或版数已变化，请重新生成分镜');
  }
  const required=machine?requiredFissionFacts(item.draft.requiredFacts):[];
  if(machine && (hash(required)!==hash(requiredFissionFacts(p.requiredFacts)) || missingFissionFacts(required,brief).length)) {
    throw new HttpError(409,'STORYBOARD_STALE','必写卖点已变化，请重新生成脚本');
  }
  let checked;
  if(machine) {
    const evidence=reference!.evidence;
    checked=originalPlanValues(output).map(value=>validateOriginalPlan(value,brief,
      typeof (evidence.transcript as {text?:unknown})?.text==='string' ? String((evidence.transcript as {text:string}).text) : '',
      Array.isArray(evidence.shotMatches)?evidence.shotMatches.map(s=>String(s.visual??'')):[],Number(p.durationSeconds)));
    validateDistinctOriginalPlans(checked);
  }
  const needsAudit=Boolean(machine&&(p.factAuditVersion!==factAuditVersion||hash(output)!==hash(p.aiStructuredOutput)));
  const imageFingerprint=machine&&typeof p.productImageFingerprint==='string'?p.productImageFingerprint:null;
  const token=hash([storyboard.id,v.id,review.data.revision,brief.revision,item.variant_count,output,...(machine?[required,factAuditVersion,imageFingerprint]:[])]);
  const legacyToken=machine&&!imageFingerprint?hash([storyboard.id,v.id,review.data.revision,brief.revision,item.variant_count,output,required,1]):null;
  const confirmedImage=machine&&item.draft.confirmedImageToken===token&&typeof item.draft.confirmedImageFingerprint==='string'?item.draft.confirmedImageFingerprint:null;
  return { token:legacyToken&&legacyToken===item.storyboard_confirmation?legacyToken:token, storyboard, speech, brief, output, checked, required, needsAudit, machine, imageFingerprint, confirmedImage };
}

export async function readFissionBatch(c: PoolClient, user: GenerationUser, id: string) {
  const batch=await ownBatch(c,user,id,false), items=await itemsOf(c,id), tasks=await tasksOf(c,id);
  const result=[];
  for (const item of items) {
    const source=(await c.query(`SELECT v.title,v.creator_name AS "creatorName",v.source_platform AS platform,v.views,v.conversion_rate::float AS "conversionRate",
      v.duration_seconds AS "durationSeconds",v.asset_id AS "assetId",v.metadata,
      p.title AS "productName",v.product_id AS "productId",p.status AS "productStatus",
      (a.id IS NOT NULL AND a.status='ready' AND a.deleted_at IS NULL AND a.byte_size>0
        AND v.metadata->>'archivedAt' IS NULL) AS "fileAvailable"
      FROM video_materials v LEFT JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id
      LEFT JOIN products p ON p.id=v.product_id AND p.workspace_id=v.workspace_id
      WHERE v.id=$1 AND v.workspace_id=$2`,[item.source_video_id,user.workspaceId])).rows[0];
    const sourceError=sourceProblem(source,batch.recreation_session_id);
    if(source)source.available=!sourceError;
    const machine=tasks.some(t=>t.item_id===item.id&&t.parameters.workflowVersion===2);
    const analysis=latest(tasks,item,'analysis'), speech=latest(tasks,item,'transcript'), storyboard=latest(tasks,item,'storyboard');
    const own=tasks.filter(t=>t.item_id===item.id&&(!machine||t.stage!=='analysis')&&currentTask(t,storyboard));
    const generated=own.filter(t=>t.stage==='generate');
    const completedResult=await c.query(`SELECT count(DISTINCT v.id)::int AS count FROM video_materials v
      JOIN fission_batch_tasks bt ON v.metadata->>'generationTaskId'=bt.task_id::text
      JOIN generation_tasks gt ON gt.id=bt.task_id AND gt.status='succeeded'
      JOIN assets a ON a.id=v.asset_id AND a.status='ready' AND a.deleted_at IS NULL
      WHERE bt.item_id=$1 AND bt.stage='generate' AND v.workspace_id=$2 AND bt.task_id=ANY($3::uuid[])`,[item.id,user.workspaceId,generated.map(t=>t.id)]);
    const completed=completedResult.rows[0].count;
    let storyboardToken: string|null=null, readiness='';
    try { storyboardToken=(await confirmation(c,item,tasks,user,batch.recreation_session_id)).token; } catch(e) { readiness=e instanceof Error?e.message:'待准备'; }
    if(sourceError)readiness=sourceError;
    const inProgress=own.find(t=>t.status==='running')??own.find(t=>active(t)&&t.stage!=='storyboard')??own.find(active), failed=own.find(t=>t.status==='failed');
    const speechConfirmed = speech?.status==='succeeded' ? machine ? Boolean(await loadFissionReference(user.workspaceId,speech.id,c).catch(()=>null)) : (await loadTranscriptReview(user.workspaceId,speech.id,c).catch(()=>null))?.data.confirmed : false;
    const waiting=storyboard?.error_code===requiredFactCode;
    const state=!source?.available?'missing':inProgress?inProgress.stage==='generate'?'generating':inProgress.stage==='storyboard'?'storyboarding':'analyzing':waiting?'fact-confirmation':
      completed>=item.variant_count?'completed':failed?'failed':completed?'partial':!speech?'pending':!speechConfirmed?'confirmation':!storyboardToken?'storyboard':
      item.storyboard_confirmation!==storyboardToken?'storyboard-confirmation':'ready';
    const draft: Record<string, unknown>={...item.draft,sourceVideoId:item.source_video_id,sourceProductId:item.product_id,renderMode:'ai-original',
      analysisTaskId:analysis?.id,transcriptTaskId:speech?.id,transcriptPending:speech?active(speech):false,
      storyboardTaskId:storyboard?.status==='succeeded'?storyboard.id:undefined,storyboard:storyboard?.status==='succeeded',
      generatedVideoReady:completed>0};
    if(!machine&&analysis?.status==='succeeded'&&!Object.values((item.draft.analysisByFrame as Record<string,unknown>|undefined)?.['0']??{}).some(Boolean)) {
      const v=(await c.query('SELECT parameters FROM generation_versions WHERE task_id=$1 ORDER BY version DESC LIMIT 1',[analysis.id])).rows[0];
      Object.assign(draft,{analysisByFrame:{'0':v?.parameters?.aiStructuredOutput??{}},frameIndex:0});
    }
    if (storyboard?.status==='succeeded' && !(draft.storyboardOutput && typeof draft.storyboardOutput==='object')) {
      const version=(await c.query('SELECT parameters FROM generation_versions WHERE task_id=$1 ORDER BY version DESC LIMIT 1',[storyboard.id])).rows[0];
      Object.assign(draft,{storyboardOutput:version?.parameters?.aiStructuredOutput});
    }
    delete draft.staleImageStoryboardId; delete draft.confirmedImageToken; delete draft.confirmedImageFingerprint;
    if(machine){delete draft.analysisByFrame;delete draft.analysisTaskId;}
    result.push({id:item.id,sourceVideoId:item.source_video_id,productId:item.product_id,position:item.position,count:item.variant_count,
      revision:item.revision,draft,state,completed,source,readiness,storyboardToken,storyboardConfirmed:Boolean(storyboardToken&&item.storyboard_confirmation===storyboardToken),
      outputs:(await c.query(`SELECT v.id,bt.task_id AS "taskId",bt.variant FROM video_materials v
        JOIN fission_batch_tasks bt ON v.metadata->>'generationTaskId'=bt.task_id::text
        JOIN generation_tasks g ON g.id=bt.task_id AND g.status='succeeded'
        WHERE bt.item_id=$1 AND bt.stage='generate' AND v.workspace_id=$2 ORDER BY v.created_at,v.id`,[item.id,user.workspaceId])).rows,
      tasks:own.map(t=>({id:t.id,stage:t.stage,variant:t.variant,status:t.error_code===requiredFactCode?'awaiting-confirmation':t.status,
        progress:t.progress,progressInfo:t.progress_info,error:t.error_message,errorCode:t.error_code,
        ...(t.stage==='transcript'&&t.status==='succeeded'?{referenceCoverage:t.coverage}:{}),
        ...(t.error_code===requiredFactCode?{missingFacts:t.missing_facts??[]}:{} )}))});
  }
  const planned=items.reduce((n,i)=>n+i.variant_count,0), completed=result.reduce((n,i)=>n+i.completed,0);
  const status=batch.stopped?'stopped':batch.paused?'paused':result.some(i=>['generating','analyzing','storyboarding'].includes(i.state))?'running':
    completed===planned&&planned>0?'completed':result.some(i=>i.state==='failed')?completed?'partial':'failed':'waiting';
  return {id:batch.id,title:batch.title,archivedAt:batch.archived_at,copiedFromBatchId:batch.copied_from_batch_id,
    paused:batch.paused,stopped:batch.stopped,status,recreationSessionId:batch.recreation_session_id,planned,completed,items:result};
}

async function buildSpecs(c: PoolClient,user:GenerationUser,batch:Batch,stage:Stage,itemIds:string[],settings:Awaited<ReturnType<typeof videoSettings>>) {
  const items=await itemsOf(c,batch.id),tasks=await tasksOf(c,batch.id),specs:Spec[]=[],skipped:Array<{itemId:string;reason:string}>=[];
  for (const item of items.filter(i=>itemIds.includes(i.id))) {
    const specStart=specs.length;
    if(tasks.some(t=>t.item_id===item.id&&active(t))) { skipped.push({itemId:item.id,reason:'该素材已有进行中的任务'});continue; }
    try {
      if(stage==='retry') {
        const retryTasks=tasks.filter(t=>t.item_id===item.id&&currentTask(t,latest(tasks,item,'storyboard'))&&t.error_code!==requiredFactCode&&(t.status==='failed'||(t.status==='cancelled'&&t.error_code==='REFERENCE_DEPENDENCY_FAILED'))&&
          (!tasks.some(s=>s.item_id===item.id&&s.parameters.workflowVersion===2)||t.stage!=='analysis'));
        for(const t of retryTasks) {
          const legacyRejection=isLegacyRejectedVideoSubmission(t.error_code,t.error_message);
          const hasPaidShots=await assertOriginalVideoResume(user.workspaceId,t.id,undefined,c,legacyRejection);
          if(hasPaidShots)await assertOriginalVideoResume(user.workspaceId,t.id,await videoConfig(user.workspaceId,t.parameters),c,legacyRejection);
          const task=(await c.query('SELECT * FROM generation_tasks WHERE id=$1',[t.id])).rows[0];
          let rebuildBoard=false;
          const parameters={...task.parameters};
          if(task.parameters.workflowVersion===2) {
            const asset=(await c.query('SELECT asset_id FROM video_materials WHERE id=$1 AND workspace_id=$2',[item.source_video_id,user.workspaceId])).rows[0];
            const brief=batch.recreation_session_id?await recreationBrief(user.workspaceId,batch.recreation_session_id):await productBrief(user.workspaceId,item.product_id!);
            if(asset?.asset_id!==task.parameters.sourceAssetId||brief.revision!==task.parameters.productBriefRevision)throw new Error('参考文件或商品资料已更新，请重新生成仿写脚本');
            const duration=settings.durationSeconds;
            if(task.parameters.durationSeconds!==duration)throw new Error('成片时长已更新，请重新生成仿写脚本');
            if(t.stage==='storyboard') {
              const required=requiredFissionFacts(item.draft.requiredFacts);
              if(hash(required)!==hash(requiredFissionFacts(parameters.requiredFacts))||parameters.count!==item.variant_count) {
                if(t.error_code!=='REFERENCE_DEPENDENCY_FAILED'||!retryTasks.some(r=>r.stage==='transcript'))throw new Error('必写卖点或版数已变化，请重新创作脚本');
                rebuildBoard=true;
                Object.assign(parameters,{requiredFacts:required,count:item.variant_count});
              }
            }
            if(t.stage==='generate') {
              const ready=await confirmation(c,item,tasks,user,batch.recreation_session_id,settings.durationSeconds);
              if(item.storyboard_confirmation!==ready.token||task.parameters.storyboardTaskId!==ready.storyboard.id||
                hash(task.parameters.confirmedStoryboard??null)!==hash(item.draft.storyboardOutput??null))throw new Error('脚本或确认状态已变化，请重新确认后制作视频');
            }
          }
          const billed=(await c.query('SELECT status FROM billing_reservations WHERE task_id=$1',[t.id])).rows[0];
          if(billed?.status==='settled')throw new Error('该任务已结算，请联系管理员核对');
          const reuse=t.status==='failed'&&(billed?['pending','reserved'].includes(billed.status):await freeGenerationAccess(c,user,await accountForWorkspace(c,user.workspaceId)));
          specs.push({itemId:item.id,stage:t.stage,variant:t.variant,revision:reuse?t.revision:t.revision+1,...(!rebuildBoard?{retryTaskId:t.id}:{}),reuseReservation:reuse,
            body:{type:task.task_type,productId:task.product_id,videoId:task.video_id,inputAssetId:task.input_asset_id??undefined,
              parameters,async:true,idempotencyKey:'fission-retry-'+t.id+'-'+(task.retry_count+1)+(rebuildBoard?'-'+hash([parameters.requiredFacts,parameters.count]).slice(0,16):'')}});
        }
        const reference=specs.slice(specStart).find(s=>s.stage==='transcript');
        if(reference)for(const board of specs.slice(specStart).filter(s=>s.stage==='storyboard'&&s.body.parameters?.workflowVersion===2)) {
          board.body.parameters!.referenceAnalysisKey=reference.reuseReservation?
            (await c.query('SELECT idempotency_key FROM generation_tasks WHERE id=$1',[reference.retryTaskId])).rows[0].idempotency_key:reference.body.idempotencyKey;
        }
        continue;
      }
      const sourceRow=(await c.query(`SELECT v.id,v.title,v.creator_name AS "creatorName",v.source_platform AS platform,v.duration_seconds AS "durationSeconds",
          v.product_id AS "productId",v.asset_id AS "sourceAssetId",p.status AS "productStatus",
          (a.id IS NOT NULL AND a.status='ready' AND a.deleted_at IS NULL AND a.byte_size>0 AND v.metadata->>'archivedAt' IS NULL) AS "fileAvailable"
        FROM video_materials v LEFT JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id LEFT JOIN products p ON p.id=v.product_id AND p.workspace_id=v.workspace_id
        WHERE v.id=$1 AND v.workspace_id=$2`,[item.source_video_id,user.workspaceId])).rows[0];
      const sourceError=sourceProblem(sourceRow,batch.recreation_session_id);
      if(sourceError)throw new Error(sourceError);
      const { productId: _productId, productStatus: _productStatus, fileAvailable: _fileAvailable, ...source } = sourceRow;
      const params:Record<string,unknown>={source:'fission-batch',renderMode:'ai-original',sourceVideo:source,count:item.variant_count,
        durationSeconds:settings.durationSeconds,size:settings.size,
        ...(batch.recreation_session_id?{recreationSessionId:batch.recreation_session_id}:{})};
      const add=(taskStage:string,type:string,parameters:Record<string,unknown>,variant=0)=>specs.push({itemId:item.id,stage:taskStage,variant,revision:item.revision,
        body:{type,...(batch.recreation_session_id?{}:{productId:item.product_id!}),videoId:item.source_video_id,parameters,async:true,idempotencyKey:'fission-'+hash([batch.id,item.id,taskStage,variant,item.revision])}});
      if(stage==='create') {
        const brief=batch.recreation_session_id?await recreationBrief(user.workspaceId,batch.recreation_session_id):await productBrief(user.workspaceId,item.product_id!);
        requireFissionBrief(brief, Boolean(batch.recreation_session_id));
        if(await confirmation(c,item,tasks,user,batch.recreation_session_id,settings.durationSeconds).then(()=>true).catch(()=>false))continue;
        const required=requiredFissionFacts(item.draft.requiredFacts);
        if(latest(tasks,item,'storyboard')?.error_code===requiredFactCode&&missingFissionFacts(required,brief).length)throw new Error('仍有必写卖点未确认，请补充商品事实或删除对应要求');
        if(tasks.some(t=>t.item_id===item.id&&t.status==='failed'&&t.error_code!==requiredFactCode&&t.parameters.workflowVersion===2&&t.parameters.sourceAssetId===sourceRow.sourceAssetId&&t.parameters.productBriefRevision===brief.revision&&t.parameters.durationSeconds===params.durationSeconds&&
          (t.stage==='transcript'||(t.stage==='storyboard'&&t.parameters.count===item.variant_count&&hash(requiredFissionFacts(t.parameters.requiredFacts))===hash(required)))))throw new Error('已有失败任务，请使用重试失败项');
        Object.assign(params,{workflowVersion:2,sourceAssetId:sourceRow.sourceAssetId,productBriefRevision:brief.revision});
        const speech=latest(tasks,item,'transcript');
        const reusable=speech?.status==='succeeded'&&await loadFissionReference(user.workspaceId,speech.id,c).then(r=>r.evidence.inputAssetId===sourceRow.sourceAssetId).catch(()=>false);
        let referenceKey:string;
        if(reusable)referenceKey=(await c.query('SELECT idempotency_key FROM generation_tasks WHERE id=$1',[speech!.id])).rows[0].idempotency_key;
        else {
          add('transcript','frame-analysis',{...params,analysisBasis:'video-frames',transcribeAudio:true});
          const spec=specs[specs.length-1];
          spec.revision=Math.max(item.revision,...tasks.filter(t=>t.item_id===item.id&&t.stage==='transcript').map(t=>t.revision+1));
          spec.body.idempotencyKey+='-'+hash([sourceRow.sourceAssetId,spec.revision]).slice(0,16);
          referenceKey=spec.body.idempotencyKey;
        }
        add('storyboard','storyboard',{...params,referenceAnalysisKey:referenceKey,requiredFacts:required});
        const spec=specs[specs.length-1];
        spec.revision=Math.max(item.revision,...tasks.filter(t=>t.item_id===item.id&&t.stage==='storyboard').map(t=>t.revision+1));
        spec.body.idempotencyKey+='-'+hash([brief.revision,referenceKey,spec.revision]).slice(0,16);
      } else if(stage==='prepare') {
        for(const [taskStage,transcribe] of [['analysis',false],['transcript',true]] as const) {
          if(latest(tasks,item,taskStage)?.status==='succeeded')continue;
          if(latest(tasks,item,taskStage))throw new Error('已有失败任务，请使用重试失败项，不要重复创建');
          add(taskStage,'frame-analysis',{...params,analysisBasis:'video-frames',transcribeAudio:transcribe});
        }
      } else {
        const speech=latest(tasks,item,'transcript');
        if(!speech||speech.status!=='succeeded')throw new Error('请先完成口播转写');
        const machine=stage==='generate'&&latest(tasks,item,'storyboard')?.parameters.workflowVersion===2;
        const reference=machine?await loadFissionReference(user.workspaceId,speech.id,c):null;
        const review=reference?{data:{confirmed:true,revision:reference.revision}}:await loadTranscriptReview(user.workspaceId,speech.id,c);
        if(!review.data.confirmed)throw new Error('请先逐条核查并确认口播');
        const brief=batch.recreation_session_id?await recreationBrief(user.workspaceId,batch.recreation_session_id):await productBrief(user.workspaceId,item.product_id!);
        requireFissionBrief(brief, Boolean(batch.recreation_session_id));
        Object.assign(params,{analysisTaskId:speech.id,...(machine?{workflowVersion:2,sourceAssetId:sourceRow.sourceAssetId,productBriefRevision:brief.revision,requiredFacts:requiredFissionFacts(item.draft.requiredFacts)}:{})});
        const board=latest(tasks,item,'storyboard');
        if(stage==='storyboard') {
          if(await confirmation(c,item,tasks,user,batch.recreation_session_id,settings.durationSeconds).then(()=>true).catch(()=>false))continue;
          if(board?.status==='failed')throw new Error('分镜失败，请使用重试失败项');
          // Revised product/transcript inputs receive a new task identity.
          const inputRevision=hash([brief.revision,review.data.revision,item.variant_count]);
          const prior=board?(await c.query('SELECT parameters FROM generation_versions WHERE task_id=$1 ORDER BY version DESC LIMIT 1',[board.id])).rows[0]?.parameters:null;
          const append=Boolean((!machine||(prior?.factAuditVersion===factAuditVersion&&hash(prior?.requiredFacts??[])===hash(params.requiredFacts)))&&prior?.productBrief?.revision===brief.revision&&prior?.transcriptRevision===review.data.revision&&
            prior?.analysisTaskId===speech.id&&prior?.sourceContext?.videoId===item.source_video_id&&prior?.durationSeconds===params.durationSeconds);
          add('storyboard','storyboard',{...params,appendStoryboard:append,...(append?{storyboardTaskId:board!.id}:{})});
          specs[specs.length-1].body.idempotencyKey += '-'+inputRevision.slice(0,16);
          if(board)specs[specs.length-1].revision=Math.max(item.revision,...tasks.filter(t=>t.item_id===item.id&&t.stage==='storyboard').map(t=>t.revision+1));
        } else {
          const ready=await confirmation(c,item,tasks,user,batch.recreation_session_id,settings.durationSeconds);
          if(item.storyboard_confirmation!==ready.token)throw new Error('请先查看并确认该条分镜');
          const videoHistory=await videoTasksOf(c,batch.id,item.id);
          if(videoHistory.some(t=>active(t)))throw new Error('该素材已有进行中的任务');
          const oldVideos=videoHistory.filter(t=>!currentTask(t,ready.storyboard));
          for(const old of oldVideos){
            if(old.error_code==='VIDEO_SUBMISSION_UNCERTAIN')throw new HttpError(409,'VIDEO_SUBMISSION_UNCERTAIN','上次镜头提交结果不明确，已阻止重复提交；请先联系管理员核对服务商任务');
            await assertOriginalVideoResume(user.workspaceId,old.id,undefined,c,isLegacyRejectedVideoSubmission(old.error_code,old.error_message));
          }
          if(tasks.some(t=>t.item_id===item.id&&t.stage==='generate'&&t.variant===0&&currentTask(t,ready.storyboard))) {
            skipped.push({itemId:item.id,reason:'该素材已有历史生成任务，请查看已有结果或重试失败项；追加生成请新建批次'});continue;
          }
          for(let variant=1;variant<=item.variant_count;variant++) {
            const existing=tasks.find(t=>t.item_id===item.id&&t.stage==='generate'&&t.variant===variant&&currentTask(t,ready.storyboard));
            if(existing){skipped.push({itemId:item.id,reason:`第 ${variant} 版${existing.status==='failed'?'生成失败，请使用重试失败项':existing.status==='succeeded'?'已完成，无需重复生成':'已有生成任务，请查看任务状态'}`});continue;}
            add('generate','product-video',{...params,count:1,storyboardTaskId:ready.storyboard.id,storyboardVariantIndex:variant-1,
              ...(ready.imageFingerprint||ready.confirmedImage ? {productImageFingerprint:ready.imageFingerprint??ready.confirmedImage} : {}),
              ...(item.draft.storyboardOutput ? { confirmedStoryboard: item.draft.storyboardOutput } : {}),
              fissionSourcePosition:item.position+1,fissionVariant:variant},variant);
            const spec=specs[specs.length-1];
            spec.revision=Math.max(item.revision,...oldVideos.filter(t=>t.variant===variant).map(t=>t.revision+1));
            spec.body.idempotencyKey+='-'+hash([ready.storyboard.id,spec.revision]).slice(0,16);
          }
        }
      }
    }catch(e){specs.splice(specStart);skipped.push({itemId:item.id,reason:e instanceof Error?e.message:'素材尚未就绪'});}
  }
  return {specs,skipped};
}

export async function registerFissionBatchRoutes(app:FastifyInstance, downloadProductImage?: Parameters<typeof loadFissionProductEvidence>[3]) {
  void registerCreationHistoryRoutes(app,readFissionBatch,tasksOf);
async function migrateLegacy(c:PoolClient,user:GenerationUser,batchId:string,legacy:Record<string,unknown>|undefined,legacyCount=1) {
  if(!legacy||(await c.query('SELECT 1 FROM fission_batch_tasks WHERE batch_id=$1 LIMIT 1',[batchId])).rowCount)return;
      const first=(await itemsOf(c,batchId))[0];
      if(first&&legacy.sourceVideoId===first.source_video_id&&legacy.sourceProductId===first.product_id) {
        const draft=Object.fromEntries(Object.entries(legacy).filter(([key])=>['frameIndex','analysisByFrame','advancedOpen'].includes(key)));
        await c.query('UPDATE fission_batch_items SET draft=$2::jsonb,variant_count=$3 WHERE id=$1',[first.id,JSON.stringify(draft),legacyCount]);
        for(const [field,stage] of [['analysisTaskId','analysis'],['transcriptTaskId','transcript'],['storyboardTaskId','storyboard'],['productVideoTaskId','generate'],['batchTaskId','generate']]) {
          const taskId=legacy[field];if(typeof taskId!=='string'||!/^[0-9a-f-]{36}$/i.test(taskId))continue;
          const task=(await c.query(`SELECT id,parameters FROM generation_tasks WHERE id=$1 AND workspace_id=$2 AND product_id=$3
            AND created_by=$5 AND (video_id=$4 OR parameters->'sourceVideo'->>'id'=$4::text OR parameters->>'sourceVideoId'=$4::text)`,[taskId,user.workspaceId,first.product_id,first.source_video_id,user.id])).rows[0];
          if(task)await c.query('INSERT INTO fission_batch_tasks(task_id,batch_id,item_id,workspace_id,stage,variant,revision,dispatched) VALUES($1,$2,$3,$4,$5,$6,1,true) ON CONFLICT DO NOTHING',[task.id,batchId,first.id,user.workspaceId,stage,stage==='generate'?0:0]);
        }
      }
}
  app.post<{Body:{sourceIds:string[];requestKey:string;recreationSessionId?:string;legacy?:Record<string,unknown>;legacyCount?:number;newBatch?:boolean}}>('/api/v1/fission-batches',{schema:{body:{type:'object',required:['sourceIds','requestKey'],additionalProperties:false,properties:{
    sourceIds:{type:'array',minItems:1,maxItems:100,items:{type:'string',minLength:1,maxLength:256}},requestKey:{type:'string',minLength:1,maxLength:128},recreationSessionId:uuidSchema,legacy:{type:'object'},legacyCount:{type:'integer',minimum:1,maximum:100},newBatch:{type:'boolean'}}}}},async request=>{
    const user=await workspaceUser(request,writerRoles), requestedIds=[...new Set(request.body.sourceIds)];
    return ok(request,await withTransaction(async c=>{
      const ids:string[]=[];
      for(const requested of requestedIds){
        const source=(await c.query(`SELECT id FROM video_materials WHERE workspace_id=$1 AND (id::text=$2 OR metadata->>'originalSourceId'=$2)
          ORDER BY (id::text=$2) DESC,created_at DESC,id LIMIT 1`,[user.workspaceId,requested])).rows[0];
        if(!source)throw new HttpError(404,'SOURCE_NOT_FOUND','所选视频已不存在或尚未入库，请返回素材页重新选择并下载原视频');
        if(!ids.includes(source.id))ids.push(source.id);
      }
      const recreationSessionId=request.body.recreationSessionId??null;
      if(recreationSessionId)await recreationBrief(user.workspaceId,recreationSessionId);
      const selection=hash([ids,recreationSessionId]);
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[user.workspaceId+user.id+selection]);
      const existing=(await c.query<Batch>(`SELECT * FROM fission_batches WHERE workspace_id=$1 AND created_by=$2
        AND (request_key=$3 OR (selection_key=$4 AND NOT $5 AND archived_at IS NULL AND deleted_at IS NULL))
        ORDER BY (request_key=$3) DESC,created_at DESC LIMIT 1 FOR UPDATE`,
        [user.workspaceId,user.id,request.body.requestKey,selection,request.body.newBatch??false])).rows[0];
      if(existing){
        if(existing.selection_key!==selection)throw new HttpError(409,'IDEMPOTENCY_CONFLICT');
        if(existing.deleted_at)throw new HttpError(404,'FISSION_BATCH_NOT_FOUND','创作记录已删除，请重新进入创作。');
        return readFissionBatch(c,user,existing.id);
      }
      const hasHistory=(await c.query('SELECT 1 FROM fission_batches WHERE workspace_id=$1 AND created_by=$2 AND selection_key=$3 LIMIT 1',[user.workspaceId,user.id,selection])).rowCount;
      const sources=(await c.query('SELECT id,product_id FROM video_materials WHERE id=ANY($1::uuid[]) AND workspace_id=$2',[ids,user.workspaceId])).rows;
      if(sources.length!==ids.length)throw new HttpError(404,'SOURCE_NOT_FOUND','所选视频不属于当前工作空间，请先下载入库');
      const batch=(await c.query<Batch>('INSERT INTO fission_batches(workspace_id,created_by,request_key,selection_key,recreation_session_id) VALUES($1,$2,$3,$4,$5) RETURNING *',[user.workspaceId,user.id,request.body.requestKey,selection,recreationSessionId])).rows[0];
      for(const [position,id] of ids.entries())await c.query('INSERT INTO fission_batch_items(batch_id,workspace_id,source_video_id,product_id,position) VALUES($1,$2,$3,$4,$5)',[batch.id,user.workspaceId,id,recreationSessionId?null:sources.find(s=>s.id===id).product_id,position]);
      if(!request.body.newBatch&&!hasHistory)await migrateLegacy(c,user,batch.id,request.body.legacy,request.body.legacyCount);
      await audit(c,user.workspaceId,user.id,'fission.batch.create','fission_batch',batch.id,request.requestId);
      return readFissionBatch(c,user,batch.id);
    }));
  });
  app.get<{Params:{id:string}}>('/api/v1/fission-batches/:id',{schema:{params:idParams}},async request=>{
    const user=await workspaceUser(request);return ok(request,await withTransaction(c=>readFissionBatch(c,user,request.params.id)));
  });
  app.patch<{Params:{id:string;itemId:string};Body:{revision:number;draft?:Record<string,unknown>;count?:number}}>('/api/v1/fission-batches/:id/items/:itemId',{
    schema:{params:{type:'object',required:['id','itemId'],properties:{id:uuidSchema,itemId:uuidSchema}},body:{type:'object',required:['revision'],additionalProperties:false,properties:{revision:{type:'integer',minimum:1},draft:{type:'object'},count:{type:'integer',minimum:1,maximum:100}}}},
  },async request=>{
    const user=await workspaceUser(request,writerRoles);
    return ok(request,await withTransaction(async c=>{
      await ownBatch(c,user,request.params.id);
      const item=(await c.query<Item>('SELECT * FROM fission_batch_items WHERE id=$1 AND batch_id=$2 FOR UPDATE',[request.params.itemId,request.params.id])).rows[0];
      if(!item)throw new HttpError(404,'FISSION_ITEM_NOT_FOUND');
      if(item.revision!==request.body.revision)throw new HttpError(409,'FISSION_DRAFT_CONFLICT','草稿已更新，请刷新后重试');
      const count=request.body.count??item.variant_count;
      if(!Number.isInteger(count)||count<1||count>100)throw new HttpError(400,'INVALID_VIDEO_COUNT','每条版数须为1至100的整数');
      const tasks=await tasksOf(c,item.batch_id);
      const allowed=['frameIndex','analysisByFrame','advancedOpen','storyboard','storyboardOutput','results','generatedVideoReady','requiredFacts'];
      const draft=Object.fromEntries(Object.entries(request.body.draft??{}).filter(([key])=>allowed.includes(key)));
      let locked=false;
      if(count!==item.variant_count||'requiredFacts' in draft||draft.storyboardOutput) {
        const storyboard=latest(tasks,item,'storyboard'), videos=await videoTasksOf(c,item.batch_id,item.id);
        locked=tasks.some(t=>t.item_id===item.id&&active(t))||videos.some(t=>currentTask(t,storyboard));
        if(!locked)for(const video of videos) {
          if(video.error_code==='VIDEO_SUBMISSION_UNCERTAIN') {locked=true;break;}
          try {await assertOriginalVideoResume(user.workspaceId,video.id,undefined,c,isLegacyRejectedVideoSubmission(video.error_code,video.error_message));}
          catch(e) {
            if(e instanceof HttpError&&['VIDEO_SUBMISSION_UNCERTAIN','VIDEO_RESUME_CONFIG_CHANGED'].includes(e.code)) {locked=true;break;}
            throw e;
          }
        }
      }
      if(count!==item.variant_count&&locked)throw new HttpError(409,'FISSION_ITEM_LOCKED','已有生成计划，请完成后创建新批次调整版数');
      if('requiredFacts' in draft) {
        try {draft.requiredFacts=requiredFissionFacts(draft.requiredFacts);}catch(e){throw new HttpError(400,'FISSION_REQUIRED_FACT_INVALID',(e as Error).message);}
        if(locked)throw new HttpError(409,'FISSION_ITEM_LOCKED','已有执行中任务或成片计划，不能修改必写卖点');
      }
      if(Buffer.byteLength(JSON.stringify(draft))>200000)throw new HttpError(400,'DRAFT_TOO_LARGE');
      if(draft.storyboardOutput&&locked)throw new HttpError(409,'FISSION_ITEM_LOCKED','任务执行中或已有成片计划，不能修改脚本');
      await c.query('UPDATE fission_batch_items SET draft=draft||$2::jsonb,variant_count=$3,revision=revision+1,storyboard_confirmation=CASE WHEN variant_count=$3 AND NOT ($2::jsonb ?| ARRAY[\'storyboardOutput\',\'requiredFacts\']) THEN storyboard_confirmation ELSE NULL END,updated_at=now() WHERE id=$1',[item.id,JSON.stringify(draft),count]);
      return readFissionBatch(c,user,item.batch_id);
    }));
  });
  app.post<{Params:{id:string};Body:{itemId:string;token:string}}>('/api/v1/fission-batches/:id/confirm-storyboard',{
    schema:{params:idParams,body:{type:'object',additionalProperties:false,required:['itemId','token'],properties:{itemId:uuidSchema,token:{type:'string',minLength:64,maxLength:64}}}},
  },async request=>{
    const user=await workspaceUser(request,writerRoles);
    const check=async(c:PoolClient,lock:boolean)=>{
      const batch=await ownBatch(c,user,request.params.id,lock);const items=await itemsOf(c,request.params.id), item=items.find(i=>i.id===request.body.itemId);
      if(!item)throw new HttpError(404,'FISSION_ITEM_NOT_FOUND');
      const ready=await confirmation(c,item,await tasksOf(c,item.batch_id),user,batch.recreation_session_id);
      if(ready.token!==request.body.token)throw new HttpError(409,'STORYBOARD_STALE','分镜已更新，请重新查看确认');
      return {item,ready,recreationSessionId:batch.recreation_session_id};
    };
    const snapshot=await withTransaction(c=>check(c,false));
    let imageEvidence: ReturnType<typeof fissionImageEvidence> | undefined;
    if (snapshot.ready.machine && (snapshot.item.storyboard_confirmation!==snapshot.ready.token || snapshot.ready.imageFingerprint || snapshot.ready.confirmedImage)) {
      const input=await loadFissionProductEvidence(user.workspaceId,snapshot.item.product_id,snapshot.recreationSessionId,downloadProductImage);
      if(input.brief.revision!==snapshot.ready.brief.revision)throw new HttpError(409,'STORYBOARD_STALE','商品资料已变化，请重新创作脚本');
      try {imageEvidence=fissionImageEvidence(input.images);} catch(error){throw new HttpError(409,'FISSION_AUDIT_IMAGE_MISSING',error instanceof Error?error.message:'系统未能组装商品参考图');}
      const expected=snapshot.ready.imageFingerprint??snapshot.ready.confirmedImage;
      if(expected&&expected!==imageEvidence.fingerprint) {
        await withTransaction(async c=>{
          const {item,ready}=await check(c,true);
          await c.query(`UPDATE fission_batch_items SET draft=draft||jsonb_build_object('staleImageStoryboardId',$2::text),storyboard_confirmation=NULL,updated_at=now() WHERE id=$1`,[item.id,ready.storyboard.id]);
        });
        throw new HttpError(409,'FISSION_PRODUCT_IMAGE_CHANGED','商品参考图内容已变化，请重新创作脚本');
      }
    }
    if(snapshot.ready.needsAudit&&snapshot.item.storyboard_confirmation!==snapshot.ready.token) {
      const configured=await getConfiguredAiProvider(user.workspaceId,taskCapability('storyboard'));
      if(!configured)throw new HttpError(409,'FISSION_FACT_CHECK_UNAVAILABLE','缺少可用的成稿事实检查模型');
      try {
        for(const plan of snapshot.ready.checked??[])await auditFissionFacts(configured.provider,{
          taskType:'storyboard',model:configured.model,workspaceId:user.workspaceId,taskId:snapshot.ready.storyboard.id,
          provider:'openai-compatible',inputReferences:{},
        },snapshot.ready.brief,plan,snapshot.ready.required,imageEvidence!);
      }catch(error){
        const code=error&&typeof error==='object'&&'code' in error?String(error.code):'FISSION_FACT_CHECK_UNAVAILABLE';
        throw new HttpError(409,code,error instanceof Error?error.message:'成稿事实检查失败');
      }
    }
    return ok(request,await withTransaction(async c=>{
      const {item,ready}=await check(c,true);
      await c.query(`UPDATE fission_batch_items SET storyboard_confirmation=$2,
        draft=CASE WHEN $3::text IS NULL THEN draft ELSE draft||jsonb_build_object('confirmedImageToken',$2::text,'confirmedImageFingerprint',$3::text) END WHERE id=$1`,[item.id,ready.token,imageEvidence?.fingerprint??null]);
      return readFissionBatch(c,user,item.batch_id);
    }));
  });

  app.post<{Params:{id:string};Body:{stage:Stage;itemIds:string[];requestKey:string}}>('/api/v1/fission-batches/:id/plan',{
    schema:{params:idParams,body:{type:'object',additionalProperties:false,required:['stage','itemIds','requestKey'],properties:{
      stage:{enum:['prepare','storyboard','generate','retry','create']},itemIds:{type:'array',minItems:1,maxItems:100,uniqueItems:true,items:uuidSchema},
      requestKey:{type:'string',minLength:1,maxLength:128}}}},
  },async request=>{
    const user=await workspaceUser(request,writerRoles);
    return ok(request,await withTransaction(async c=>{
      const batch=await ownBatch(c,user,request.params.id);
      if(batch.stopped)throw new HttpError(409,'BATCH_STOPPED','批次已停止');
      const saved=(await c.query('SELECT * FROM fission_batch_operations WHERE batch_id=$1 AND request_key=$2',[batch.id,request.body.requestKey])).rows[0];
      if(saved)return {operationId:saved.id,...saved.specifications,committed:saved.committed};
      const owned=await itemsOf(c,batch.id);
      if(request.body.itemIds.some(id=>!owned.some(i=>i.id===id)))throw new HttpError(404,'FISSION_ITEM_NOT_FOUND');
      const settings=await videoSettings(user.workspaceId);
      const built=await buildSpecs(c,user,batch,request.body.stage,request.body.itemIds,settings);
      if(built.specs.length>300)throw new HttpError(400,'BATCH_TOO_LARGE','单次最多提交300个阶段任务，请分批操作');
      const total=built.specs.filter(s=>s.stage==='generate').length;

      for(const s of built.specs)s.quote=s.reuseReservation?{required:false}:await createQuote(c,user,s.body);
      const required=built.specs.map(s=>s.quote).filter(q=>q?.required);
      const maxCredits=required.reduce((sum,q)=>sum+('maxCredits' in q!?Number(q!.maxCredits):0),0);
      const available=required.length&&'available' in required[0]!?Number(required[0]!.available):null;
      if(available!==null&&maxCredits>available)throw new HttpError(402,'INSUFFICIENT_CREDITS','本批次可用算力不足，请减少数量或补充额度');
      const plan={...built,stage:request.body.stage,itemIds:request.body.itemIds,total,maxCredits,available,durationSeconds:settings.durationSeconds,size:settings.size};
      const op=(await c.query('INSERT INTO fission_batch_operations(batch_id,workspace_id,created_by,request_key,stage,specifications) VALUES($1,$2,$3,$4,$5,$6::jsonb) RETURNING id',[batch.id,user.workspaceId,user.id,request.body.requestKey,request.body.stage,JSON.stringify(plan)])).rows[0];
      return {operationId:op.id,...plan,committed:false};
    }));
  });

  app.post<{Params:{id:string};Body:{operationId:string}}>('/api/v1/fission-batches/:id/commit',{
    schema:{params:idParams,body:{type:'object',required:['operationId'],additionalProperties:false,properties:{operationId:uuidSchema}}},
  },async request=>{
    const user=await workspaceUser(request,writerRoles);
    return ok(request,await withTransaction(async c=>{
      const batch=await ownBatch(c,user,request.params.id);
      const op=(await c.query('SELECT * FROM fission_batch_operations WHERE id=$1 AND batch_id=$2 AND created_by=$3 FOR UPDATE',[request.body.operationId,batch.id,user.id])).rows[0];
      if(!op)throw new HttpError(404,'FISSION_OPERATION_NOT_FOUND');
      if(op.committed)return readFissionBatch(c,user,batch.id);
      if(batch.paused||batch.stopped)throw new HttpError(409,'BATCH_PAUSED','请先恢复批次后再提交');
      if(Date.now()-new Date(op.created_at).getTime()>5*60000)throw new HttpError(409,'BATCH_PLAN_EXPIRED','计划已过期，请重新确认');
      const plan=op.specifications;
      if(!plan.specs.length)throw new HttpError(409,'BATCH_PLAN_EMPTY','没有可提交的任务，请查看未纳入原因；失败任务请使用重试失败项');
      const fresh=await buildSpecs(c,user,batch,op.stage,plan.itemIds,await videoSettings(user.workspaceId));
      const withoutQuotes=(specs:Spec[])=>specs.map(({quote,...s})=>s);
      if(hash(withoutQuotes(fresh.specs))!==hash(withoutQuotes(plan.specs)))throw new HttpError(409,'BATCH_PLAN_CHANGED','输入或任务状态已变化，请重新确认计划');
      const retryIds=(plan.specs as Spec[]).flatMap(s=>s.retryTaskId&&s.reuseReservation?[s.retryTaskId]:[]).sort();
      if(retryIds.length)await c.query('SELECT id FROM generation_tasks WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE',[retryIds]);
      const account=await accountForWorkspace(c,user.workspaceId,true);
      if(account&&!await freeGenerationAccess(c,user,account))requireActive(account);
      await c.query('INSERT INTO user_access_policies(user_id) VALUES($1) ON CONFLICT DO NOTHING',[user.id]);
      await c.query('SELECT user_id FROM user_access_policies WHERE user_id=$1 FOR UPDATE',[user.id]);

      for(const s of plan.specs as Spec[]) {
        if(s.retryTaskId) {
          const failed=(await c.query('SELECT error_code,error_message FROM generation_tasks WHERE id=$1 FOR UPDATE',[s.retryTaskId])).rows[0];
          if(failed&&isLegacyRejectedVideoSubmission(failed.error_code,failed.error_message)) {
            const empty=(await c.query('SELECT id FROM fission_original_shots WHERE task_id=$1 AND provider_job_id IS NULL AND asset_id IS NULL AND provider_config_fingerprint IS NULL',[s.retryTaskId])).rows;
            if(empty.length===1)await c.query('DELETE FROM fission_original_shots WHERE id=$1 AND provider_job_id IS NULL AND asset_id IS NULL',[empty[0].id]);
          }
        }
        if(s.retryTaskId&&s.reuseReservation) {
          if(!user.canGenerateVideo&&['product-video','batch-fission'].includes(s.body.type))throw new HttpError(403,'VIDEO_GENERATION_DISABLED');
          const reservation=(await c.query('SELECT id,status FROM billing_reservations WHERE task_id=$1 FOR UPDATE',[s.retryTaskId])).rows[0];
          if(reservation){
            if(!['pending','reserved'].includes(reservation.status))throw new HttpError(409,'BATCH_PLAN_CHANGED','预占状态已变化，请重新确认');
            await c.query("UPDATE billing_reservations SET status='reserved' WHERE id=$1",[reservation.id]);
          } else if(!await freeGenerationAccess(c,user,account))throw new HttpError(402,'BILLING_QUOTE_REQUIRED','旧免费任务需要重新确认算力报价');
          await c.query(`UPDATE generation_tasks SET status='queued',progress=0,started_at=NULL,retry_count=retry_count+1,
            timeout_seconds=CASE WHEN task_type='frame-analysis' THEN $2 ELSE timeout_seconds END,
            max_retries=CASE WHEN task_type='frame-analysis' THEN $3 ELSE max_retries END,
            error_code=NULL,error_message=NULL,updated_at=now() WHERE id=$1 AND status='failed'`,
          [s.retryTaskId,DEFAULT_TASK_TIMEOUT_SECONDS,DEFAULT_TASK_MAX_RETRIES]);
          await c.query('UPDATE fission_batch_tasks SET dispatched=false WHERE task_id=$1',[s.retryTaskId]);
          await c.query("INSERT INTO generation_task_events(task_id,actor_user_id,action,from_status,to_status) VALUES($1,$2,'retried','failed','queued')",[s.retryTaskId,user.id]);
          continue;
        }
        const quoteId=s.quote&&'id' in s.quote?String(s.quote.id):undefined;
        const created=await createGenerationTaskInTransaction(c,user,{...s.body,quoteId},request.requestId,{batchId:batch.id,itemId:s.itemId,stage:s.stage,variant:s.variant,revision:s.revision});
        if(s.stage==='storyboard')await c.query("UPDATE fission_batch_items SET draft=draft-'storyboardOutput',storyboard_confirmation=NULL WHERE id=$1",[s.itemId]);
        if(s.retryTaskId) {
          await c.query('UPDATE generation_tasks SET provider_result=(SELECT provider_result FROM generation_tasks WHERE id=$2) WHERE id=$1',[created.task.id,s.retryTaskId]);
          await c.query(`INSERT INTO fission_original_shots(workspace_id,task_id,variant_index,shot_index,plan_hash,provider_job_id,asset_id,provider_config_fingerprint)
            SELECT workspace_id,$1,variant_index,shot_index,plan_hash,provider_job_id,asset_id,provider_config_fingerprint FROM fission_original_shots WHERE task_id=$2`,[created.task.id,s.retryTaskId]);
        }
      }
      await c.query('UPDATE fission_batch_operations SET committed=true WHERE id=$1',[op.id]);
      await audit(c,user.workspaceId,user.id,'fission.batch.submit','fission_batch',batch.id,request.requestId);
      return readFissionBatch(c,user,batch.id);
    }));
  });

  app.post<{Params:{id:string};Body:{action:'pause'|'resume'|'stop'|'retry';itemIds?:string[]}}>('/api/v1/fission-batches/:id/control',{
    schema:{params:idParams,body:{type:'object',additionalProperties:false,required:['action'],properties:{action:{enum:['pause','resume','stop','retry']},itemIds:{type:'array',maxItems:100,items:uuidSchema}}}},
  },async request=>{
    const user=await workspaceUser(request,writerRoles);
    return ok(request,await withTransaction(async c=>{
      const batch=await ownBatch(c,user,request.params.id),action=request.body.action;
      if(action==='retry') {
        throw new HttpError(409,'BATCH_PLAN_REQUIRED','请先确认失败任务的恢复计划');
      } else {
        if(action==='resume'&&batch.stopped)throw new HttpError(409,'BATCH_STOPPED','已停止的批次不能继续派发');
        await c.query('UPDATE fission_batches SET paused=$2,stopped=$3,updated_at=now() WHERE id=$1',[batch.id,action==='pause',action==='stop'||batch.stopped]);
        if(action==='stop')await c.query(`UPDATE generation_tasks g SET status='cancelled',updated_at=now() FROM fission_batch_tasks bt
          WHERE g.id=bt.task_id AND bt.batch_id=$1 AND bt.dispatched=false AND g.status='queued'`,[batch.id]);
      }
      await audit(c,user.workspaceId,user.id,'fission.batch.'+action,'fission_batch',batch.id,request.requestId);
      return readFissionBatch(c,user,batch.id);
    }));
  });
}

/** Durable dispatch intent; at most one launched task per batch, with skip-locked fairness. */
export async function dispatchFissionBatches(limit=20) {
  return withTransaction(async c=>{
    await c.query(`UPDATE generation_tasks g SET status='cancelled',error_code='REFERENCE_DEPENDENCY_FAILED',
      error_message='参考视频理解失败或已取消，未执行脚本任务；请重试失败项',updated_at=now()
      FROM fission_batch_tasks bt,generation_tasks dep
      WHERE bt.task_id=g.id AND NOT bt.dispatched AND g.status='queued' AND g.parameters->>'workflowVersion'='2'
        AND dep.workspace_id=g.workspace_id AND dep.idempotency_key=g.parameters->>'referenceAnalysisKey'
        AND dep.status IN ('failed','cancelled')`);
    const batches=(await c.query<Batch>(`SELECT b.* FROM fission_batches b WHERE NOT paused AND NOT stopped AND deleted_at IS NULL
      AND EXISTS(SELECT 1 FROM fission_batch_tasks bt JOIN generation_tasks g ON g.id=bt.task_id WHERE bt.batch_id=b.id AND NOT bt.dispatched AND g.status='queued')
      ORDER BY b.updated_at,b.created_at LIMIT $1 FOR UPDATE OF b SKIP LOCKED`,[limit])).rows;
    const dispatched=[];
    for(const b of batches) {
      if((await c.query(`SELECT 1 FROM fission_batch_tasks bt JOIN generation_tasks g ON g.id=bt.task_id
        WHERE bt.batch_id=$1 AND bt.dispatched AND g.status IN ('queued','running') LIMIT 1`,[b.id])).rowCount)continue;
      const next=(await c.query(`SELECT bt.task_id,g.retry_count FROM fission_batch_tasks bt JOIN generation_tasks g ON g.id=bt.task_id JOIN fission_batch_items i ON i.id=bt.item_id
        WHERE bt.batch_id=$1 AND NOT bt.dispatched AND g.status='queued'
        AND (g.parameters->>'referenceAnalysisKey' IS NULL OR EXISTS(SELECT 1 FROM generation_tasks dep
          WHERE dep.workspace_id=g.workspace_id AND dep.idempotency_key=g.parameters->>'referenceAnalysisKey' AND dep.status='succeeded'))
        ORDER BY i.position,g.created_at,bt.stage LIMIT 1`,[b.id])).rows[0];
      if(!next)continue;
      await c.query('UPDATE fission_batch_tasks SET dispatched=true WHERE task_id=$1',[next.task_id]);
      await insertOutboxEvent(c,{workspaceId:b.workspace_id,topic:outboxTopics.generationTasks,eventType:outboxEventTypes.generationRequested,
        idempotencyKey:'fission.dispatch:'+next.task_id+':'+next.retry_count,payload:{taskId:next.task_id}});
      await c.query('UPDATE fission_batches SET updated_at=now() WHERE id=$1',[b.id]);
      dispatched.push(next.task_id);
    }
    return dispatched;
  });
}
