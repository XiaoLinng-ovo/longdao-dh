import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { workspaceUser, writerRoles, HttpError, audit, idParams, uuidSchema } from '../infrastructure/http.js';
import { speechConfig, speechSettings, defaultSpeechSettings, validateTranscript, type TranscriptSegment, type SpeechSettings } from '../infrastructure/ai-providers/speech.js';
import { loadTranscriptReview } from './transcript-review-service.js';
import { readSourceVideo } from './video-frame-analysis.js';
import { ok } from '../types.js';
import { configuredSpeechStatus, testLocalSpeech } from '../infrastructure/speech-diagnostics.js';
import { getPlatformCapabilityConfig } from '../infrastructure/ai-providers/platform-config.js';
import { runTranscriptProofread, loadTranscriptProofreadContext } from './transcript-proofread-service.js';
import { recordTranscriptEdits } from './transcript-correction-memory.js';
import type { Transcript } from '../skills/transcript-proofread/index.js';
import { registerTranscriptCorrectionMemoryRoutes } from './transcript-correction-memory-routes.js';

async function requireReferenceDiagnostics(workspaceId: string, taskId: string, role: string) {
  if (role === 'platform_admin') return;
  const task = await query('SELECT parameters FROM generation_tasks WHERE id=$1 AND workspace_id=$2', [taskId, workspaceId]);
  if (task?.rows[0]?.parameters?.workflowVersion === 2) throw new HttpError(403, 'REFERENCE_DIAGNOSTICS_ONLY', '参考素材诊断仅管理员可查看');
}

export async function registerFissionPipelineRoutes(app: FastifyInstance) {
  await registerTranscriptCorrectionMemoryRoutes(app);
  app.get<{ Params: { id: string } }>('/api/v1/fission-pipeline/transcripts/:id', { schema: { params: idParams } }, async request => {
    const user = await workspaceUser(request);
    await requireReferenceDiagnostics(user.workspaceId, request.params.id, user.role);
    return ok(request, { ...(await loadTranscriptReview(user.workspaceId, request.params.id)).data, canEdit: writerRoles.includes(user.role) });
  });
  app.post<{ Params: { id: string }; Body: { analysisVersionId: string; expectedProofreadRevision: string | null } }>(
    '/api/v1/fission-pipeline/transcripts/:id/proofread', { schema: { params: idParams, body: {
      type: 'object', additionalProperties: false, required: ['analysisVersionId', 'expectedProofreadRevision'], properties: {
        analysisVersionId: uuidSchema, expectedProofreadRevision: { anyOf: [uuidSchema, { type: 'null' }] },
      },
    } } }, async request => {
      const user = await workspaceUser(request, writerRoles);
      await requireReferenceDiagnostics(user.workspaceId, request.params.id, user.role);
      const current = await loadTranscriptReview(user.workspaceId, request.params.id);
      if (current.review) throw new HttpError(409, 'TRANSCRIPT_ALREADY_CONFIRMED', '已确认的文字不会被自动核查覆盖');
      if (current.base.id !== request.body.analysisVersionId || current.data.proofreadRevision !== request.body.expectedProofreadRevision) throw new HttpError(409, 'TRANSCRIPT_REVIEW_CONFLICT', '核查结果已更新，请刷新后重试');
      const source = await readSourceVideo(user.workspaceId, String(current.evidence.videoId));
      if (source.assetId !== current.evidence.inputAssetId) throw new HttpError(409, 'TRANSCRIPT_SOURCE_CHANGED', '原视频文件已变更，请重新分析');
      const context = await loadTranscriptProofreadContext(user.workspaceId, request.params.id);
      const result = await runTranscriptProofread({ workspaceId: user.workspaceId, taskId: request.params.id,
        transcript: current.evidence.asrTranscript as { segments: TranscriptSegment[] },
        product: context.product, video: context.video });
      return ok(request, await withTransaction(async client => {
        await client.query('SELECT id FROM generation_tasks WHERE id=$1 AND workspace_id=$2 FOR UPDATE', [request.params.id, user.workspaceId]);
        const latest = await loadTranscriptReview(user.workspaceId, request.params.id, client);
        if (latest.review || latest.base.id !== current.base.id || latest.data.proofreadRevision !== current.data.proofreadRevision) throw new HttpError(409, 'TRANSCRIPT_REVIEW_CONFLICT', '文字或核查结果已更新，请刷新后重试');
        const latestSource = await readSourceVideo(user.workspaceId, String(latest.evidence.videoId));
        if (latestSource.assetId !== latest.evidence.inputAssetId) throw new HttpError(409, 'TRANSCRIPT_SOURCE_CHANGED', '原视频文件已变更，请重新分析');
        await client.query(`INSERT INTO fission_transcript_proofreads(workspace_id,analysis_task_id,analysis_version_id,result,requested_by)
          VALUES($1,$2,$3,$4::jsonb,$5)`, [user.workspaceId, request.params.id, current.base.id, JSON.stringify(result), user.id]);
        await audit(client, user.workspaceId, user.id, 'fission.transcript.proofread', 'generation_task', request.params.id, request.requestId);
        return { ...(await loadTranscriptReview(user.workspaceId, request.params.id, client)).data, canEdit: true };
      }));
    });
  app.post<{ Params: { id: string }; Body: { analysisVersionId: string; expectedRevision: string | null; expectedProofreadRevision?: string | null; segments: TranscriptSegment[] } }>(
    '/api/v1/fission-pipeline/transcripts/:id/confirm', { schema: { params: idParams, body: {
      type: 'object', additionalProperties: false, required: ['analysisVersionId', 'expectedRevision', 'segments'], properties: {
        analysisVersionId: uuidSchema, expectedRevision: { anyOf: [uuidSchema, { type: 'null' }] },
        expectedProofreadRevision: { anyOf: [uuidSchema, { type: 'null' }] },
        segments: { type: 'array', minItems: 1, maxItems: 500, items: { type: 'object', additionalProperties: false,
          required: ['start', 'end', 'text'], properties: { start: { type: 'number', minimum: 0 }, end: { type: 'number', minimum: 0 }, text: { type: 'string', minLength: 1, maxLength: 2000 } } } },
      },
    } } }, async request => {
      const user = await workspaceUser(request, writerRoles);
      await requireReferenceDiagnostics(user.workspaceId, request.params.id, user.role);
      return ok(request, await withTransaction(async client => {
        const task = await client.query('SELECT id FROM generation_tasks WHERE id=$1 AND workspace_id=$2 FOR UPDATE', [request.params.id, user.workspaceId]);
        if (!task.rowCount) throw new HttpError(404, 'TASK_NOT_FOUND');
        const current = await loadTranscriptReview(user.workspaceId, request.params.id, client);
        if (current.base.id !== request.body.analysisVersionId || (current.review?.id ?? null) !== request.body.expectedRevision ||
          current.data.proofreadRevision !== (request.body.expectedProofreadRevision ?? null)) {
          throw new HttpError(409, 'TRANSCRIPT_REVIEW_CONFLICT', '分析或核查结果已更新，请刷新后重新核查');
        }
        const source = await readSourceVideo(user.workspaceId, String(current.evidence.videoId));
        if (source.assetId !== current.evidence.inputAssetId) throw new HttpError(409, 'TRANSCRIPT_SOURCE_CHANGED', '原视频文件已变更，请重新分析');
        let transcript;
        try { transcript = { ...validateTranscript({ segments: request.body.segments }, current.data.duration), model: 'human-confirmed' }; }
        catch (error) { throw new HttpError(400, 'TRANSCRIPT_INVALID', error instanceof Error ? error.message : '时间戳或文字无效'); }
        const saved = await client.query<{ id: string }>(`INSERT INTO fission_transcript_reviews(workspace_id,analysis_task_id,analysis_version_id,transcript,confirmed_by)
          VALUES($1,$2,$3,$4::jsonb,$5) RETURNING id`, [user.workspaceId, request.params.id, current.base.id, JSON.stringify(transcript), user.id]);
        const context = await loadTranscriptProofreadContext(user.workspaceId, request.params.id, client);
        await recordTranscriptEdits(client, { workspaceId: user.workspaceId, reviewId: saved.rows[0].id,
          before: (current.review?.transcript ?? current.draft) as Transcript,
          after: transcript, asr: current.evidence.asrTranscript as Transcript, product: context.product });
        await audit(client, user.workspaceId, user.id, 'fission.transcript.confirm', 'generation_task', request.params.id, request.requestId);
        return { ...current.data, transcript, confirmed: true, revision: saved.rows[0].id, canEdit: true, transcriptSource: 'confirmed' };
      }));
    });
  app.get('/api/v1/fission-pipeline/speech-status', async request => {
    const user = await workspaceUser(request);
    try { return ok(request, await configuredSpeechStatus(await speechConfig(user.workspaceId, 'speech'), await speechConfig(user.workspaceId, 'transcription'))); }
    catch (error) { return ok(request, { ready: false, message: error instanceof Error ? error.message : '本地语音服务未连接', voices: [], models: [] }); }
  });
  app.post('/api/v1/fission-pipeline/speech-test', async request => {
    const user = await workspaceUser(request, ['platform_admin']);
    try { return ok(request, await testLocalSpeech(await speechConfig(user.workspaceId, 'speech'), await speechConfig(user.workspaceId, 'transcription'))); }
    catch (error) { throw new HttpError(503, 'SPEECH_TEST_FAILED', error instanceof Error ? error.message : '语音测试失败'); }
  });
  app.get('/api/v1/fission-pipeline/config', async request => {
    const user = await workspaceUser(request);
    const connections = await query(`SELECT id,name,base_url AS "baseUrl" FROM ai_model_configs WHERE workspace_id=$1 AND enabled=true AND deleted_at IS NULL ORDER BY is_default DESC,updated_at DESC`, [user.workspaceId]);
    const settings=await speechSettings(user.workspaceId);
    const transcription=await getPlatformCapabilityConfig('transcription');
    const speech=await getPlatformCapabilityConfig('speech');
    const platformManaged=Boolean(transcription||speech);
    return ok(request, { ...settings, transcriptionModel:transcription?.model??settings.transcriptionModel, speechModel:speech?.model??settings.speechModel, voice:speech?.voice??settings.voice, platformManaged, canTest:user.role==='platform_admin', connections:connections?.rows??[], canEdit:user.role==='platform_admin'&&!platformManaged });
  });
  app.put<{ Body: SpeechSettings }>('/api/v1/fission-pipeline/config', { schema: { body: {
    type: 'object', additionalProperties: false, required: Object.keys(defaultSpeechSettings), properties: {
      configId: { type: 'string', maxLength: 36 }, transcriptionModel: { type: 'string', minLength: 1, maxLength: 120 },
      speechModel: { type: 'string', minLength: 1, maxLength: 120 }, voice: { type: 'string', minLength: 1, maxLength: 100 },
    },
  } } }, async request => {
    const user = await workspaceUser(request, ['platform_admin']);
    const body = Object.fromEntries(Object.entries(request.body).map(([key, value]) => [key, value.trim()]));
    if(await getPlatformCapabilityConfig('transcription')||await getPlatformCapabilityConfig('speech')) throw new HttpError(409, 'SPEECH_CONFIG_MANAGED', '语音模型由平台统一管理，请在管理员页面修改；关闭专用配置后可编辑工作区备用配置');
    if (body.configId && !(await query('SELECT 1 FROM ai_model_configs WHERE id::text=$1 AND workspace_id=$2 AND enabled=true AND deleted_at IS NULL', [body.configId, user.workspaceId]))?.rowCount) throw new HttpError(400, 'SPEECH_CONFIG_INVALID', '所选语音连接不存在或未启用');
    if (!body.transcriptionModel || !body.speechModel || !body.voice) throw new HttpError(400, 'SPEECH_CONFIG_INVALID');
    await withTransaction(async client => {
      await client.query(`INSERT INTO workspace_settings(workspace_id,section,values,updated_by) VALUES($1,'api-credentials',$2::jsonb,$3)
        ON CONFLICT(workspace_id,section) DO UPDATE SET values=jsonb_set(workspace_settings.values,'{providers}',COALESCE(workspace_settings.values->'providers','{}'::jsonb) || $4::jsonb),updated_by=$3,updated_at=now()`,
      [user.workspaceId, JSON.stringify({ providers: { fission_audio: { enabled: true, publicConfig: body } } }), user.id, JSON.stringify({ fission_audio: { enabled: true, publicConfig: body } })]);
      await audit(client, user.workspaceId, user.id, 'fission.audio.configure', 'workspace', user.workspaceId, request.requestId);
    });
    return ok(request, body);
  });
}
