import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { query } from '../infrastructure/postgres.js';
import { HttpError } from '../infrastructure/http.js';
import { validateTranscript } from '../infrastructure/ai-providers/speech.js';
import { normalizeFrameAnalysisOutput } from '../workers/frame-analysis-output.js';
import { isRecordLike } from '../workers/generation-output.js';

// Raw ASR and proofreading stay in checkpoints, not the model-facing evidence.
export function filterFissionReferenceAudio(value: Record<string, unknown>): Record<string, unknown> {
  const { asrTranscript, transcriptProofread, transcript: raw, transcriptReviewRequired: _review, ...evidence } = value;
  if (evidence.noSpeech === true) return { ...evidence, referenceCoverage: { mode: 'no-audio', omittedSegments: 0 } };
  const duration = Number(value.durationSeconds);
  const asr = validateTranscript(asrTranscript, duration);
  const checked = validateTranscript(raw, duration);
  if (!isRecordLike(transcriptProofread) || transcriptProofread.status !== 'completed' || !Array.isArray(transcriptProofread.issues)) {
    throw new HttpError(409, 'REFERENCE_PROOFREAD_UNAVAILABLE', '口播核查服务未完成；已保留转写，可重试核查');
  }
  if (checked.segments.length !== asr.segments.length || checked.segments.some((s, i) => s.start !== asr.segments[i].start || s.end !== asr.segments[i].end)) {
    throw new HttpError(409, 'REFERENCE_EVIDENCE_INVALID', '口播核查结果与原始转写的时间段不一致');
  }
  const excluded = new Set<number>();
  for (const issue of transcriptProofread.issues) {
    if (!isRecordLike(issue) || !Number.isInteger(issue.index) || !checked.segments[Number(issue.index)]) {
      throw new HttpError(409, 'REFERENCE_EVIDENCE_INVALID', '口播疑点缺少有效时间段');
    }
    excluded.add(Number(issue.index));
  }
  const segments = checked.segments.filter((_, index) => !excluded.has(index));
  return { ...evidence, transcriptSource: 'filtered-proofread',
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
    if (evidence.noSpeechReason !== 'no-audio-track') throw new HttpError(409, 'REFERENCE_AUDIO_UNCERTAIN', '没有可靠的无口播依据，请重试语音识别');
  } else if (evidence.referenceCoverage) {
    const coverage = evidence.referenceCoverage;
    if (!isRecordLike(coverage) || !Number.isInteger(coverage.omittedSegments) || Number(coverage.omittedSegments) < 0 ||
        !['audio-visual', 'partial-audio', 'visual-only'].includes(String(coverage.mode)) ||
        (coverage.mode === 'audio-visual') !== (coverage.omittedSegments === 0) ||
        evidence.asrTranscript !== undefined || evidence.transcriptProofread !== undefined) {
      throw new HttpError(409, 'REFERENCE_EVIDENCE_INVALID', '参考口播证据无效');
    }
    if (coverage.mode !== 'visual-only') validateTranscript(evidence.transcript, duration);
    else if (evidence.transcript !== undefined || evidence.frames.length < 2) {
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
  const { evidence, duration } = validateReferenceAudio(parameters.analysisEvidence);
  const output = normalizeFrameAnalysisOutput(parameters.aiStructuredOutput, { original: true, transcribeAudio: true, durationSeconds: duration });
  if (isRecordLike(evidence.referenceCoverage) && Array.isArray(output.shots)) {
    const segments = isRecordLike(evidence.transcript) ? validateTranscript(evidence.transcript, duration).segments : [];
    output.shots = output.shots.filter(isRecordLike).map(shot => ({
      ...shot,
      voiceover: segments.filter(s => s.start < Number(shot.sourceEndSeconds) && s.end > Number(shot.sourceStartSeconds)).map(s => s.text).join(' '),
    }));
  }
  return { evidence, output };
}

export async function loadFissionReference(workspaceId: string, taskId: string, client?: PoolClient) {
  const execute = client ? client.query.bind(client) : query;
  const result = await execute<{ id: string; parameters: Record<string, unknown> }>(`SELECT gv.id,gv.parameters
    FROM generation_versions gv JOIN generation_tasks gt ON gt.id=gv.task_id AND gt.workspace_id=gv.workspace_id
    WHERE gv.workspace_id=$1 AND gv.task_id=$2 AND gt.status='succeeded' AND gt.task_type='frame-analysis'
      AND gv.origin<>'manual-edit' ORDER BY gv.version DESC LIMIT 1`, [workspaceId, taskId]);
  const version = result?.rows[0];
  if (!version) throw new HttpError(409, 'REFERENCE_NOT_READY', '参考视频理解尚未完成');
  const checked = validateReferenceEvidence(version.parameters);
  const revision = createHash('sha256').update(JSON.stringify([version.id, checked.evidence])).digest('hex');
  const evidence: Record<string, unknown> = { ...checked.evidence, shotMatches: checked.output.shots, transcriptRevision: revision, machineValidated: true };
  return { evidence, revision };
}
