import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { platformUser, HttpError, idParams, uuidSchema, pageProperties, pageResult, audit } from '../infrastructure/http.js';
import { ok } from '../types.js';
import { appealSafeText as safe } from './generation-appeals.js';
import { continuationBinding } from '../infrastructure/original-continuation.js';
import { generationTaskTypes, taskStatuses } from './generation-state.js';
import { structuredGenerationDiagnostics } from './structured-generation-diagnostics.js';

const handlingStatuses = ['pending', 'processing', 'resolved', 'deferred'];
const taskRevision = "md5(t.updated_at::text || ':' || t.status || ':' || t.retry_count::text)";
const effectiveHandling = `CASE WHEN d.task_revision=${taskRevision} THEN d.status ELSE 'pending' END`;
type Filters = { page: number; pageSize: number; status?: string; handling?: string; workspaceId?: string; userId?: string;
  assigneeId?: string; type?: string; errorCode?: string; stage?: string; model?: string; from?: string; to?: string };
const fields = `t.id,t.workspace_id AS "workspaceId",w.name AS "workspaceName",t.created_by AS "userId",u.display_name AS "userName",
  t.task_type AS type,t.status,t.progress,t.error_code AS "errorCode",t.error_message AS "errorMessage",
  p.title AS "productName",v.title AS "videoTitle",t.provider,t.model,t.updated_at AS "updatedAt",
  t.provider_result->'metadata'->'videoAttempt' AS attempt,
  ${effectiveHandling} AS handling,${taskRevision} AS "taskRevision",d.assignee_id AS "assigneeId",a.display_name AS "assigneeName",COALESCE(d.version,0) AS version`;
const joins = `FROM generation_tasks t JOIN workspaces w ON w.id=t.workspace_id
  LEFT JOIN users u ON u.id=t.created_by LEFT JOIN products p ON p.id=t.product_id AND p.workspace_id=t.workspace_id
  LEFT JOIN video_materials v ON v.id=t.video_id AND v.workspace_id=t.workspace_id
  LEFT JOIN generation_diagnostics d ON d.task_id=t.id LEFT JOIN users a ON a.id=d.assignee_id`;

function safeAttempt(value: Record<string, unknown> | null) {
  return Object.fromEntries(['stage','model','sourceName','sourceRevision','httpStatus','upstreamCode','upstreamRequestId'].map(key =>
    [key, typeof value?.[key] === 'number' ? value[key] : safe(value?.[key], 200)]));
}
function present(row: Record<string, any>) {
  return { ...row, productName: safe(row.productName, 200), videoTitle: safe(row.videoTitle, 300),
    workspaceName: safe(row.workspaceName, 200), userName: safe(row.userName, 120), assigneeName: safe(row.assigneeName, 120),
    provider: safe(row.provider, 120), model: safe(row.model, 120), errorCode: safe(row.errorCode, 100),
    errorMessage: safe(row.errorMessage), attempt: safeAttempt(row.attempt) };
}

export async function registerGenerationDiagnosticRoutes(app: FastifyInstance) {
  app.get('/api/v1/platform/generation-diagnostics/options', async request => {
    await platformUser(request);
    const [workspaces, users, admins] = await Promise.all([
      query('SELECT DISTINCT w.id,w.name FROM workspaces w JOIN generation_tasks t ON t.workspace_id=w.id ORDER BY w.name,w.id'),
      query('SELECT DISTINCT u.id,u.display_name AS name,t.workspace_id AS "workspaceId" FROM users u JOIN generation_tasks t ON t.created_by=u.id ORDER BY name,u.id'),
      query('SELECT u.id,u.display_name AS name FROM platform_administrators a JOIN users u ON u.id=a.user_id ORDER BY name,u.id'),
    ]);
    const clean = (rows: Record<string, any>[]) => rows.map(row => ({ ...row, name: safe(row.name, 200) }));
    return ok(request, { workspaces: clean(workspaces?.rows ?? []), users: clean(users?.rows ?? []), admins: clean(admins?.rows ?? []) });
  });
  app.get<{ Querystring: Filters }>('/api/v1/platform/generation-diagnostics', { schema: { querystring: {
    type: 'object', additionalProperties: false, properties: { ...pageProperties,
      status: { enum: [...taskStatuses] }, handling: { enum: handlingStatuses }, workspaceId: uuidSchema, userId: uuidSchema, assigneeId: uuidSchema,
      type: { enum: [...generationTaskTypes] }, errorCode: { type: 'string', maxLength: 100 }, stage: { type: 'string', maxLength: 100 },
      model: { type: 'string', maxLength: 200 }, from: { type: 'string', format: 'date-time' }, to: { type: 'string', format: 'date-time' },
    } } } }, async request => {
    await platformUser(request);
    const f = request.query;
    if (f.from && f.to && Date.parse(f.from) > Date.parse(f.to)) throw new HttpError(400, 'DIAGNOSTIC_DATE_RANGE_INVALID', '起始时间不能晚于结束时间');
    const values: unknown[] = [], where: string[] = [];
    const filter = (expression: string, value: unknown) => { if (value !== undefined) { values.push(value); where.push(`${expression}=$${values.length}`); } };
    filter('t.status', f.status ?? 'failed'); filter(effectiveHandling, f.handling);
    filter('t.workspace_id', f.workspaceId); filter('t.created_by', f.userId); filter('d.assignee_id', f.assigneeId);
    filter('t.task_type', f.type); filter('t.error_code', f.errorCode); filter("t.provider_result->'metadata'->'videoAttempt'->>'stage'", f.stage); filter('t.model', f.model);
    if (f.from) { values.push(f.from); where.push(`t.updated_at >= $${values.length}::timestamptz`); }
    if (f.to) { values.push(f.to); where.push(`t.updated_at <= $${values.length}::timestamptz`); }
    const sql = `${joins} WHERE ${where.join(' AND ')}`;
    const result = await withTransaction(async client => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const count = await client.query(`SELECT count(*) ${sql}`, values);
      const rows = await client.query(`SELECT ${fields} ${sql} ORDER BY t.updated_at DESC,t.id DESC LIMIT $${values.length+1} OFFSET $${values.length+2}`,
        [...values, f.pageSize, (f.page-1)*f.pageSize]);
      return pageResult(rows.rows.map(present), Number(count.rows[0].count), f.page, f.pageSize);
    });
    return ok(request, result);
  });
  app.get<{ Params: { id: string } }>('/api/v1/platform/generation-diagnostics/:id', { schema: { params: idParams } }, async request => {
    await platformUser(request);
    const data = await withTransaction(async client => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const row = (await client.query(`SELECT ${fields},t.retry_count AS "retryCount",t.provider_request_id AS "providerRequestId",
        t.parameters->>'transitionMode' AS "transitionMode",t.parameters->>'durationSeconds' AS "durationSeconds",
        t.parameters->'creativeEfficiencyVersion' AS "creativeEfficiencyVersion",
        t.parameters->'draftFirstVersion' AS "draftFirstVersion",
        t.provider_result->'rawResponse'->'usage' AS usage,
        jsonb_typeof(t.provider_result->'metadata'->'pendingStoryboard'->'plan')='object' AS "pendingScript",
        t.provider_result->'metadata'->'auditFormatRecovery' AS "auditRecovery",
        CASE WHEN jsonb_typeof(t.provider_result->'metadata'->'storyboardCheckpoint'->'variants')='array'
          THEN jsonb_array_length(t.provider_result->'metadata'->'storyboardCheckpoint'->'variants') ELSE 0 END AS "completedScripts"
        ${joins} WHERE t.id=$1`, [request.params.id])).rows[0];
      if (!row) throw new HttpError(404, 'TASK_NOT_FOUND');
      const creativeReceipts = (await client.query(`SELECT variant_index AS variant,stage,status,error_code AS "errorCode",
        result->'metadata'->'outputIssues' AS issues FROM generation_creative_requests
        WHERE task_id=$1 AND workspace_id=$2 ORDER BY variant_index,stage,started_at,id`, [row.id,row.workspaceId])).rows;
      const structuredGeneration = structuredGenerationDiagnostics(creativeReceipts, row.pendingScript === true, row.completedScripts, row.auditRecovery, { creativeEfficiencyVersion: row.creativeEfficiencyVersion, draftFirstVersion: row.draftFirstVersion });
      delete row.pendingScript;
      delete row.completedScripts;
      delete row.auditRecovery;
      delete row.creativeEfficiencyVersion;
      delete row.draftFirstVersion;
      const shots = (await client.query(`SELECT s.variant_index AS variant,s.shot_index AS shot,s.provider_job_id AS "providerJobId",
        s.asset_id AS "assetId",a.status AS "assetStatus",a.deleted_at IS NOT NULL AS deleted,s.continuation_binding AS binding
        FROM fission_original_shots s LEFT JOIN assets a ON a.id=s.asset_id AND a.workspace_id=s.workspace_id
        WHERE s.task_id=$1 AND s.workspace_id=$2 ORDER BY s.variant_index,s.shot_index`, [row.id, row.workspaceId])).rows.map(shot => {
          let binding = null, bindingInvalid = false;
          if (shot.binding !== null) { try { binding = continuationBinding(shot.binding); } catch { bindingInvalid = true; } }
          return { ...shot, providerJobId: safe(shot.providerJobId, 200), binding, bindingInvalid };
        });
      const history = (await client.query(`SELECT e.id,e.status,e.assignee_id AS "assigneeId",e.note,e.task_revision AS "taskRevision",e.created_at AS "createdAt",u.display_name AS actor
        FROM generation_diagnostic_events e LEFT JOIN users u ON u.id=e.actor_id WHERE e.task_id=$1 ORDER BY e.created_at DESC,e.id DESC LIMIT 100`, [row.id])).rows;
      const events = (await client.query('SELECT action,from_status AS "fromStatus",to_status AS "toStatus",created_at AS "createdAt" FROM generation_task_events WHERE task_id=$1 ORDER BY created_at DESC LIMIT 100', [row.id])).rows;
      const appeals = (await client.query('SELECT id,status FROM generation_appeals WHERE task_id=$1 ORDER BY updated_at DESC', [row.id])).rows;
      const usage = Object.fromEntries(['prompt_tokens','completion_tokens','total_tokens'].flatMap(key =>
        Number.isSafeInteger(row.usage?.[key]) && row.usage[key] >= 0 ? [[key, row.usage[key]]] : []));
      return { ...present(row), usage, structuredGeneration,
        transitionMode: row.transitionMode === null ? 'cut' : ['tail-reference','cut'].includes(row.transitionMode) ? row.transitionMode : null,
        durationSeconds: Number.isFinite(Number(row.durationSeconds)) && Number(row.durationSeconds) > 0 ? Number(row.durationSeconds) : null,
        providerRequestId: safe(row.providerRequestId, 200), shots, events, appeals,
        history: history.map(e => ({ ...e, note: safe(e.note), actor: safe(e.actor, 120) })),
        recovery: row.errorCode === 'VIDEO_SUBMISSION_UNCERTAIN' || shots.some(s => !s.providerJobId && !s.assetId)
          ? '提交结果待核对，禁止直接重新提交；先核对服务商任务。'
          : row.errorCode?.includes('CONTINUATION') ? '接续依赖不匹配；请核对错误中的受影响范围，不得自动重做已付费片段。'
          : '诊断操作不执行生成；由原创建者在任务中心确认恢复计划及可能新增的费用。' };
    });
    return ok(request, data);
  });
  app.post<{ Params: { id: string }; Body: { status: string; assigneeId: string | null; note: string; version: number; requestKey: string; taskRevision: string } }>(
    '/api/v1/platform/generation-diagnostics/:id/events', { schema: { params: idParams, body: {
      type: 'object', additionalProperties: false, required: ['status','assigneeId','note','version','requestKey','taskRevision'],
      properties: { status: { enum: handlingStatuses }, assigneeId: { anyOf: [uuidSchema, { type: 'null' }] },
        note: { type: 'string', minLength: 2, maxLength: 3000 }, version: { type: 'integer', minimum: 0 }, requestKey: uuidSchema, taskRevision: {type:'string',pattern:'^[a-f0-9]{32}$'} },
    } } }, async request => {
      const user = await platformUser(request), b = request.body, note = safe(b.note).trim();
      if (note.length < 2) throw new HttpError(400, 'DIAGNOSTIC_NOTE_REQUIRED', '请填写处理说明');
      return ok(request, await withTransaction(async client => {
        const task = (await client.query(`SELECT workspace_id,${taskRevision} AS revision FROM generation_tasks t WHERE id=$1 FOR UPDATE`, [request.params.id])).rows[0];
        if (!task) throw new HttpError(404, 'TASK_NOT_FOUND');
        const old = (await client.query('SELECT * FROM generation_diagnostic_events WHERE task_id=$1 AND request_key=$2', [request.params.id,b.requestKey])).rows[0];
        if (old) {
          if (old.status !== b.status || old.assignee_id !== b.assigneeId || old.note !== note || old.task_revision !== b.taskRevision) throw new HttpError(409, 'DIAGNOSTIC_REQUEST_CHANGED', '同一操作标识不能提交不同内容');
          return { saved: true };
        }
        const current = (await client.query('SELECT version FROM generation_diagnostics WHERE task_id=$1', [request.params.id])).rows[0];
        if (task.revision !== b.taskRevision) throw new HttpError(409, 'DIAGNOSTIC_TASK_CHANGED', '任务执行信息已变化，请刷新后重新核查');
        if ((current?.version ?? 0) !== b.version) throw new HttpError(409, 'DIAGNOSTIC_VERSION_CHANGED', '处理记录已更新，请刷新后重新提交');
        if (b.assigneeId && !(await client.query('SELECT 1 FROM platform_administrators WHERE user_id=$1', [b.assigneeId])).rowCount) throw new HttpError(400, 'DIAGNOSTIC_ASSIGNEE_INVALID', '负责人必须是平台管理员');
        await client.query(`INSERT INTO generation_diagnostics(task_id,status,assignee_id,version,task_revision) VALUES($1,$2,$3,1,$4)
          ON CONFLICT(task_id) DO UPDATE SET status=$2,assignee_id=$3,task_revision=$4,version=generation_diagnostics.version+1,updated_at=now()`, [request.params.id,b.status,b.assigneeId,b.taskRevision]);
        await client.query('INSERT INTO generation_diagnostic_events(task_id,actor_id,request_key,status,assignee_id,note,task_revision) VALUES($1,$2,$3,$4,$5,$6,$7)', [request.params.id,user.id,b.requestKey,b.status,b.assigneeId,note,b.taskRevision]);
        await audit(client, task.workspace_id, user.id, 'generation.diagnostic.update', 'generation_task', request.params.id, request.requestId);
        return { saved: true };
      }));
    });
}
