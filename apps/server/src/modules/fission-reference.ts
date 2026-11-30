import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { query } from '../infrastructure/postgres.js';
import { HttpError } from '../infrastructure/http.js';
import { validateTranscript } from '../infrastructure/ai-providers/speech.js';
import { isRecordLike } from '../workers/generation-output.js';
import { normalizeReferenceGuidance, referenceFailureCanDegrade } from '../infrastructure/reference-guidance.js';
import {validateSavedReferenceObservations} from '../infrastructure/reference-visual-observations.js';
import { assessReferenceQuality } from '../infrastructure/reference-quality.js';
import { isVerifiedSilentReference } from '../infrastructure/reference-native-audio.js';

export function visualOnlyReference(value: Record<string, unknown>, code: string): Record<string, unknown> {
  const { transcript: _transcript, asrTranscript: _asr, transcriptProofread: _proofread,
    transcriptReviewRequired: _review, noSpeech: _noSpeech, noSpeechReason: _reason, sourceClaims: _claims, ...evidence } = value;
  return { ...evidence, audioAnalyzed: true, audioStatus: code === 'SPEECH_NO_SPEECH' ? 'not-detected' : 'unavailable',
    audioWarning: { code }, transcriptSource: 'unavailable', referenceCoverage: { mode: 'visual-only', omittedSegments: 0 } };
}

// Raw ASR and proofreading stay in checkpoints, not the model-facing evidence.
export function filterFissionReferenceAudio(value: Record<string, unknown>): Record<string, unknown> {
  const { asrTranscript, transcriptProofread, transcript: raw, transcriptReviewRequired: _review, ...evidence } = value;
  if (evidence.noSpeech === true) return { ...evidence, referenceCoverage: { mode: 'no-audio', omittedSegments: 0 } };
  const duration = Number(value.durationSeconds);
  let asr: ReturnType<typeof validateTranscript>, checked: ReturnType<typeof validateTranscript>;
  try {
    asr = validateTranscript(asrTranscript, duration);
    checked = validateTranscript(raw, duration);
  } catch {
    return visualOnlyReference(value, 'REFERENCE_TRANSCRIPT_INVALID');
  }
  if (!isRecordLike(transcriptProofread) || transcriptProofread.status !== 'completed' || !Array.isArray(transcriptProofread.issues)) {
    return visualOnlyReference(value, 'REFERENCE_PROOFREAD_UNAVAILABLE');
  }
  if (checked.segments.length !== asr.segments.length || checked.segments.some((s, i) => s.start !== asr.segments[i].start || s.end !== asr.segments[i].end)) {
    return visualOnlyReference(value, 'REFERENCE_TRANSCRIPT_TIMING_INVALID');
  }
  const excluded = new Set<number>();
  const sourceClaims: Record<string, unknown>[] = [];
  for (const issue of transcriptProofread.issues) {
    if (!isRecordLike(issue) || !Number.isInteger(issue.index) || !checked.segments[Number(issue.index)]) {
      return visualOnlyReference(value, 'REFERENCE_PROOFREAD_INVALID');
    }
    const index = Number(issue.index);
    if (issue.kind === 'claim-unverified') {
      const segment = checked.segments[index];
      sourceClaims.push({ index, start: segment.start, end: segment.end, text: segment.text,
        status: 'unverified', message: typeof issue.message === 'string' ? issue.message.slice(0, 500) : '' });
    } else excluded.add(index);
  }
  const segments = checked.segments.filter((_, index) => !excluded.has(index));
  return { ...evidence, transcriptSource: 'filtered-proofread',
    sourceClaims: sourceClaims.filter(claim => !excluded.has(Number(claim.index))),
    ...(segments.length ? { transcript: { segments, text: segments.map(s => s.text).join(' ') } } : {}),
    referenceCoverage: { mode: !segments.length ? 'visual-only' : excluded.size ? 'partial-audio' : 'audio-visual', omittedSegments: excluded.size } };
}

// Machine validation is not a human transcript approval. Legacy remix keeps its own gate.
export function validateReferenceAudio(evidence: unknown) {
  if (!isRecordLike(evidence) || evidence.analysisBasis !== 'video-frames' || evidence.audioAnalyzed !== true ||
      !Array.isArray(evidence.frames) || !evidence.frames.length || !evidence.videoId || !evidence.inputAssetId) {
    throw new HttpError(409, 'REFERENCE_EVIDENCE_REQUIRED', '参考视频理解未完成，请重试');
  }
  const duration = Number(evidence.durationSeconds);
  if (!Number.isFinite(duration) || duration <= 0) throw new HttpError(409, 'REFERENCE_DURATION_INVALID', '参考视频时长无效');
  if (evidence.noSpeech === true) {
    if (evidence.noSpeechReason !== 'no-audio-track'&&!isVerifiedSilentReference(evidence)) throw new HttpError(409, 'REFERENCE_AUDIO_UNCERTAIN', '没有可靠的无口播依据，请重试语音识别');
  } else if (evidence.referenceCoverage) {
    const coverage = evidence.referenceCoverage;
    if (!isRecordLike(coverage) || !Number.isInteger(coverage.omittedSegments) || Number(coverage.omittedSegments) < 0 ||
        !['audio-visual', 'partial-audio', 'visual-only'].includes(String(coverage.mode)) ||
        (coverage.mode === 'audio-visual' && coverage.omittedSegments !== 0) ||
        (coverage.mode === 'partial-audio' && coverage.omittedSegments === 0) ||
        evidence.asrTranscript !== undefined || evidence.transcriptProofread !== undefined) {
      throw new HttpError(409, 'REFERENCE_EVIDENCE_INVALID', '参考口播证据无效');
    }
    if (coverage.mode !== 'visual-only') validateTranscript(evidence.transcript, duration);
    else if (evidence.transcript !== undefined) {
      throw new HttpError(409, 'REFERENCE_VISUAL_EVIDENCE_INSUFFICIENT', '口播不可用，且参考画面不足，请更换素材');
    }
  } else {
    validateTranscript(evidence.asrTranscript, duration);
    validateTranscript(evidence.transcript, duration);
    const report = evidence.transcriptProofread;
    if (!isRecordLike(report) || report.status !== 'completed' || !Array.isArray(report.issues) || report.issues.length) {
      const count = isRecordLike(report) && Array.isArray(report.issues) ? report.issues.length : 0;
      if (isRecordLike(report) && report.status !== 'completed') {
        const reason = typeof report.warning === 'string' ? `：${report.warning.slice(0, 250)}` : '';
        throw new HttpError(409, 'REFERENCE_REVIEW_UNCERTAIN', `参考口播文字核查未完成${reason}。已停止后续模型调用并保留语音草稿，请检查核查服务后重试`);
      }
      const detail = count ? `发现 ${count} 处未核实疑点` : '文字核查未完成';
      throw new HttpError(409, 'REFERENCE_REVIEW_UNCERTAIN', `参考口播${detail}，已停止后续模型调用。请更换口播清晰的参考视频，或由管理员核查转写及语音服务配置后重试`);
    }
  }
  return { evidence, duration };
}

export function validateReferenceEvidence(parameters: Record<string, unknown>) {
  const raw = isRecordLike(parameters.analysisEvidence) ? parameters.analysisEvidence : {};
  let evidence = raw;
  try { validateReferenceAudio(evidence); }
  catch { evidence = visualOnlyReference(raw, 'REFERENCE_AUDIO_UNAVAILABLE'); }
  const duration = Number(evidence.durationSeconds);
  const output = normalizeReferenceGuidance(parameters.aiStructuredOutput, duration);
  const coverage=isRecordLike(output.visualCoverage)?output.visualCoverage:{};
  if(parameters.referenceObservationVersion!==undefined||coverage.observationVersion!==undefined||output.visualObservationEvidence!==undefined){
    if((parameters.referenceObservationVersion!==undefined&&parameters.referenceObservationVersion!==1)||coverage.observationVersion!==1)
      throw new HttpError(409,'REFERENCE_OBSERVATION_EVIDENCE_INVALID');
    output.shots=validateSavedReferenceObservations(output,evidence.frames);
  }
  let segments: ReturnType<typeof validateTranscript>['segments'] = [];
  if (evidence.noSpeech !== true && isRecordLike(evidence.transcript)) {
    try { segments = validateTranscript(evidence.transcript, duration).segments; }
    catch { evidence = visualOnlyReference(evidence, 'REFERENCE_TRANSCRIPT_INVALID'); }
  }
  output.shots = (output.shots as Record<string, unknown>[]).map(shot => ({ ...shot,
    voiceover: segments.filter(s => s.start < Number(shot.sourceEndSeconds) && s.end > Number(shot.sourceStartSeconds)).map(s => s.text).join(' '),
  }));
  evidence = { ...evidence, referenceAnalysis: output.referenceAnalysis, referenceUnderstanding: output };
  return { evidence, output };
}

export async function loadFissionReference(workspaceId: string, taskId: string, client?: PoolClient): Promise<{ evidence: Record<string, unknown>; revision: string; method: unknown }> {
  const execute = client ? client.query.bind(client) : query;
  const result = await execute<{ id: string; parameters: Record<string, unknown> }>(`SELECT gv.id,gv.parameters
    FROM generation_versions gv JOIN generation_tasks gt ON gt.id=gv.task_id AND gt.workspace_id=gv.workspace_id
    WHERE gv.workspace_id=$1 AND gv.task_id=$2 AND gt.status='succeeded' AND gt.task_type='frame-analysis'
      AND gv.origin<>'manual-edit' ORDER BY gv.version DESC LIMIT 1`, [workspaceId, taskId]);
  const version = result?.rows[0];
  if (!version) {
    const task = (await execute(`SELECT id,video_id,input_asset_id,parameters,provider_result,error_code,updated_at
      FROM generation_tasks WHERE id=$1 AND workspace_id=$2 AND status='failed'
      AND task_type='frame-analysis' AND parameters->>'workflowVersion'='2'
      AND parameters->>'renderMode'='ai-original'`, [taskId, workspaceId]))?.rows[0];
    if (!task || !referenceFailureCanDegrade(task.error_code)) throw new HttpError(409, 'REFERENCE_NOT_READY', '参考分析未完成或当前错误不允许继续，请检查任务');
    const savedEvidence = task.provider_result?.metadata?.analysisEvidence;
    let output: unknown = null;
    const content = task.provider_result?.rawResponse?.choices?.[0]?.message?.content;
    if (typeof content === 'string') { try { output = JSON.parse(content); } catch { /* Invalid output remains optional. */ } }
    const checked = validateReferenceEvidence({ analysisEvidence: { ...(isRecordLike(savedEvidence) ? savedEvidence : {}),
      videoId: task.video_id, inputAssetId: task.input_asset_id ?? task.parameters.sourceAssetId,
      ...(!isRecordLike(savedEvidence) ? { analysisBasis: 'unavailable', durationSeconds: task.parameters.sourceVideo?.durationSeconds } : {}) }, aiStructuredOutput: output });
    const { referenceUnderstanding: _understanding, ...revisionEvidence } = checked.evidence;
    const revision = createHash('sha256').update(JSON.stringify([task.id, task.updated_at, revisionEvidence])).digest('hex');
    const evidence = { ...checked.evidence, shotMatches: checked.output.shots, transcriptRevision: revision, machineValidated: true };
    return { evidence: { ...evidence, referenceQuality: assessReferenceQuality(evidence) },
      revision, method: checked.output.creativeMethod };
  }
  const checked = validateReferenceEvidence(version.parameters);
  const { referenceAnalysis: _analysis, referenceUnderstanding: _understanding, ...revisionEvidence } = checked.evidence;
  const revision = createHash('sha256').update(JSON.stringify([version.id, revisionEvidence])).digest('hex');
  const evidence: Record<string, unknown> = { ...checked.evidence, shotMatches: checked.output.shots, transcriptRevision: revision, machineValidated: true };
  return { evidence: { ...evidence, referenceQuality: assessReferenceQuality(evidence) }, revision, method: checked.output.creativeMethod };
}
