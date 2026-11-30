import { HttpError } from './http.js';
import { referenceCreativeContext } from './reference-context.js';
import { validateTranscript } from './ai-providers/speech.js';
import { isVerifiedSilentReference } from './reference-native-audio.js';
import {validateSavedReferenceObservations} from './reference-visual-observations.js';

export const referenceQualityPolicyVersion = 1;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

// Reference completeness is diagnostic, not a prerequisite for product-led creation.
export function assessReferenceQuality(value: unknown) {
  const evidence = record(value) ? value : {};
  const issues = new Set<string>();
  if (referenceCreativeContext(evidence)?.truncated) issues.add('REFERENCE_CONTEXT_TOO_LARGE');
  const duration = Number(evidence.durationSeconds);
  if (!Number.isFinite(duration) || duration <= 0 || duration > 600) issues.add('REFERENCE_DURATION_UNSUPPORTED');
  if (evidence.analysisBasis !== 'video-frames' || !Array.isArray(evidence.frames) || !evidence.frames.length ||
      !evidence.videoId || !evidence.inputAssetId) issues.add('REFERENCE_VISUAL_EVIDENCE_REQUIRED');
  const coverage = record(evidence.referenceCoverage) ? evidence.referenceCoverage : {};
  let validTranscript = false;
  let validLegacyProofread = false;
  try {
    const checked = validateTranscript(evidence.transcript, duration);
    validTranscript = true;
    if (evidence.referenceCoverage === undefined) {
      const raw = validateTranscript(evidence.asrTranscript, duration);
      const report = evidence.transcriptProofread;
      validLegacyProofread = record(report) && report.status === 'completed' && Array.isArray(report.issues) && !report.issues.length &&
        raw.segments.length === checked.segments.length && raw.segments.every((s, i) => s.start === checked.segments[i].start && s.end === checked.segments[i].end);
    }
  } catch { /* Unavailable speech must not be presented as confirmed silence. */ }
  if (evidence.audioAnalyzed === true && evidence.noSpeech === true && (evidence.noSpeechReason === 'no-audio-track'||isVerifiedSilentReference(evidence))) {
    // A confirmed missing track is different from failed speech recognition.
  } else if (evidence.audioAnalyzed !== true || !validTranscript ||
      (!(coverage.mode === 'audio-visual' && coverage.omittedSegments === 0) && !validLegacyProofread)) {
    issues.add('REFERENCE_AUDIO_INCOMPLETE');
  }
  const analysis = record(evidence.referenceAnalysis) ? evidence.referenceAnalysis : {};
  const understanding=record(evidence.referenceUnderstanding)?evidence.referenceUnderstanding:{};
  const visualCoverage=record(evidence.visualCoverage)?evidence.visualCoverage:record(understanding.visualCoverage)?understanding.visualCoverage:{};
  if(visualCoverage.observationVersion!==undefined||understanding.visualObservationEvidence!==undefined){
    try{if(visualCoverage.observationVersion!==1)throw Error('Unsupported observation policy');validateSavedReferenceObservations(understanding,evidence.frames);}
    catch{issues.add('REFERENCE_OBSERVATION_EVIDENCE_INVALID');}
  }
  if (analysis.status !== 'available' || analysis.basis !== 'reference') issues.add('REFERENCE_UNDERSTANDING_INCOMPLETE');
  const shots = Array.isArray(evidence.shotMatches) ? evidence.shotMatches.filter(record) : [];
  if (!shots.length) issues.add('REFERENCE_TIMELINE_INCOMPLETE');
  const ranges: [number, number][] = [];
  for (const shot of shots) {
    const start = shot.sourceStartSeconds, end = shot.sourceEndSeconds;
    if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end) ||
        start < 0 || end <= start || end > duration || typeof shot.visual !== 'string' || !shot.visual.trim()) {
      issues.add('REFERENCE_TIMELINE_INCOMPLETE');
    } else ranges.push([start, end]);
  }
  let coveredEnd = 0;
  for (const [start, end] of ranges.sort((a, b) => a[0] - b[0])) {
    if (start > coveredEnd + 0.5) issues.add('REFERENCE_TIMELINE_INCOMPLETE');
    coveredEnd = Math.max(coveredEnd, end);
  }
  if (coveredEnd < duration - 0.5) issues.add('REFERENCE_TIMELINE_INCOMPLETE');
  return { policyVersion: referenceQualityPolicyVersion, status: issues.size ? 'warning' : 'passed', issues: [...issues],
    generationAllowed: true, creativeBasis: issues.size ? 'available-evidence-and-product' : 'reference-and-product' };
}

export function requireReferenceQuality(evidence: unknown, policyVersion: unknown) {
  if (policyVersion === undefined) return;
  if (policyVersion !== referenceQualityPolicyVersion) throw new HttpError(409, 'REFERENCE_QUALITY_POLICY_UNSUPPORTED', '参考分析质量策略不受支持，已停止后续生成');
  return assessReferenceQuality(evidence);
}
